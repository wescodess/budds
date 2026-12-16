/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import { readAuthority, readRepresentationAuthority, withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import {
  M4_PHASE_F_BOUNDED_LIMITS,
  deleteOwnerLearnM4PhaseFRecordsBatchInTx,
} from './learnM4PhaseFPlanner'
import { LEARN_M4_PHASE_F_OWNER_COLLECTIONS } from './lib/learnV2PersonalExportCollections'
import {
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
  computePhaseFPlannerSnapshotDigest,
  type PhaseFPlannerSnapshot,
} from '../shared/learn-m4-phase-f-planner'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const phaseFFlags = vi.hoisted(() => ({
  nextMovePlanner: false,
  milestoneSequencingExperiment: false,
  actualHasCapabilities: true,
  actualNextMove: true,
  actualSequencing: true,
}))

const phaseGFlags = vi.hoisted(() => ({ enabled: false }))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGFlags.enabled },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.freeze({ ...actual.LEARN_PHASE_G_CAPABILITIES, sharedPublicSourceCache: phaseGFlags.enabled })
    },
  }
})

vi.mock('../shared/learn-m4-phase-f-planner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m4-phase-f-planner')>()
  phaseFFlags.actualHasCapabilities = actual.HAS_M4_PHASE_F_CAPABILITIES
  phaseFFlags.actualNextMove = actual.LEARN_M4_PHASE_F_CAPABILITIES.nextMovePlanner
  phaseFFlags.actualSequencing = actual.LEARN_M4_PHASE_F_CAPABILITIES.milestoneSequencingExperiment
  return {
    ...actual,
    get HAS_M4_PHASE_F_CAPABILITIES() { return phaseFFlags.nextMovePlanner || phaseFFlags.milestoneSequencingExperiment },
    get LEARN_M4_PHASE_F_CAPABILITIES() {
      return Object.freeze({
        nextMovePlanner: phaseFFlags.nextMovePlanner,
        milestoneSequencingExperiment: phaseFFlags.milestoneSequencingExperiment,
      })
    },
    isPhaseFNextMovePlannerEnabled: () => phaseFFlags.nextMovePlanner,
    isPhaseFMilestoneSequencingExperimentEnabled: () => phaseFFlags.milestoneSequencingExperiment,
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 16, 0, 0)
const SOURCE_A = 'https://openstax.org/details/books/introductory-statistics-2e'
const SOURCE_B = 'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022'

const USER_A = { tokenIdentifier: 'https://phase-f.example|owner_a', name: 'Owner A', email: 'a@example.com' }
const USER_B = { tokenIdentifier: 'https://phase-f.example|owner_b', name: 'Owner B', email: 'b@example.com' }
const USER_UNENTITLED = { tokenIdentifier: 'https://phase-f.example|no_v2', name: 'No V2', email: 'nov2@example.com' }

async function seedPhaseFOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: {
    readonly learnV2Enabled?: boolean
    readonly voidStatus?: 'active' | 'archived'
    readonly blueprintStatus?: 'draft' | 'accepted' | 'active' | 'superseded'
    readonly pilotScoped?: boolean
  } = {},
) {
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const userDocId = await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: identity.name,
      email: identity.email,
      ...(options.learnV2Enabled !== false ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
    const folderId = await ctx.db.insert('folders', { userId, name: 'Phase F Folder', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Probability Foundations',
      status: options.voidStatus ?? 'active',
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
      revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId, learningVoidId, revision: 1,
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
      createdAt: BASE_TIME,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1,
      status: options.blueprintStatus ?? 'accepted',
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
      createdAt: BASE_TIME, updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const milestoneId = await ctx.db.insert('learnMilestones', {
      userId, blueprintRevisionId, stableKey: 'ms-1', order: 0, title: 'Conditional Probability',
    })
    const otherMilestoneId = await ctx.db.insert('learnMilestones', {
      userId, blueprintRevisionId, stableKey: 'ms-2', order: 1, title: 'Bayes Theorem',
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, milestoneId, stableKey: 'obj-1', order: 0, title: 'Compute conditional probabilities',
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
    })
    const otherObjectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, milestoneId: otherMilestoneId, stableKey: 'obj-2', order: 1, title: 'Apply Bayes rule',
      ...(options.pilotScoped ? { pilotScoped: true as const } : {}),
    })
    return { userDocId, folderId, learningVoidId, blueprintId, blueprintRevisionId, milestoneId, otherMilestoneId, objectiveId, otherObjectiveId }
  })
}

async function reinstateCanonicalSourceAtRev1(t: TestConvex<typeof schema>, canonicalUrl: string) {
  phaseGFlags.enabled = true
  try {
    const res = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl,
      publicLocator: canonicalUrl,
      title: 'Introductory Statistics 2e',
      attribution: 'OpenStax',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      rightsProvenance: 'html_license',
      contentHash: 'phase-f-regrant-hash-001',
      contentType: 'text/html',
      verifiedExcerpt: 'Conditional probability updates sample space cleanly.',
      expectedRightsRevision: 1,
    })
    expect(res).toMatchObject({ rightsRevision: 1 })
  }
  finally {
    phaseGFlags.enabled = false
  }
  const live = await t.run(async (ctx) => {
    const pathAuth = await readAuthority(ctx, canonicalUrl)
    const reprAuth = await readRepresentationAuthority(ctx, canonicalUrl, pathAuth?.cache ?? null)
    return { pathDenied: pathAuth?.denied, pathRev: pathAuth?.revision, reprDenied: reprAuth?.denied, reprRev: reprAuth?.revision }
  })
  expect(live).toEqual({ pathDenied: false, pathRev: 1, reprDenied: false, reprRev: 1 })
}

function buildSnapshot(overrides: Partial<PhaseFPlannerSnapshot> = {}): PhaseFPlannerSnapshot {
  return {
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
    teachingEpochId: 'epoch-2026-12-15',
    opportunityId: 'opp-cond-prob-1',
    conceptId: 'conditional-probability',
    masteryRung: 'practising',
    evidenceAvailability: 'available',
    recentUnassistedAttempts: 0,
    recentAssistedAttempts: 0,
    daysSinceLastPractice: 2,
    hasActiveMisconception: false,
    activeInteractiveLabAvailable: false,
    evidenceDigest: 'a'.repeat(32),
    capturedAtMs: BASE_TIME,
    sourceDependencies: [{ canonicalUrl: SOURCE_A }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  phaseFFlags.nextMovePlanner = false
  phaseFFlags.milestoneSequencingExperiment = false
  phaseGFlags.enabled = false
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('convex/learnM4PhaseFPlanner (M4-07B registered backend E2E)', () => {
  test('ships literal false capabilities and returns zero-DB-write disabled envelopes for all 5 endpoints when off', async () => {
    expect(phaseFFlags.actualHasCapabilities).toBe(false)
    expect(phaseFFlags.actualNextMove).toBe(false)
    expect(phaseFFlags.actualSequencing).toBe(false)

    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    const snapshotJson = JSON.stringify(buildSnapshot())

    expect(await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })).toBeNull()

    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'idem-off-1', snapshotJson,
    })).toEqual({
      ok: false, enabled: false, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, reason: 'phase_f_next_move_planner_disabled',
    })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: 'pfd_off_1', targetWorkState: 'admitted', originalActivityPinId: 'act-1',
    })).toEqual({
      ok: false, enabled: false, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, reason: 'phase_f_next_move_planner_disabled',
    })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-off-1', measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-v1', randomizationSalt: 'salt-12345678',
    })).toEqual({
      ok: false, enabled: false, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, reason: 'phase_f_milestone_sequencing_disabled',
    })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: 'mseq_000000000000000000000000',
      exposureKey: 'exp-off-1', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME, outcomeWindowClosedAtMs: null,
    })).toEqual({
      ok: false, enabled: false, analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, reason: 'phase_f_milestone_sequencing_disabled',
    })

    const counts = await t.run(async (ctx) => ({
      decisions: (await ctx.db.query('learnM4PhaseFNextMoveDecisions').take(5)).length,
      assignments: (await ctx.db.query('learnM4PhaseFMilestoneAssignments').take(5)).length,
      exposures: (await ctx.db.query('learnM4PhaseFDeliveredExposures').take(5)).length,
      userFlag: (await ctx.db.get(seeded.userDocId))?.hasLearnM4PhaseFRecords,
    }))
    expect(counts).toEqual({ decisions: 0, assignments: 0, exposures: 0, userFlag: undefined })
  })

  test('enforces auth, Learn V2 access, foreign-owner, pilot-scoped, archived, tombstoned, and missing-user isolation', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seededA = await seedPhaseFOwner(t, USER_A)
    await seedPhaseFOwner(t, USER_B)
    await seedPhaseFOwner(t, USER_UNENTITLED, { learnV2Enabled: false })
    const archivedSeed = await seedPhaseFOwner(t, { tokenIdentifier: 'https://phase-f.example|arch', name: 'Arch', email: 'arch@example.com' }, { voidStatus: 'archived' })
    const pilotSeed = await seedPhaseFOwner(t, { tokenIdentifier: 'https://phase-f.example|pilot', name: 'Pilot', email: 'pilot@example.com' }, { pilotScoped: true })
    const snapshotJson = JSON.stringify(buildSnapshot({ sourceDependencies: [] }))

    // Unauthenticated & unentitled
    await expect(t.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
    const asUnentitled = t.withIdentity(USER_UNENTITLED)
    await expect(asUnentitled.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'k1', snapshotJson,
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Foreign owner
    const asB = t.withIdentity(USER_B)
    expect(await asB.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })).toBeNull()
    await expect(asB.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'k-foreign', snapshotJson,
    })).rejects.toThrow(/access denied/i)
    await expect(asB.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId, milestoneRevisionId: 'msrev-foreign',
      measurementObjectiveId: seededA.objectiveId, preregistrationId: 'prereg-v1', randomizationSalt: 'salt-12345678',
    })).rejects.toThrow(/access denied/i)

    // Archived void & pilot-scoped void fail closed
    const asArch = t.withIdentity({ tokenIdentifier: 'https://phase-f.example|arch', name: 'Arch', email: 'arch@example.com' })
    expect(await asArch.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: archivedSeed.learningVoidId })).toBeNull()
    await expect(asArch.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: archivedSeed.learningVoidId, objectiveId: archivedSeed.objectiveId, idempotencyKey: 'k-arch', snapshotJson,
    })).rejects.toThrow(/access denied/i)

    const asPilot = t.withIdentity({ tokenIdentifier: 'https://phase-f.example|pilot', name: 'Pilot', email: 'pilot@example.com' })
    await expect(asPilot.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: pilotSeed.learningVoidId })).rejects.toThrow(/pilot_space_generation_off/i)
    await expect(asPilot.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: pilotSeed.learningVoidId, objectiveId: pilotSeed.objectiveId, idempotencyKey: 'k-pilot', snapshotJson,
    })).rejects.toThrow(/pilot_space_generation_off|access denied/i)

    // Account deletion tombstone & missing user fail closed
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_B.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME + 200,
        updatedAt: BASE_TIME + 200,
      })
    })
    await expect(asB.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
    const ghost = t.withIdentity({ tokenIdentifier: 'https://phase-f.example|ghost', name: 'Ghost', email: 'ghost@example.com' })
    await expect(ghost.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })).rejects.toThrow(/Learn V2 access denied/i)
  })

  test('executes full ADR-0015 E2E: freeze, digest/replay, point-of-use unstarted invalidation, linked replacement, admitted->submitted transitions', async () => {
    phaseFFlags.nextMovePlanner = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const snapshot = buildSnapshot()
    const expectedDigest = computePhaseFPlannerSnapshotDigest(snapshot)
    const frozen = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(snapshot),
      teachingExecutionRef: {
        version: 'learn-v2.teaching-execution.v1',
        kind: 'treatment',
        epochId: snapshot.teachingEpochId,
        digest: 'b'.repeat(64),
      },
    })
    expect(frozen).toMatchObject({
      ok: true, enabled: true, idempotentReplay: false, snapshotDigest: expectedDigest,
      workState: 'unstarted', revision: 1, awardsMastery: false,
      decision: { status: 'planned', move: 'worked_example', reasonCode: 'practising_worked_example_scaffold' },
    })
    if (!frozen.ok) throw new Error('expected ok')

    // Atomic owner flag stamped & pins recorded at rev 0
    const persisted = await t.run(async (ctx) => ({
      user: await ctx.db.get(seeded.userDocId),
      row: await ctx.db.get(frozen.decisionId),
    }))
    expect(persisted.user?.hasLearnM4PhaseFRecords).toBe(true)
    expect(persisted.row?.sourceAuthorityPins).toEqual([
      { canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: 0 },
    ])

    // Idempotent replay succeeds; conflicting idempotencyKey fails closed
    const replayedFreeze = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(snapshot),
      teachingExecutionRef: { version: 'learn-v2.teaching-execution.v1', kind: 'treatment', epochId: snapshot.teachingEpochId, digest: 'b'.repeat(64) },
    })
    expect(replayedFreeze).toMatchObject({ ok: true, idempotentReplay: true, decisionKey: frozen.decisionKey })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(buildSnapshot({ recentAssistedAttempts: 2 })),
    })).rejects.toThrow(/idempotencyKey already bound/i)

    // Point-of-use unstarted invalidation when evidence becomes stale -> does NOT advance or fabricate move
    const staleEval = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: frozen.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-pin-1',
      liveEvidenceAvailability: 'stale',
    })
    expect(staleEval).toMatchObject({
      ok: false, enabled: true, reason: 'evidence_stale', requiresLinkedReplacementDecision: true,
      workState: 'unstarted', pointOfUse: { action: 'invalidate_and_replan', reasonCode: 'evidence_stale' },
    })

    // Linked replacement decision for invalidated unstarted decision
    const replacementSnap = buildSnapshot({ recentAssistedAttempts: 1, evidenceDigest: 'c'.repeat(32) })
    const replaced = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-2', snapshotJson: JSON.stringify(replacementSnap),
      replacesDecisionKey: frozen.decisionKey,
    })
    expect(replaced).toMatchObject({
      ok: true, workState: 'unstarted', decision: { move: 'independent_practice' },
    })
    if (!replaced.ok) throw new Error('expected replacement ok')

    // Reject direct unstarted -> submitted skip
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: 'sub-1',
    })).toMatchObject({ ok: false, reason: 'invalid_work_state_transition', workState: 'unstarted' })

    // Admit unstarted -> admitted
    const admitted = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-pin-42',
    })
    expect(admitted).toMatchObject({
      ok: true, workState: 'admitted', revision: 2, originalActivityPinId: 'act-pin-42', originalSubmissionPinId: null,
      replay: { status: 'verified', exactMatch: true, move: 'independent_practice' },
      pointOfUse: { action: 'admit_decision' },
    })

    // Cannot replace an admitted decision, cannot transition backward, cannot mutate originalActivityPinId
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-3', snapshotJson: JSON.stringify(replacementSnap), replacesDecisionKey: replaced.decisionKey,
    })).rejects.toThrow(/Only unstarted Phase F decisions/i)
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey, targetWorkState: 'unstarted',
    })).toMatchObject({ ok: false, reason: 'invalid_work_state_transition', workState: 'admitted' })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalActivityPinId: 'act-tampered', originalSubmissionPinId: 'sub-pin-99',
    })).rejects.toThrow(/originalActivityPinId cannot be modified/i)

    // Query shows admitted decision resumes original pins
    const admittedState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    const liveAdmitted = admittedState?.decisions.find(d => d.decisionKey === replaced.decisionKey)
    expect(liveAdmitted).toMatchObject({
      availability: 'available', workState: 'admitted', originalActivityPinId: 'act-pin-42',
      pointOfUse: { action: 'resume_original_pins', preserveOriginalPins: true, originalActivityPinId: 'act-pin-42' },
    })

    // Submit admitted -> submitted
    const submitted = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: 'sub-pin-99',
    })
    expect(submitted).toMatchObject({
      ok: true, workState: 'submitted', revision: 3, originalActivityPinId: 'act-pin-42', originalSubmissionPinId: 'sub-pin-99',
      pointOfUse: { action: 'resume_original_pins', preserveOriginalPins: true },
    })

    // Cannot regress submitted -> admitted or mutate originalSubmissionPinId
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey, targetWorkState: 'admitted',
    })).toMatchObject({ ok: false, reason: 'invalid_work_state_transition', workState: 'submitted' })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: 'sub-tampered',
    })).rejects.toThrow(/originalSubmissionPinId cannot be modified/i)

    // Tampered policyVersion or snapshotDigest fails exact replay without fabricating a move
    await t.run(async (ctx) => {
      const tamperedSnap = { ...snapshot, policyVersion: 'learn-v2.m4-phase-f-planner.v99' }
      const tamperedDec = { ...frozen.decision, policyVersion: 'learn-v2.m4-phase-f-planner.v99' }
      await ctx.db.patch(frozen.decisionId, {
        policyVersion: 'learn-v2.m4-phase-f-planner.v99',
        snapshotJson: JSON.stringify(tamperedSnap),
        decisionJson: JSON.stringify(tamperedDec),
      })
    })
    const replayFail = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: frozen.decisionKey,
    })
    expect(replayFail).toMatchObject({
      ok: false, reason: 'unsupported_policy_version', replay: { status: 'unavailable', exactMatch: false, move: null },
    })
  })

  test('enforces canonical withdrawal, withdraw->reinstate non-revival, and rev-0 missing/incomplete/null/duplicate sourceAuthorityPins fail-closed', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. Source-backed decision pinned at rev 0 + non-source-backed decision
    const sourced = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'pin-sourced-1', snapshotJson: JSON.stringify(buildSnapshot({ sourceDependencies: [{ canonicalUrl: SOURCE_A }] })),
    })
    const nonSourced = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'pin-nonsourced-1', snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-no-src', sourceDependencies: [] })),
    })
    if (!sourced.ok || !nonSourced.ok) throw new Error('expected both frozen')

    // 2. Withdraw canonical authority -> fail closed across query & mutation while non-sourced stays available
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 1_000 })
    })
    const withdrawnState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(withdrawnState?.withdrawnSourceDetected).toBe(true)
    expect(withdrawnState?.decisions.find(d => d.decisionKey === sourced.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, decision: null,
    })
    expect(withdrawnState?.decisions.find(d => d.decisionKey === nonSourced.decisionKey)).toMatchObject({
      availability: 'available', plannedMove: 'worked_example',
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: sourced.decisionKey, targetWorkState: 'admitted', originalActivityPinId: 'act-w',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 3. Withdraw -> reinstate at rev 1 MUST NOT revive stale rev-0 decision!
    await reinstateCanonicalSourceAtRev1(t, SOURCE_A)
    const afterReinstate = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(afterReinstate?.withdrawnSourceDetected).toBe(true)
    expect(afterReinstate?.decisions.find(d => d.decisionKey === sourced.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, decision: null,
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: sourced.decisionKey, targetWorkState: 'admitted', originalActivityPinId: 'act-r1',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // Off-mode export also sees stale rev-0 pin as withdrawn after rev-1 reinstatement!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    const expPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 8 },
    })
    const exportedSourced = expPage.page.find((r: any) => r.decisionKey === sourced.decisionKey) as any
    const exportedNonSourced = expPage.page.find((r: any) => r.decisionKey === nonSourced.decisionKey) as any
    expect(exportedSourced).toMatchObject({ availability: 'source_withdrawn_suppressed', plannedMove: null, reasonCode: null })
    expect(exportedNonSourced).toMatchObject({ availability: 'available', plannedMove: 'worked_example' })

    // 4. Fresh replan at rev 1 succeeds & stays available
    phaseFFlags.nextMovePlanner = true
    const replanned = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'pin-replanned-rev1', replacesDecisionKey: sourced.decisionKey,
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-rev1', sourceDependencies: [{ canonicalUrl: SOURCE_A }] })),
    })
    expect(replanned).toMatchObject({ ok: true })
    if (!replanned.ok) throw new Error('expected replanned ok')
    const replannedState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(replannedState?.decisions.find(d => d.decisionKey === replanned.decisionKey)).toMatchObject({
      availability: 'available', plannedMove: 'worked_example',
    })

    // 5. Rev-0 missing / incomplete / null / duplicate sourceAuthorityPins ALL fail closed at rev 0 across query, mutation, and off-mode export!
    const rev0Decision = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'pin-rev0-srcb', snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-srcb', sourceDependencies: [{ canonicalUrl: SOURCE_B }] })),
    })
    if (!rev0Decision.ok) throw new Error('expected rev0Decision ok')

    const brokenPinCases: Array<{ label: string, pins: any }> = [
      { label: 'undefined', pins: undefined },
      { label: 'empty', pins: [] },
      { label: 'null pathRightsRevision', pins: [{ canonicalUrl: SOURCE_B, pathRightsRevision: null, representationRightsRevision: 0 }] },
      { label: 'null representationRightsRevision', pins: [{ canonicalUrl: SOURCE_B, pathRightsRevision: 0, representationRightsRevision: null }] },
      { label: 'duplicate pins', pins: [{ canonicalUrl: SOURCE_B, pathRightsRevision: 0, representationRightsRevision: 0 }, { canonicalUrl: SOURCE_B, pathRightsRevision: 0, representationRightsRevision: 0 }] },
    ]
    for (const c of brokenPinCases) {
      await t.run(async (ctx) => { await ctx.db.patch(rev0Decision.decisionId, { sourceAuthorityPins: c.pins }) })
      const st = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
      expect(st?.decisions.find(d => d.decisionKey === rev0Decision.decisionKey), c.label).toMatchObject({
        availability: 'source_withdrawn_suppressed', plannedMove: null, decision: null,
      })
      expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
        learningVoidId: seeded.learningVoidId, decisionKey: rev0Decision.decisionKey, targetWorkState: 'admitted', originalActivityPinId: 'act-b',
      }), c.label).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

      phaseFFlags.nextMovePlanner = false
      const offExp = await asA.query(api.dataExport.getUserDataPage, {
        collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 8 },
      })
      expect((offExp.page.find((r: any) => r.decisionKey === rev0Decision.decisionKey) as any)?.availability, c.label).toBe('source_withdrawn_suppressed')
      phaseFFlags.nextMovePlanner = true
    }
  })

  test('executes full ADR-0016 E2E: pre-named measurementObjectiveId validation, immutable arm, graph-successor arm preservation, separate ITT exposure', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Reject measurementObjectiveId from WRONG milestone BEFORE assignment
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-bad-obj', measurementObjectiveId: seeded.otherObjectiveId,
      preregistrationId: 'prereg-2026-v1', randomizationSalt: 'salt-experiment-1',
    })).rejects.toThrow(/must belong to the target milestone/i)

    // Deterministic root assignment
    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-v1-m1', measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-2026-v1', randomizationSalt: 'salt-experiment-1',
      sourceCanonicalUrls: [SOURCE_A],
    })
    expect(root).toMatchObject({ ok: true, idempotentReplay: false, awardsMastery: false })
    if (!root.ok) throw new Error('expected root ok')
    expect(['fixed', 'adaptive']).toContain(root.arm)
    expect(root.rootAssignmentKey).toBe(root.assignmentKey)

    // Idempotent retry returns exact same immutable assignment; mutating measurementObjectiveId rejects
    const retry = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-v1-m1', measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-2026-v1', randomizationSalt: 'salt-different-ignored',
      sourceCanonicalUrls: [SOURCE_A],
    })
    expect(retry).toMatchObject({ ok: true, idempotentReplay: true, assignmentKey: root.assignmentKey, arm: root.arm })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId,
      milestoneRevisionId: 'msrev-v1-m1', measurementObjectiveId: seeded.otherObjectiveId,
      preregistrationId: 'prereg-2026-v1', randomizationSalt: 'salt-experiment-1',
    })).rejects.toThrow(/immutable/i)

    // Create accepted Blueprint Revision 2 with successor milestone & objective
    const rev2 = await t.run(async (ctx) => {
      const rev2Id = await ctx.db.insert('learnBlueprintRevisions', {
        userId: USER_A.tokenIdentifier, blueprintId: seeded.blueprintId, learningVoidId: seeded.learningVoidId,
        revision: 2, recordRevision: 1, status: 'accepted', createdAt: BASE_TIME + 5_000, updatedAt: BASE_TIME + 5_000,
      })
      const ms2Id = await ctx.db.insert('learnMilestones', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: rev2Id, stableKey: 'ms-1', order: 0, title: 'Conditional Probability v2',
      })
      const obj2Id = await ctx.db.insert('learnObjectives', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: rev2Id, milestoneId: ms2Id, stableKey: 'obj-1', order: 0, title: 'Compute conditional probabilities v2',
      })
      return { rev2Id, ms2Id, obj2Id }
    })

    // Graph successor links to original assignment preserving original arm WITHOUT re-randomization!
    const successor = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: rev2.rev2Id,
      milestoneId: rev2.ms2Id, milestoneRevisionId: 'msrev-v2-m1',
      measurementObjectiveId: rev2.obj2Id, preregistrationId: 'prereg-2026-v1',
      parentMilestoneRevisionId: 'msrev-v1-m1',
    })
    expect(successor).toMatchObject({
      ok: true, idempotentReplay: false, arm: root.arm, rootAssignmentKey: root.assignmentKey,
      assignment: { arm: root.arm, predecessorAssignmentId: root.assignmentKey },
    })

    // Reject self-linkage
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-v1-m1', measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-2026-v1', parentMilestoneRevisionId: 'msrev-v1-m1',
    })).rejects.toThrow(/must differ/i)

    // Record separate delivered exposure linked to decision + assignment
    const dec = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'dec-for-exp', snapshotJson: JSON.stringify(buildSnapshot({ sourceDependencies: [{ canonicalUrl: SOURCE_A }] })),
    })
    if (!dec.ok) throw new Error('expected dec ok')
    const exp1 = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey, decisionKey: dec.decisionKey,
      exposureKey: 'exp-1', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: BASE_TIME + 30 * 86_400_000,
    })
    expect(exp1).toMatchObject({
      ok: true, idempotentReplay: false, exposureStatus: 'delivered', sourceWithdrawnSuppressed: false, awardsMastery: false,
    })
    // Idempotent replay succeeds; mutating status rejects
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey, decisionKey: dec.decisionKey,
      exposureKey: 'exp-1', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: BASE_TIME + 30 * 86_400_000,
    })).toMatchObject({ ok: true, idempotentReplay: true })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey, decisionKey: dec.decisionKey,
      exposureKey: 'exp-1', exposureStatus: 'not_delivered', deliveredMove: null,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).rejects.toThrow(/immutable/i)

    // Withdraw SOURCE_A -> recording new exposure retains ITT linkage as withdrawn_suppressed (deliveredMove: null), and existing delivered exposure projects suppressed!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 10_000 })
    })
    const expAfterWithdrawal = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey,
      exposureKey: 'exp-2-withdrawn', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 11_000, outcomeWindowClosedAtMs: null,
    })
    expect(expAfterWithdrawal).toMatchObject({
      ok: true, exposureStatus: 'withdrawn_suppressed', sourceWithdrawnSuppressed: true,
      exposure: { exposureStatus: 'withdrawn_suppressed', deliveredMove: null, assignmentId: root.assignmentKey },
    })
    const stateAfter = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(stateAfter?.withdrawnSourceDetected).toBe(true)
    expect(stateAfter?.deliveredExposures.find(e => e.exposureKey === 'exp-1')).toMatchObject({
      exposureStatus: 'withdrawn_suppressed', deliveredMove: null, availability: 'source_withdrawn_suppressed', assignmentKey: root.assignmentKey,
    })
  })

  test('rejects Learn Standard #20 disclosures pre-DB across primary, nested, and cross-field payloads', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const withAnswerKey = JSON.stringify({ ...buildSnapshot({ sourceDependencies: [] }), answerKey: 'secret-42' })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's20-1', snapshotJson: withAnswerKey,
    })).rejects.toThrow(/Standard #20/i)

    const withRubricInId = JSON.stringify(buildSnapshot({ conceptId: 'rubricCriteria-leak', sourceDependencies: [] }))
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's20-2', snapshotJson: withRubricInId,
    })).rejects.toThrow(/Standard #20/i)

    const withLearnerBrief = JSON.stringify({ ...buildSnapshot({ sourceDependencies: [] }), learnerBrief: 'private brief' })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's20-3', snapshotJson: withLearnerBrief,
    })).rejects.toThrow(/Standard #20/i)

    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-rubric-1', measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-v1', randomizationSalt: 'salt-12345678',
    })).rejects.toThrow(/Standard #20/i)

    await expect(asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: 'mseq_1234567890abcdef12345678',
      exposureKey: 'exp-answerKey-1', exposureStatus: 'not_delivered', deliveredMove: null,
      recordedAtMs: BASE_TIME, outcomeWindowClosedAtMs: null,
    })).rejects.toThrow(/Standard #20/i)

    const count = await t.run(async ctx => (await ctx.db.query('learnM4PhaseFNextMoveDecisions').take(5)).length)
    expect(count).toBe(0)
  })

  test('supports off-mode dataExport (with open-assessment redaction), ordinary +0 parity, and full owner accountDeletion drain', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seededA = await seedPhaseFOwner(t, USER_A)
    const seededB = await seedPhaseFOwner(t, USER_B)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    const decA = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId,
      idempotencyKey: 'exp-dec-a', snapshotJson: JSON.stringify(buildSnapshot({ sourceDependencies: [] })),
    })
    const assignA = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId,
      milestoneRevisionId: 'msrev-exp-a', measurementObjectiveId: seededA.objectiveId,
      preregistrationId: 'prereg-v1', randomizationSalt: 'salt-export-1',
    })
    if (!decA.ok || !assignA.ok) throw new Error('expected A records')
    await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seededA.learningVoidId, assignmentKey: assignA.assignmentKey, decisionKey: decA.decisionKey,
      exposureKey: 'exp-a-1', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME, outcomeWindowClosedAtMs: null,
    })
    await asB.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededB.learningVoidId, objectiveId: seededB.objectiveId,
      idempotencyKey: 'exp-dec-b', snapshotJson: JSON.stringify(buildSnapshot({ sourceDependencies: [] })),
    })

    // Flip capability flags OFF before export & account deletion!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false

    const metaA = await asA.query(api.dataExport.getExportMetadata, {})
    expect(metaA.m4PhaseFCollections).toEqual(expect.arrayContaining([...LEARN_M4_PHASE_F_OWNER_COLLECTIONS]))

    const authIdA = await authorizeExport(asA)
    const decPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authIdA, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(decPage.page).toHaveLength(1)
    const exportedRow = decPage.page[0] as Record<string, unknown>
    expect(exportedRow).toMatchObject({ decisionKey: decA.decisionKey, availability: 'available', plannedMove: 'worked_example', awardsMastery: false })
    expect(exportedRow).not.toHaveProperty('snapshotJson')
    expect(exportedRow).not.toHaveProperty('decisionJson')
    expect(exportedRow).not.toHaveProperty('sourceCanonicalUrls')
    expect(exportedRow).not.toHaveProperty('sourceAuthorityPins')

    // Open assessment redacts plannedMove & reasonCode and stamps contentRedactedForAssessment
    await t.run(async (ctx) => {
      const meas = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      await ctx.db.patch(meas.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        openAt: BASE_TIME - 1_000,
        closeAt: BASE_TIME + 60_000,
      })
    })
    const authIdOpen = await authorizeExport(asA)
    const redactedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authIdOpen, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(redactedPage.page[0]).toMatchObject({
      decisionKey: decA.decisionKey, plannedMove: null, reasonCode: null, contentRedactedForAssessment: true,
    })

    // Full accountDeletion drain in off-mode deletes ALL of USER_A's Phase F records without touching USER_B
    const drained = await t.run(async ctx => await deleteOwnerLearnM4PhaseFRecordsBatchInTx(ctx, USER_A.tokenIdentifier, 32))
    expect(drained).toBe(3)
    const remaining = await t.run(async (ctx) => ({
      aDec: (await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      aAssign: (await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      aExp: (await ctx.db.query('learnM4PhaseFDeliveredExposures').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      bDec: (await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).take(5)).length,
    }))
    expect(remaining).toEqual({ aDec: 0, aAssign: 0, aExp: 0, bDec: 1 })

    // Also verify registered accountDeletion mutation invokes deleteOwnerLearnM4PhaseFRecordsBatchInTx
    const bUser = await t.run(async ctx => (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_B.tokenIdentifier)).unique())!)
    expect(bUser.hasLearnM4PhaseFRecords).toBe(true)
    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: USER_B.tokenIdentifier })
    for (let step = 0; step < 120; step++) {
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: USER_B.tokenIdentifier })
      const phase = (await t.query(internal.accountDeletion.getDeletionTombstone, { userId: USER_B.tokenIdentifier }))?.phase
      if (phase === 'waitingExternal' || phase === 'complete') break
    }
    const bAfterFullDelete = await t.run(async ctx => (await ctx.db.query('learnM4PhaseFNextMoveDecisions').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).take(5)).length)
    expect(bAfterFullDelete).toBe(0)
  })

  test('enforces revision-scoped bounded .take(N+1) reads and per-void caps fail-closed', async () => {
    phaseFFlags.nextMovePlanner = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    const snap = buildSnapshot({ sourceDependencies: [] })
    const digest = computePhaseFPlannerSnapshotDigest(snap)

    // Seed old revision row + cap rows on active revision
    const oldRevId = await t.run(async (ctx) => {
      const oldRev = await ctx.db.insert('learnBlueprintRevisions', {
        userId: USER_A.tokenIdentifier, blueprintId: seeded.blueprintId, learningVoidId: seeded.learningVoidId,
        revision: 0, recordRevision: 1, status: 'superseded', createdAt: BASE_TIME - 10_000, updatedAt: BASE_TIME - 10_000,
      })
      const baseRow = {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
        policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, snapshotDigest: digest,
        snapshotJson: JSON.stringify(snap), decisionJson: JSON.stringify({
          status: 'planned', policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION, move: 'worked_example',
          reasonCode: 'practising_worked_example_scaffold', snapshotDigest: digest, evidenceDigest: snap.evidenceDigest,
          teachingEpochId: snap.teachingEpochId, opportunityId: snap.opportunityId, conceptId: snap.conceptId,
          sourceDependencies: [], sourceDependenciesDigest: '0'.repeat(64), withdrawnSourceCount: 0, awardsMastery: false,
        }),
        plannedMove: 'worked_example' as const, reasonCode: 'practising_worked_example_scaffold',
        workState: 'unstarted' as const, rightsDependent: false, sourceCanonicalUrls: [],
        awardsMastery: false as const, revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      }
      await ctx.db.insert('learnM4PhaseFNextMoveDecisions', { ...baseRow, blueprintRevisionId: oldRev, decisionKey: 'pfd_old_rev', idempotencyKey: 'idem_old_rev' })
      for (let i = 0; i < M4_PHASE_F_BOUNDED_LIMITS.maxDecisionsPerVoid - 1; i++) {
        await ctx.db.insert('learnM4PhaseFNextMoveDecisions', { ...baseRow, blueprintRevisionId: seeded.blueprintRevisionId, decisionKey: `pfd_cap_${i}`, idempotencyKey: `idem_cap_${i}` })
      }
      return oldRev
    })

    // Query active revision excludes oldRevId row
    const activeState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(activeState?.decisions.every(d => d.decisionKey !== 'pfd_old_rev')).toBe(true)
    expect(oldRevId).toBeTruthy()

    // Per-void cap blocks new decision write (48 total across void: 1 old + 47 active)
    const capBlocked = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'idem-over-cap', snapshotJson: JSON.stringify(snap),
    })
    expect(capBlocked).toEqual({ ok: false, enabled: true, reason: 'void_decision_cap_exceeded', awardsMastery: false })

    // Overflow (> maxDecisionsPerVoid) in active revision triggers N+1 sentinel fail-closed (null)
    await t.run(async (ctx) => {
      for (let i = 0; i < 2; i++) {
        await ctx.db.insert('learnM4PhaseFNextMoveDecisions', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId, decisionKey: `pfd_overflow_${i}`, policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
          snapshotDigest: digest, snapshotJson: JSON.stringify(snap), decisionJson: JSON.stringify({}),
          plannedMove: 'worked_example', reasonCode: 'practising_worked_example_scaffold', workState: 'unstarted',
          rightsDependent: false, sourceCanonicalUrls: [], idempotencyKey: `idem_overflow_${i}`,
          awardsMastery: false, revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
        })
      }
    })
    expect(await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })).toBeNull()
  })
})
