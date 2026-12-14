/// <reference types="vite/client" />
import { defineSchema } from 'convex/server'
import type { GenericValidator } from 'convex/values'
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  learnTeachingMembershipSchema,
  observeLearnTeachingMembership,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { resolveLearnTeachingDispatch } from './lib/learnV2TeachingDispatch'
import { APPROVED_LEARN_TEACHING_EPOCHS, buildLearnTeachingEpochRegistry } from './lib/learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'
import { PERSONAL_EXPORT_COLLECTIONS, PHASE_G_EXPORT_FLAGS } from './lib/learnV2PersonalExportCollections'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import * as teachingMembershipModule from './learnV2TeachingMembership'

const modules = import.meta.glob('./**/*.ts')

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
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

const [contract] = LEARN_TEACHING_CONTRACTS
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
    supportedContracts: overrides.supportedContracts ?? (overrides.arm === 'treatment' ? [contract] : []),
    convexAdapterVersion: overrides.convexAdapterVersion ?? 'adapter.fixture.v1',
    policies: overrides.policies ?? basePolicies,
    measurementProtocol: overrides.measurementProtocol ?? null,
    ...(overrides.ownerPolicy ? { ownerPolicy: overrides.ownerPolicy } : {}),
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({ epochId: 'fixture.treatment.a.v1', arm: 'treatment' })
const treatmentEpochB = makeEpoch({
  epochId: 'fixture.treatment.b.v1',
  arm: 'treatment',
  policies: { ...basePolicies, generator: 'generator.v2' },
})
const baselineEpochA = makeEpoch({ epochId: 'fixture.baseline.a.v1', arm: 'baseline' })
const baselineEpochB = makeEpoch({
  epochId: 'fixture.baseline.b.v1',
  arm: 'baseline',
  policies: { ...basePolicies, content: 'content.v2' },
})

const USER_A = {
  tokenIdentifier: 'https://issuer-a.example|shared-subject',
  subject: 'shared-subject',
  issuer: 'https://issuer-a.example',
  name: 'Alice Learner',
  email: 'shared@example.com',
}

const USER_B_OTHER_ISSUER = {
  tokenIdentifier: 'https://issuer-b.example|shared-subject',
  subject: 'shared-subject',
  issuer: 'https://issuer-b.example',
  name: 'Alice Learner',
  email: 'shared@example.com',
}

function useMockRegistry(epochs: readonly LearnTeachingEpoch[]) {
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
}

async function readUserRow(t: TestConvex<typeof schema>, tokenIdentifier: string) {
  return await t.run(async ctx =>
    await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
      .unique(),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  registryControl.lookup.mockReset()
  registryControl.controls = undefined
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('D1 slice 2 teaching membership registration and fail-closed defaults', () => {
  test('registers only an internal binder with zero public Convex API exposure', () => {
    const registrations = Object.entries(teachingMembershipModule).filter(([, value]) =>
      typeof value === 'function' && 'exportArgs' in value,
    )
    expect(registrations.map(([name]) => name)).toEqual(['bindAccountTeachingMembership'])
    for (const [name, fn] of registrations) {
      expect(Reflect.get(fn, 'isInternal'), name).toBe(true)
      expect(Reflect.get(fn, 'isPublic'), name).not.toBe(true)
      expect(Reflect.get(fn, 'isMutation'), name).toBe(true)
    }
  })

  test('fails closed with zero DB reads and zero writes when the production approved registry is empty', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.withIdentity(USER_A).mutation(api.users.upsertUser, {})

    for (const candidate of [treatmentEpochA, baselineEpochA]) {
      const { result, metrics } = await t.mutation(async (ctx) => {
        const result = await ctx.runMutation(
          internal.learnV2TeachingMembership.bindAccountTeachingMembership,
          {
            tokenIdentifier: USER_A.tokenIdentifier,
            arm: candidate.arm,
            epochId: candidate.epochId,
            digest: candidate.digest,
          },
        )
        return { result, metrics: await ctx.meta.getTransactionMetrics() }
      })
      expect(result).toEqual({ kind: 'unavailable', reason: 'unapproved_epoch' })
      expect(metrics.documentsRead.used).toBe(0)
      expect(metrics.bytesRead.used).toBe(0)
      expect(metrics.documentsWritten.used).toBe(0)
      expect(metrics.functionsScheduled.used).toBe(0)
    }

    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()
  })

  test('refuses malformed requests, principal mismatches, and unapproved or arm-mismatched snapshots before DB reads', async () => {
    useMockRegistry([treatmentEpochA, baselineEpochA])
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.withIdentity(USER_A).mutation(api.users.upsertUser, {})
    await t.withIdentity(USER_B_OTHER_ISSUER).mutation(api.users.upsertUser, {})

    // Malformed request inputs fail closed with zero DB reads.
    for (const invalidArgs of [
      { tokenIdentifier: '', arm: 'treatment' as const, epochId: treatmentEpochA.epochId, digest: treatmentEpochA.digest },
      { tokenIdentifier: ` ${USER_A.tokenIdentifier} `, arm: 'treatment' as const, epochId: treatmentEpochA.epochId, digest: treatmentEpochA.digest },
      { tokenIdentifier: USER_A.tokenIdentifier, arm: 'treatment' as const, epochId: '', digest: treatmentEpochA.digest },
      { tokenIdentifier: USER_A.tokenIdentifier, arm: 'treatment' as const, epochId: treatmentEpochA.epochId, digest: treatmentEpochA.digest.slice('sha256:'.length) },
    ]) {
      const { result, metrics } = await t.mutation(async (ctx) => {
        const result = await ctx.runMutation(
          internal.learnV2TeachingMembership.bindAccountTeachingMembership,
          invalidArgs,
        )
        return { result, metrics: await ctx.meta.getTransactionMetrics() }
      })
      expect(result).toEqual({ kind: 'unavailable', reason: 'invalid_request' })
      expect(metrics.documentsRead.used).toBe(0)
      expect(metrics.documentsWritten.used).toBe(0)
    }

    // Authenticated principal cannot bind a different tokenIdentifier even with shared subject and email.
    const mismatch = await t.withIdentity(USER_A).mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_B_OTHER_ISSUER.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(mismatch).toEqual({ kind: 'unavailable', reason: 'principal_mismatch' })
    expect((await readUserRow(t, USER_B_OTHER_ISSUER.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()

    // Arm mismatch against an approved epoch refuses without DB reads.
    for (const wrongArm of [
      { arm: 'baseline' as const, epochId: treatmentEpochA.epochId, digest: treatmentEpochA.digest },
      { arm: 'treatment' as const, epochId: baselineEpochA.epochId, digest: baselineEpochA.digest },
      { arm: 'treatment' as const, epochId: treatmentEpochA.epochId, digest: treatmentEpochB.digest },
      { arm: 'treatment' as const, epochId: 'fixture.unapproved.v1', digest: treatmentEpochA.digest },
    ]) {
      const { result, metrics } = await t.mutation(async (ctx) => {
        const result = await ctx.runMutation(
          internal.learnV2TeachingMembership.bindAccountTeachingMembership,
          { tokenIdentifier: USER_A.tokenIdentifier, ...wrongArm },
        )
        return { result, metrics: await ctx.meta.getTransactionMetrics() }
      })
      expect(result).toEqual({ kind: 'unavailable', reason: 'unapproved_epoch' })
      expect(metrics.documentsRead.used).toBe(0)
      expect(metrics.documentsWritten.used).toBe(0)
    }

    // Tampered snapshot returned from registry lookup fails schema/digest verification.
    registryControl.lookup.mockReturnValue({
      ...treatmentEpochA,
      policies: { ...treatmentEpochA.policies, generator: 'generator.tampered' },
    })
    const tampered = await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(tampered).toEqual({ kind: 'unavailable', reason: 'unapproved_epoch' })
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()
  })
})

describe('D1 slice 2 write-once binding semantics', () => {
  beforeEach(() => {
    useMockRegistry([treatmentEpochA, treatmentEpochB, baselineEpochA, baselineEpochB])
  })

  test('enforces write-once binding, idempotent identical re-bind, and conflict refusal across arms and epochs', async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.withIdentity(USER_A).mutation(api.users.upsertUser, {})
    await t.withIdentity(USER_B_OTHER_ISSUER).mutation(api.users.upsertUser, {})

    // 1. Bind USER_A to baseline, verify idempotent re-bind preserves original boundAt with zero writes.
    const baselineBound = await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'baseline',
        epochId: baselineEpochA.epochId,
        digest: baselineEpochA.digest,
      },
    )
    expect(baselineBound).toEqual({
      kind: 'bound',
      membership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'baseline',
        epochId: baselineEpochA.epochId,
        digest: baselineEpochA.digest,
        boundAt: 1_800_000_000_000,
      },
    })

    // Different issuer with identical email/subject stays unbound.
    expect((await readUserRow(t, USER_B_OTHER_ISSUER.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()

    vi.setSystemTime(1_800_000_060_000)
    const { result: baselineRebind, writes: baselineRebindWrites } = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(
        internal.learnV2TeachingMembership.bindAccountTeachingMembership,
        {
          tokenIdentifier: USER_A.tokenIdentifier,
          arm: 'baseline',
          epochId: baselineEpochA.epochId,
          digest: baselineEpochA.digest,
        },
      )
      return { result, writes: (await ctx.meta.getTransactionMetrics()).documentsWritten.used }
    })
    expect(baselineRebind).toEqual({
      kind: 'already_bound',
      membership: baselineBound.kind === 'bound' ? baselineBound.membership : null,
    })
    expect(baselineRebindWrites).toBe(0)

    // Baseline membership prevents a later treatment bind or a different baseline epoch bind.
    for (const conflictCandidate of [treatmentEpochA, baselineEpochB]) {
      const { result, writes } = await t.mutation(async (ctx) => {
        const result = await ctx.runMutation(
          internal.learnV2TeachingMembership.bindAccountTeachingMembership,
          {
            tokenIdentifier: USER_A.tokenIdentifier,
            arm: conflictCandidate.arm,
            epochId: conflictCandidate.epochId,
            digest: conflictCandidate.digest,
          },
        )
        return { result, writes: (await ctx.meta.getTransactionMetrics()).documentsWritten.used }
      })
      expect(result).toEqual({ kind: 'conflict', reason: 'membership_conflict' })
      expect(writes).toBe(0)
    }
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toEqual(
      baselineBound.kind === 'bound' ? baselineBound.membership : null,
    )

    // 2. Bind USER_B_OTHER_ISSUER to treatment A, verify idempotency and conflict on treatment B or baseline A.
    const treatmentBound = await t.withIdentity(USER_B_OTHER_ISSUER).mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_B_OTHER_ISSUER.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(treatmentBound).toEqual({
      kind: 'bound',
      membership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
        boundAt: 1_800_000_060_000,
      },
    })

    vi.setSystemTime(1_800_000_120_000)
    expect(await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_B_OTHER_ISSUER.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )).toEqual({
      kind: 'already_bound',
      membership: treatmentBound.kind === 'bound' ? treatmentBound.membership : null,
    })

    for (const conflictCandidate of [treatmentEpochB, baselineEpochA]) {
      expect(await t.mutation(
        internal.learnV2TeachingMembership.bindAccountTeachingMembership,
        {
          tokenIdentifier: USER_B_OTHER_ISSUER.tokenIdentifier,
          arm: conflictCandidate.arm,
          epochId: conflictCandidate.epochId,
          digest: conflictCandidate.digest,
        },
      )).toEqual({ kind: 'conflict', reason: 'membership_conflict' })
    }
    expect((await readUserRow(t, USER_B_OTHER_ISSUER.tokenIdentifier))?.learnTeachingMembership).toEqual(
      treatmentBound.kind === 'bound' ? treatmentBound.membership : null,
    )
  })

  test('refuses missing accounts, active or completed deletion tombstones, and corrupted stored stamps', { timeout: 15_000 }, async () => {
    const t = convexTest({ schema, modules, transactionLimits: true })

    // Missing canonical account is refused without inserting a user row.
    expect(await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )).toEqual({ kind: 'unavailable', reason: 'account_not_found' })
    expect(await readUserRow(t, USER_A.tokenIdentifier)).toBeNull()

    // Active account deletion tombstone blocks new bind and identical re-bind immediately.
    await t.withIdentity(USER_A).mutation(api.users.upsertUser, {})
    const bound = await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(bound.kind).toBe('bound')

    await t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, {
      userId: USER_A.tokenIdentifier,
    })
    expect(await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )).toEqual({ kind: 'unavailable', reason: 'account_deleting' })

    // Completed tombstone also blocks binding even if a user row were recreated out of band.
    await t.withIdentity(USER_B_OTHER_ISSUER).mutation(api.users.upsertUser, {})
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_B_OTHER_ISSUER.tokenIdentifier,
        status: 'complete',
        phase: 'complete',
        startedAt: Date.now() - 10_000,
        updatedAt: Date.now() - 5_000,
        completedAt: Date.now() - 5_000,
      })
    })
    expect(await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_B_OTHER_ISSUER.tokenIdentifier,
        arm: 'baseline',
        epochId: baselineEpochA.epochId,
        digest: baselineEpochA.digest,
      },
    )).toEqual({ kind: 'unavailable', reason: 'account_deleting' })
    expect((await readUserRow(t, USER_B_OTHER_ISSUER.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()

    // Corrupted pre-existing membership fails closed as conflict and is never overwritten.
    const unvalidated = convexTest({
      schema: defineSchema(schema.tables, { schemaValidation: false }),
      modules,
    })
    const corrupted = { version: 'learn-v2.teaching-membership.v999', arm: 'treatment' }
    await unvalidated.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: USER_A.tokenIdentifier,
        name: USER_A.name,
        learnTeachingMembership: corrupted as never,
      })
    })
    expect(await unvalidated.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )).toEqual({ kind: 'conflict', reason: 'corrupted_membership' })
    expect((await readUserRow(unvalidated, USER_A.tokenIdentifier))?.learnTeachingMembership).toEqual(corrupted)
  })

  test('entitlements, upsertUser token renewal, and pilot controls confer zero binding authority and preserve stamps', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('BUDDS_E2E_MODE', 'true')
    vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', 'a'.repeat(32))
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210')

    const t = convexTest({ schema, modules, transactionLimits: true })
    const asUserA = t.withIdentity(USER_A)
    await asUserA.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: USER_A.tokenIdentifier,
      enabled: true,
    })
    await asUserA.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await asUserA.mutation(api.learnAdaptiveAccess.setLocalE2eEntitlement, { enabled: true })
    await t.run(async (ctx) => {
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: USER_A.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: Date.now(),
        catalogRevision: 1,
        instrumentationEpoch: 'fixture.epoch.v1',
        historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'fixture.history.v1',
        historyCoverageWatermark: 'fixture.coverage.v1',
        measurementCapability: { enabled: true },
      })
    })
    await t.mutation(internal.learnV2PilotSpaces.create, {
      tokenIdentifier: USER_A.tokenIdentifier,
      idempotencyKey: 'pilot_key_no_bind_authority',
    })
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toBeUndefined()

    const bound = await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(bound.kind).toBe('bound')

    // Token renewal / profile update and entitlement toggles preserve the stamp verbatim.
    await t.withIdentity({ ...USER_A, name: 'Alice Renewed', email: 'renewed@example.com' }).mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: USER_A.tokenIdentifier,
      enabled: false,
    })
    await asUserA.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toEqual(
      bound.kind === 'bound' ? bound.membership : null,
    )
  })
})

describe('D1 slice 2 retention, deletion, export withholding, and classification completeness', () => {
  beforeEach(() => {
    useMockRegistry([treatmentEpochA, baselineEpochA])
  })

  test('retains membership across Void folder, Adaptive thread, and pilot deletion, then removes it on account deletion', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    for (const key of ['CF_ACCOUNT_ID', 'CLOUDFLARE_AI_SEARCH_INSTANCE', 'CLOUDFLARE_AI_SEARCH_TOKEN', 'R2_BUCKET_NAME']) {
      vi.stubEnv(key, 'd1-slice-2-test')
    }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, result: [] })))

    const t = convexTest({ schema, modules, transactionLimits: true })
    const asUser = t.withIdentity(USER_A)
    await asUser.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, {
      tokenIdentifier: USER_A.tokenIdentifier,
      enabled: true,
    })
    await asUser.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })

    const bound = await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )
    expect(bound.kind).toBe('bound')
    const expectedMembership = bound.kind === 'bound' ? bound.membership : null

    // 1. Create and delete an ordinary Void's folder -> membership stays intact.
    const ordinaryFolderId = await asUser.mutation(api.folders.createFolder, { name: 'Ordinary Void Folder' })
    await t.run(async (ctx) => {
      await ctx.db.insert('learningVoids', {
        userId: USER_A.tokenIdentifier,
        folderId: ordinaryFolderId,
        title: 'Ordinary Void',
        status: 'draft',
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
    await asUser.mutation(api.folders.deleteFolder, { id: ordinaryFolderId })
    for (let i = 0; i < 32; i++) {
      const jobs = await t.run(ctx =>
        ctx.db.query('folderDeletionJobs').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(4),
      )
      if (!jobs.length) break
      await t.mutation(internal.folders.runFolderDeletionBatch, { jobId: jobs[0]!._id })
    }
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toEqual(expectedMembership)

    // 2. Create and delete an Adaptive thread -> membership stays intact.
    const threadId = await t.run(async ctx =>
      await ctx.db.insert('learningThreads', {
        userId: USER_A.tokenIdentifier,
        authorityKind: 'standalone',
        originalNeed: 'Understand limits',
        outcome: 'Explain limits',
        outcomeProvenance: 'explicit',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'ready',
        lifecycle: 'active',
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    )
    const deletion = await asUser.mutation(api.learnAdaptive.requestThreadDeletion, { threadId })
    expect(deletion.status).toBe('queued')
    for (let i = 0; i < 16; i++) {
      const res = await t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: deletion.jobId })
      if (res.state === 'complete') break
    }
    expect(await t.run(ctx => ctx.db.get(threadId))).toBeNull()
    expect((await readUserRow(t, USER_A.tokenIdentifier))?.learnTeachingMembership).toEqual(expectedMembership)

    // 3. Seed and retire a pilot Void -> pilot flags clear while membership stays intact.
    const { pilotVoidId, markerId } = await t.run(async (ctx) => {
      const now = Date.now()
      const pilotFolderId = await ctx.db.insert('folders', {
        userId: USER_A.tokenIdentifier,
        name: 'Pilot Space',
        documentCount: 0,
      })
      const pilotVoidId = await ctx.db.insert('learningVoids', {
        userId: USER_A.tokenIdentifier,
        folderId: pilotFolderId,
        title: 'Pilot Space',
        pilotScoped: true,
        status: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.patch(pilotFolderId, { pilotSpaceId: pilotVoidId })
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { hasPilotAuthority: true, pilotLearningVoidId: pilotVoidId })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', {
        userId: USER_A.tokenIdentifier,
        folderId: pilotFolderId,
        learningVoidId: pilotVoidId,
      })
      for (const [table, rowId] of [['folders', pilotFolderId], ['learningVoids', pilotVoidId]] as const) {
        await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
      }
      return { pilotVoidId, markerId }
    })
    await asUser.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotVoidId })
    for (let i = 0; i < 200; i++) {
      if (!(await t.run(ctx => ctx.db.get(markerId)))) break
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId: USER_A.tokenIdentifier })
    }
    expect(await t.run(ctx => ctx.db.get(markerId))).toBeNull()
    const afterPilot = await readUserRow(t, USER_A.tokenIdentifier)
    expect(afterPilot?.hasPilotAuthority).toBeUndefined()
    expect(afterPilot?.learnTeachingMembership).toEqual(expectedMembership)

    // 4. Account deletion blocks immediately via tombstone and removes membership with the users row.
    await t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, {
      userId: USER_A.tokenIdentifier,
    })
    await expect(asUser.query(api.users.getUser, {})).rejects.toThrow('Account deletion is in progress')
    await expect(asUser.query(api.dataExport.getExportMetadata, {})).rejects.toThrow('Account deletion is in progress')
    expect(await asUser.query(api.learnV2Access.status, {})).toMatchObject({ kind: 'denied' })
    expect(await t.mutation(
      internal.learnV2TeachingMembership.bindAccountTeachingMembership,
      {
        tokenIdentifier: USER_A.tokenIdentifier,
        arm: 'treatment',
        epochId: treatmentEpochA.epochId,
        digest: treatmentEpochA.digest,
      },
    )).toEqual({ kind: 'unavailable', reason: 'account_deleting' })

    for (let batch = 0; batch < 250; batch++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId: USER_A.tokenIdentifier })
      if (state?.phase === 'waitingExternal' || state?.phase === 'complete') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: USER_A.tokenIdentifier })
    }
    await t.action(internal.accountDeletion.drainPendingCleanup, { userId: USER_A.tokenIdentifier })
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: USER_A.tokenIdentifier })

    expect(await readUserRow(t, USER_A.tokenIdentifier)).toBeNull()
    expect(await t.query(internal.accountDeletion.getDeletionTombstone, { userId: USER_A.tokenIdentifier }))
      .toMatchObject({ active: false, phase: 'complete' })
  }, 30_000)

  test.each(['unbound', 'baseline', 'treatment'] as const)(
    'withholds learnTeachingMembership, arm, epochId, and digest from users.getUser and dataExport for %s accounts',
    async (mode) => {
      const t = convexTest({ schema, modules, transactionLimits: true })
      const asUser = t.withIdentity(USER_A)
      await asUser.mutation(api.users.upsertUser, {})

      const boundEpoch = mode === 'baseline' ? baselineEpochA : mode === 'treatment' ? treatmentEpochA : null
      if (boundEpoch) {
        const res = await t.mutation(
          internal.learnV2TeachingMembership.bindAccountTeachingMembership,
          {
            tokenIdentifier: USER_A.tokenIdentifier,
            arm: boundEpoch.arm,
            epochId: boundEpoch.epochId,
            digest: boundEpoch.digest,
          },
        )
        expect(res.kind).toBe('bound')
      }

      const publicUser = await asUser.query(api.users.getUser, {})
      expect(publicUser).not.toBeNull()
      expect(publicUser).not.toHaveProperty('learnTeachingMembership')
      expect(publicUser).not.toHaveProperty('epochId')
      expect(publicUser).not.toHaveProperty('arm')
      expect(publicUser).not.toHaveProperty('digest')

      const metadata = await asUser.query(api.dataExport.getExportMetadata, {})
      expect(metadata).toEqual({
        userId: USER_A.tokenIdentifier,
        user: {
          name: USER_A.name,
          email: USER_A.email,
        },
      })

      const authorizationId = await authorizeExport(asUser)
      const payloads: string[] = [JSON.stringify(publicUser), JSON.stringify(metadata)]
      for (const collection of PERSONAL_EXPORT_COLLECTIONS) {
        if (!HAS_PHASE_G_CAPABILITIES && Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection)) continue
        const args = { authorizationId, paginationOpts: { cursor: null, numItems: 8 } }
        const page = collection === 'learnResponseCommandReceipts'
          ? await asUser.mutation(api.dataExport.getResponseReceiptPage, args)
          : await asUser.query(api.dataExport.getUserDataPage, { ...args, collection })
        payloads.push(JSON.stringify(page))
      }

      const combined = payloads.join('\n')
      for (const secret of [
        'learnTeachingMembership',
        LEARN_TEACHING_MEMBERSHIP_VERSION,
        treatmentEpochA.epochId,
        treatmentEpochA.digest,
        baselineEpochA.epochId,
        baselineEpochA.digest,
      ]) {
        expect(combined).not.toContain(secret)
      }
    },
    30_000,
  )

  test('bridges stored membership to dispatch observations and enforces D1 schema-to-classification completeness', () => {
    expect(observeLearnTeachingMembership(undefined)).toEqual({ kind: 'unbound' })
    expect(observeLearnTeachingMembership(null)).toEqual({ kind: 'invalid' })
    expect(observeLearnTeachingMembership({ arm: 'treatment' })).toEqual({ kind: 'invalid' })

    const baselineStored = learnTeachingMembershipSchema.parse({
      version: LEARN_TEACHING_MEMBERSHIP_VERSION,
      arm: 'baseline',
      epochId: baselineEpochA.epochId,
      digest: baselineEpochA.digest,
      boundAt: 1_800_000_000_000,
    })
    const baselineObserved = observeLearnTeachingMembership(baselineStored)
    expect(baselineObserved).toEqual({ kind: 'valid', membership: { arm: 'baseline' } })

    const treatmentStored = learnTeachingMembershipSchema.parse({
      version: LEARN_TEACHING_MEMBERSHIP_VERSION,
      arm: 'treatment',
      epochId: treatmentEpochA.epochId,
      digest: treatmentEpochA.digest,
      boundAt: 1_800_000_000_000,
    })
    const treatmentObserved = observeLearnTeachingMembership(treatmentStored)
    expect(treatmentObserved).toEqual({
      kind: 'valid',
      membership: {
        arm: 'treatment',
        ref: {
          version: LEARN_TEACHING_EXECUTION_REF_VERSION,
          kind: 'treatment',
          epochId: treatmentEpochA.epochId,
          digest: treatmentEpochA.digest,
        },
      },
    })

    // Controls closed: baseline routes to dev; treatment refuses until controls are on.
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
    const versionedReg = {
      kind: 'versioned' as const,
      adapterVersion: treatmentEpochA.convexAdapterVersion,
      supportedContracts: [contract],
      contract,
    }
    if (baselineObserved.kind !== 'valid' || treatmentObserved.kind !== 'valid') {
      throw new Error('Expected valid observed memberships')
    }
    expect(resolveLearnTeachingDispatch({
      target: { kind: 'new_root', operation: 'create_void', account: { kind: 'observed', membership: baselineObserved.membership } },
      registration: versionedReg,
      pilotAllows: true,
      storedWorkAllows: true,
    })).toEqual({ kind: 'dev' })
    expect(resolveLearnTeachingDispatch({
      target: { kind: 'new_root', operation: 'create_void', account: { kind: 'observed', membership: treatmentObserved.membership } },
      registration: versionedReg,
      pilotAllows: true,
      storedWorkAllows: true,
    })).toEqual({ kind: 'unavailable' })

    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    expect(resolveLearnTeachingDispatch({
      target: { kind: 'new_root', operation: 'create_void', account: { kind: 'observed', membership: treatmentObserved.membership } },
      registration: versionedReg,
      pilotAllows: true,
      storedWorkAllows: true,
    })).toMatchObject({ kind: 'treatment', epoch: treatmentEpochA })

    // Schema-to-classification completeness across all 26 planned D1 fields.
    const entries = Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)
    expect(entries).toHaveLength(26)
    expect(PERSONAL_EXPORT_COLLECTIONS).not.toContain('users')

    function extractTableFields(validator: GenericValidator): Map<string, { optional: boolean }> {
      const fields = new Map<string, { optional: boolean }>()
      if (validator.kind === 'object') {
        for (const [name, field] of Object.entries(validator.fields)) {
          fields.set(name, { optional: field.isOptional === 'optional' })
        }
      }
      else if (validator.kind === 'union') {
        for (const branch of validator.members) {
          for (const [name, meta] of extractTableFields(branch)) {
            const existing = fields.get(name)
            fields.set(name, { optional: (existing?.optional ?? true) && meta.optional })
          }
        }
      }
      return fields
    }

    const classifiedByTable = new Map(entries.map(([table, spec]) => [table, spec]))
    for (const [table, spec] of entries) {
      expect(spec.export, table).toBe('withheld')
      const definition = schema.tables[table as keyof typeof schema.tables]
      expect(definition, `Missing schema table ${table}`).toBeDefined()
      const fields = extractTableFields(definition.validator)
      expect(fields.size, table).toBeGreaterThan(0)
      const fieldMeta = fields.get(spec.field)
      expect(fieldMeta, `${table}.${spec.field} must exist in slice ${spec.slice}`).toBeDefined()
      expect(fieldMeta?.optional, `${table}.${spec.field} must be optional`).toBe(true)
    }

    // No table outside LEARN_TEACHING_FIELD_CLASSIFICATION may declare a D1 teaching stamp field.
    for (const [table, definition] of Object.entries(schema.tables)) {
      const fields = [...extractTableFields(definition.validator).keys()]
      for (const field of fields) {
        if (field === 'learnTeachingMembership' || field === 'teachingExecutionRef') {
          expect(classifiedByTable.get(table)?.field, `${table}.${field}`).toBe(field)
        }
      }
    }
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(APPROVED_LEARN_TEACHING_EPOCHS.length > 0)
  })
})
