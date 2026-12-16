/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import { commitVerifiedPublicAccess, readAuthority, readRepresentationAuthority, withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import {
  M4_PHASE_F_BOUNDED_LIMITS,
  deleteOwnerLearnM4PhaseFRecordsBatchInTx,
  deriveCanonicalMilestoneRevisionId,
  isPhaseFRowSourceWithdrawnForExportInTx,
  projectLearnM4PhaseFRowForOwnerExport,
} from './learnM4PhaseFPlanner'
import { M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST, M1_CLOSED_BETA_TEACHING_EPOCH_ID } from './lib/learnV2TeachingEpochRegistry'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_M4_PHASE_F_OWNER_COLLECTIONS } from './lib/learnV2PersonalExportCollections'
import {
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
  computePhaseFPlannerSnapshotDigest,
  phaseFPlannerSnapshotSchema,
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

async function seedAuthoritativePhaseFPins(
  t: TestConvex<typeof schema>,
  userId: string,
  scope: {
    readonly learningVoidId: import('./_generated/dataModel').Id<'learningVoids'>
    readonly blueprintRevisionId: import('./_generated/dataModel').Id<'learnBlueprintRevisions'>
    readonly objectiveId: import('./_generated/dataModel').Id<'learnObjectives'>
  },
  options: { readonly keySuffix?: string, readonly sourceSnapshotIds?: readonly import('./_generated/dataModel').Id<'learnSourceSnapshots'>[] } = {},
) {
  return await t.run(async (ctx) => {
    const suffix = options.keySuffix ?? 'default'
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId, learningVoidId: scope.learningVoidId, revision: 1, createdAt: BASE_TIME,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      learningVoidId: scope.learningVoidId,
      studyPlanId,
      revision: 1,
      recordRevision: 1,
      blueprintRevisionId: scope.blueprintRevisionId,
      blueprintRecordRevision: 1,
      status: 'accepted',
      acceptedAt: BASE_TIME,
      timezone: 'UTC',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: scope.objectiveId,
      status: 'ready',
      revision: 1,
      scheduledStartAt: BASE_TIME,
    })
    const attemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: scope.blueprintRevisionId,
      objectiveId: scope.objectiveId,
      studySessionId,
      kind: 'independent_application',
      attemptedAt: BASE_TIME + 500,
      idempotencyKey: `phase-f-pin-attempt-${suffix}`,
      serverScorePercent: 90,
      response: 'Grounded response for Phase F authoritative pin.',
      usedHint: false,
      usedReveal: false,
      allEssentialCriteriaMet: true,
      masteryStateBefore: 'guided',
      masteryStateAfter: 'independent',
      ...(options.sourceSnapshotIds !== undefined ? { sourceSnapshotIdsJson: JSON.stringify(options.sourceSnapshotIds) } : {}),
    })
    return {
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      attemptId,
      activityPinId: String(studySessionId),
      submissionPinId: String(attemptId),
    }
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
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-v1',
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
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId,
      measurementObjectiveId: seededA.objectiveId, preregistrationId: 'prereg-v1',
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
    const approvedRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
      digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    }
    await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
      tokenIdentifier: USER_A.tokenIdentifier, arm: 'treatment',
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    })
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.learningVoidId, { teachingExecutionRef: approvedRef })
      await ctx.db.patch(seeded.blueprintRevisionId, { teachingExecutionRef: approvedRef })
    })

    const snapshot = buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID })
    const expectedDigest = computePhaseFPlannerSnapshotDigest(snapshot)
    const frozen = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(snapshot),
      teachingEpochBinding: approvedRef,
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
    expect(persisted.row?.teachingEpochBinding).toEqual(approvedRef)
    expect(persisted.row?.sourceAuthorityPins).toEqual([
      { canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: 0 },
    ])

    // Idempotent replay succeeds; conflicting idempotencyKey fails closed
    const replayedFreeze = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(snapshot),
      teachingEpochBinding: approvedRef,
    })
    expect(replayedFreeze).toMatchObject({ ok: true, idempotentReplay: true, decisionKey: frozen.decisionKey })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'freeze-idem-1',
      snapshotJson: JSON.stringify(buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, recentAssistedAttempts: 2 })),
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

    // Linked replacement decision for invalidated unstarted decision atomically supersedes predecessor
    const replacementSnap = buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, recentAssistedAttempts: 1, evidenceDigest: 'c'.repeat(32) })
    const replaced = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-2', snapshotJson: JSON.stringify(replacementSnap),
      replacesDecisionKey: frozen.decisionKey,
    })
    expect(replaced).toMatchObject({
      ok: true, workState: 'unstarted', decision: { move: 'independent_practice' },
    })
    if (!replaced.ok) throw new Error('expected replacement ok')
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: frozen.decisionKey, targetWorkState: 'admitted', originalActivityPinId: 'act-stale-retry',
    })).toMatchObject({ ok: false, reason: 'decision_superseded', supersededByDecisionKey: replaced.decisionKey })

    // Reject direct unstarted -> submitted skip
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: 'sub-1',
    })).toMatchObject({ ok: false, reason: 'invalid_work_state_transition', workState: 'unstarted' })

    // Admit unstarted -> admitted with real authoritative owned server records
    const pins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
    }, { keySuffix: 'adr15-e2e' })
    const admitted = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: pins.activityPinId,
    })
    expect(admitted).toMatchObject({
      ok: true, workState: 'admitted', revision: 2, originalActivityPinId: pins.activityPinId, originalSubmissionPinId: null,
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
      targetWorkState: 'submitted', originalActivityPinId: 'act-tampered', originalSubmissionPinId: pins.submissionPinId,
    })).rejects.toThrow(/originalActivityPinId cannot be modified/i)

    // Query shows admitted decision resumes original pins & superseded predecessor is non-actionable
    const admittedState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    const liveAdmitted = admittedState?.decisions.find(d => d.decisionKey === replaced.decisionKey)
    expect(liveAdmitted).toMatchObject({
      availability: 'available', workState: 'admitted', originalActivityPinId: pins.activityPinId,
      pointOfUse: { action: 'resume_original_pins', preserveOriginalPins: true, originalActivityPinId: pins.activityPinId },
    })
    expect(admittedState?.decisions.find(d => d.decisionKey === frozen.decisionKey)).toMatchObject({
      availability: 'superseded', reasonCode: 'decision_superseded', supersededByDecisionKey: replaced.decisionKey,
      plannedMove: null, decision: null, pointOfUse: null,
    })

    // Submit admitted -> submitted
    const submitted = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: replaced.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: pins.submissionPinId,
    })
    expect(submitted).toMatchObject({
      ok: true, workState: 'submitted', revision: 3, originalActivityPinId: pins.activityPinId, originalSubmissionPinId: pins.submissionPinId,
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

    // Tampered policyVersion on a non-superseded decision fails exact replay without fabricating a move
    const freshForTamper = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'freeze-idem-tamper', snapshotJson: JSON.stringify(buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, opportunityId: 'opp-tamper' })),
    })
    if (!freshForTamper.ok) throw new Error('expected freshForTamper ok')
    await t.run(async (ctx) => {
      const tamperedSnap = { ...buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, opportunityId: 'opp-tamper' }), policyVersion: 'learn-v2.m4-phase-f-planner.v99' }
      const tamperedDec = { ...freshForTamper.decision, policyVersion: 'learn-v2.m4-phase-f-planner.v99' }
      await ctx.db.patch(freshForTamper.decisionId, {
        policyVersion: 'learn-v2.m4-phase-f-planner.v99',
        snapshotJson: JSON.stringify(tamperedSnap),
        decisionJson: JSON.stringify(tamperedDec),
      })
    })
    const replayFail = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: freshForTamper.decisionKey,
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
      measurementObjectiveId: seeded.otherObjectiveId, preregistrationId: 'prereg-2026-v1',
    })).rejects.toThrow(/must belong to the target milestone/i)

    // Deterministic root assignment (canonical server-derived milestoneRevisionId & server salt)
    const canonicalRev1 = deriveCanonicalMilestoneRevisionId(seeded.blueprintRevisionId, seeded.milestoneId)
    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: canonicalRev1, measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-2026-v1', sourceCanonicalUrls: [SOURCE_A],
    })
    expect(root).toMatchObject({ ok: true, idempotentReplay: false, milestoneRevisionId: canonicalRev1, awardsMastery: false })
    if (!root.ok) throw new Error('expected root ok')
    expect(['fixed', 'adaptive']).toContain(root.arm)
    expect(root.rootAssignmentKey).toBe(root.assignmentKey)

    // Idempotent retry returns exact same immutable assignment; mutating milestoneRevisionId or milestone rejects
    const retry = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-2026-v1',
      sourceCanonicalUrls: [SOURCE_A],
    })
    expect(retry).toMatchObject({ ok: true, idempotentReplay: true, assignmentKey: root.assignmentKey, arm: root.arm })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId,
      milestoneRevisionId: canonicalRev1, measurementObjectiveId: seeded.otherObjectiveId,
      preregistrationId: 'prereg-2026-v1',
    })).rejects.toThrow(/must match the canonical server-derived/i)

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
    const canonicalRev2 = deriveCanonicalMilestoneRevisionId(rev2.rev2Id, rev2.ms2Id)
    const successor = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: rev2.rev2Id,
      milestoneId: rev2.ms2Id, milestoneRevisionId: canonicalRev2,
      measurementObjectiveId: rev2.obj2Id, preregistrationId: 'prereg-2026-v1',
      parentMilestoneRevisionId: canonicalRev1,
    })
    expect(successor).toMatchObject({
      ok: true, idempotentReplay: false, arm: root.arm, rootAssignmentKey: root.assignmentKey,
      assignment: { arm: root.arm, predecessorAssignmentId: root.assignmentKey },
    })

    // Reject self-linkage
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: canonicalRev1, measurementObjectiveId: seeded.objectiveId,
      preregistrationId: 'prereg-2026-v1', parentMilestoneRevisionId: canonicalRev1,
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
      preregistrationId: 'prereg-v1',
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
      measurementObjectiveId: seededA.objectiveId, preregistrationId: 'prereg-v1',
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

  test('propagates parent-to-child withdrawals across earlier blueprint revisions, linked decisions with nextMove=false, missing/over-depth chains, and off-mode export (Stage 0 #1)', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // 1. Seed a real source identity + snapshot in void, create root assignment in rev1 & successor in rev2
    const snapIds = await t.run(async (ctx) => {
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'folder_document',
        externalKey: 'doc-mit-1805', canonicalUrl: SOURCE_B, title: 'MIT OCW 18.05 Notes',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: identityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const rev2Id = await ctx.db.insert('learnBlueprintRevisions', {
        userId: USER_A.tokenIdentifier, blueprintId: seeded.blueprintId, learningVoidId: seeded.learningVoidId,
        revision: 2, recordRevision: 1, status: 'accepted', createdAt: BASE_TIME + 1_000, updatedAt: BASE_TIME + 1_000,
      })
      const ms2Id = await ctx.db.insert('learnMilestones', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: rev2Id, stableKey: 'ms-1', order: 0, title: 'Cond Prob v2',
      })
      const obj2Id = await ctx.db.insert('learnObjectives', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: rev2Id, milestoneId: ms2Id, stableKey: 'obj-1', order: 0, title: 'Obj v2',
      })
      return { identityId, snapId, rev2Id, ms2Id, obj2Id }
    })

    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-prop-1',
      sourceCanonicalUrls: [SOURCE_A],
    })
    if (!root.ok) throw new Error('expected root ok')
    const child = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: snapIds.rev2Id,
      milestoneId: snapIds.ms2Id, measurementObjectiveId: snapIds.obj2Id,
      preregistrationId: 'prereg-prop-1', parentMilestoneRevisionId: root.milestoneRevisionId,
    })
    if (!child.ok) throw new Error('expected child ok')

    // Clear child's own sourceCanonicalUrls to prove suppression propagates strictly from rev1 parent!
    await t.run(async (ctx) => {
      await ctx.db.patch(child.assignmentId, { sourceCanonicalUrls: [], sourceAuthorityPins: [], rightsDependent: false })
    })
    // Withdraw SOURCE_A -> rev2 query & off-mode export MUST suppress child via rev1 parent
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 2_000 })
    })
    const rev2State = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: snapIds.rev2Id,
    })
    expect(rev2State?.withdrawnSourceDetected).toBe(true)
    expect(rev2State?.milestoneAssignments.find(a => a.assignmentKey === child.assignmentKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', assignment: null,
    })
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId1 = await authorizeExport(asA)
    const expAssign = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFMilestoneAssignments', authorizationId: authId1, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect((expAssign.page.find((r: any) => r.assignmentKey === child.assignmentKey) as any)?.availability).toBe('source_withdrawn_suppressed')

    // 2. Exposure linked to decision (with sourceSnapshotId dep) & assignment: suppress even when nextMove=false && sequencing=true AND off-mode export!
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const cleanRoot = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId,
      measurementObjectiveId: seeded.otherObjectiveId, preregistrationId: 'prereg-prop-2',
    })
    if (!cleanRoot.ok) throw new Error('expected cleanRoot ok')
    const snapDec = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.otherObjectiveId,
      idempotencyKey: 'dec-snap-dep',
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-snap-dep',
        sourceDependencies: [{ canonicalUrl: SOURCE_B, sourceSnapshotId: String(snapIds.snapId) }],
      })),
    })
    if (!snapDec.ok) throw new Error('expected snapDec ok')
    const linkedExp = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: cleanRoot.assignmentKey, decisionKey: snapDec.decisionKey,
      exposureKey: 'exp-linked-dec', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 3_000, outcomeWindowClosedAtMs: null,
    })
    if (!linkedExp.ok) throw new Error('expected linkedExp ok')

    // Clear exposure's own URLs & mark snapshot purged so suppression comes strictly from linked decision's sourceSnapshotId!
    await t.run(async (ctx) => {
      await ctx.db.patch(linkedExp.exposureId, { sourceCanonicalUrls: [], sourceAuthorityPins: [], rightsDependent: false })
      await ctx.db.patch(snapIds.snapId, { evidencePurgedAt: BASE_TIME + 4_000 })
    })
    // Flip nextMovePlanner=false while keeping milestoneSequencingExperiment=true!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = true
    const seqOnlyState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(seqOnlyState?.decisions).toEqual([])
    expect(seqOnlyState?.withdrawnSourceDetected).toBe(true)
    expect(seqOnlyState?.deliveredExposures.find(e => e.exposureKey === 'exp-linked-dec')).toMatchObject({
      exposureStatus: 'withdrawn_suppressed', deliveredMove: null, availability: 'source_withdrawn_suppressed', exposure: null,
    })
    // Off-mode export suppresses exposure via linked decision snapshot dep too!
    phaseFFlags.milestoneSequencingExperiment = false
    const authId2 = await authorizeExport(asA)
    const expExposures = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFDeliveredExposures', authorizationId: authId2, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect(expExposures.page.find((r: any) => r.exposureKey === 'exp-linked-dec')).toMatchObject({
      exposureStatus: 'withdrawn_suppressed', availability: 'source_withdrawn_suppressed',
    })

    // 3. Missing parent assignment & ancestor depth > 8 both fail closed in live read and off-mode export
    await t.run(async (ctx) => {
      await ctx.db.patch(child.assignmentId, { parentMilestoneRevisionId: 'msrev-nonexistent-parent' })
    })
    phaseFFlags.milestoneSequencingExperiment = true
    const missingParentState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: snapIds.rev2Id,
    })
    expect(missingParentState?.milestoneAssignments.find(a => a.assignmentKey === child.assignmentKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', assignment: null,
    })
    // Build a depth-9 chain on cleanRoot -> fails closed when exceeding maxAncestorDepth (8)
    await t.run(async (ctx) => {
      const baseRow = (await ctx.db.get(cleanRoot.assignmentId))!
      const { _id: _omitId, _creationTime: _omitCt, ...fields } = baseRow
      for (let d = 1; d <= 9; d++) {
        await ctx.db.insert('learnM4PhaseFMilestoneAssignments', {
          ...fields,
          blueprintRevisionId: snapIds.rev2Id,
          milestoneId: snapIds.ms2Id,
          measurementObjectiveId: snapIds.obj2Id,
          milestoneRevisionId: `msrev-chain-${d}`,
          assignmentKey: `mseq_chain_${d}`,
          parentMilestoneRevisionId: d === 1 ? cleanRoot.milestoneRevisionId : `msrev-chain-${d - 1}`,
          sourceCanonicalUrls: [],
          sourceAuthorityPins: [],
          rightsDependent: false,
        })
      }
    })
    const deepState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: snapIds.rev2Id,
    })
    expect(deepState?.milestoneAssignments.find(a => a.assignmentKey === 'mseq_chain_8')?.availability).toBe('available')
    expect(deepState?.milestoneAssignments.find(a => a.assignmentKey === 'mseq_chain_9')).toMatchObject({
      availability: 'source_withdrawn_suppressed', assignment: null,
    })
    phaseFFlags.milestoneSequencingExperiment = false
    const authId3 = await authorizeExport(asA)
    const expDeepRows: Array<Record<string, unknown>> = []
    let cursor: string | null = null
    for (let p = 0; p < 5; p++) {
      const page: { page: unknown[], isDone: boolean, continueCursor: string } = await asA.query(api.dataExport.getUserDataPage, {
        collection: 'learnM4PhaseFMilestoneAssignments', authorizationId: authId3, paginationOpts: { cursor, numItems: 8 },
      })
      expDeepRows.push(...(page.page as Array<Record<string, unknown>>))
      if (page.isDone) break
      cursor = page.continueCursor
    }
    expect(expDeepRows.find(r => r.assignmentKey === 'mseq_chain_8')?.availability).toBe('available')
    expect(expDeepRows.find(r => r.assignmentKey === 'mseq_chain_9')?.availability).toBe('source_withdrawn_suppressed')
  })

  test('closes all 4 Stage 0 #2 fail-open gaps (unnormalizable sourceSnapshotId, rejected snapshot, invalid snapshotJson export, withdrawn_suppressed exposure rightsDependent/export)', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Gap 1: Unnormalizable sourceSnapshotId fails closed on freeze!
    const badSnapIdRes = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'idem-bad-snap-id',
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-bad-snap-id',
        sourceDependencies: [{ canonicalUrl: SOURCE_A, sourceSnapshotId: 'not_a_valid_convex_id_format' }],
      })),
    })
    expect(badSnapIdRes).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed', awardsMastery: false })

    // Gap 2: Rejected snapshot (status: 'rejected') in void fails closed in collectVoidWithdrawalContextInTx!
    await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'user_url',
        externalKey: SOURCE_B, canonicalUrl: SOURCE_B, publicLocator: SOURCE_B, title: 'Rejected Source',
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: id,
        revision: 1, status: 'rejected', effectiveStatus: 'rejected', rightsStatus: 'permitted',
        createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
    })
    const rejectedSnapRes = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'idem-rejected-snap',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-rej', sourceDependencies: [{ canonicalUrl: SOURCE_B }] })),
    })
    expect(rejectedSnapRes).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed', awardsMastery: false })

    // Gap 3: Valid JSON failing phaseFPlannerSnapshotSchema.safeParse fails closed in off-mode export!
    const validDec = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId,
      idempotencyKey: 'idem-invalid-json-export',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-inv-exp', sourceDependencies: [] })),
    })
    if (!validDec.ok) throw new Error('expected validDec ok')
    await t.run(async (ctx) => {
      await ctx.db.patch(validDec.decisionId, { snapshotJson: JSON.stringify({ invalidSchema: true }) })
    })
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    const expDec = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(expDec.page.find((r: any) => r.decisionKey === validDec.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, reasonCode: null,
    })

    // Gap 4: Persisted withdrawn_suppressed exposure with no URLs stamps rightsDependent: true and projects availability: 'source_withdrawn_suppressed'
    phaseFFlags.milestoneSequencingExperiment = true
    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-ws',
    })
    if (!root.ok) throw new Error('expected root ok')
    const wsExp = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey,
      exposureKey: 'exp-explicit-ws', exposureStatus: 'withdrawn_suppressed', deliveredMove: null,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })
    if (!wsExp.ok) throw new Error('expected wsExp ok')
    const storedExp = await t.run(async ctx => (await ctx.db.get(wsExp.exposureId))!)
    expect(storedExp.rightsDependent).toBe(true)
    expect(projectLearnM4PhaseFRowForOwnerExport('learnM4PhaseFDeliveredExposures', storedExp, {
      openAssessmentActive: false, sourceWithdrawn: false,
    })).toMatchObject({ availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed' })
    phaseFFlags.milestoneSequencingExperiment = false
    const expPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFDeliveredExposures', authorizationId: authId, paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(expPage.page.find((r: any) => r.exposureKey === 'exp-explicit-ws')).toMatchObject({
      availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed',
    })
  })

  test('enforces Stage 0 #3 replay immutability, exposure URL-omitted replay, rightsDependent empty-URL replay fail-closed, and pre-DB snapshot short-circuit', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const seededB = await seedPhaseFOwner(t, USER_B)
    const asA = t.withIdentity(USER_A)

    // 1. Pre-DB short-circuit on withdrawn/unavailable snapshot input (runs BEFORE scope check -> even foreign void returns fail-closed envelope, not access error, with 0 DB writes!)
    for (const avail of ['source_withdrawn_suppressed', 'evidence_unavailable'] as const) {
      const snap = buildSnapshot({ opportunityId: `opp-pre-${avail}`, evidenceAvailability: avail, sourceDependencies: [] })
      const res = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
        learningVoidId: seededB.learningVoidId, objectiveId: seededB.objectiveId,
        idempotencyKey: `idem-pre-${avail}`, snapshotJson: JSON.stringify(snap),
      })
      expect(res).toEqual({
        ok: false, enabled: true, reason: avail,
        snapshotDigest: computePhaseFPlannerSnapshotDigest(snap), awardsMastery: false,
      })
    }
    expect(await t.run(async ctx => (await ctx.db.query('learnM4PhaseFNextMoveDecisions').take(5)).length)).toBe(0)

    // 2. assignMilestoneSequencing replay rejects mismatched preregistrationId & corrupted stored assignmentJson
    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-original',
    })
    if (!root.ok) throw new Error('expected root ok')
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-MISMATCH',
    })).rejects.toThrow(/immutable/i)

    // 3. recordDeliveredExposure replay WITHOUT re-sending sourceCanonicalUrls succeeds (no spurious withdrawal)!
    const expWithUrl = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey,
      exposureKey: 'exp-replay-url', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null, sourceCanonicalUrls: [SOURCE_B],
    })
    expect(expWithUrl).toMatchObject({ ok: true, idempotentReplay: false, exposureStatus: 'delivered' })
    if (!expWithUrl.ok) throw new Error('expected expWithUrl ok')
    const replayedWithoutUrl = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey,
      exposureKey: 'exp-replay-url', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })
    expect(replayedWithoutUrl).toMatchObject({ ok: true, idempotentReplay: true, exposureStatus: 'delivered' })

    // 4. Existing exposure with rightsDependent: true && sourceCanonicalUrls: [] fails closed on replay
    await t.run(async (ctx) => {
      await ctx.db.patch(expWithUrl.exposureId, { rightsDependent: true, sourceCanonicalUrls: [], sourceAuthorityPins: [] })
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: root.assignmentKey,
      exposureKey: 'exp-replay-url', exposureStatus: 'delivered', deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed', awardsMastery: false })

    // Corrupted stored assignmentJson fails validation on replay
    await t.run(async (ctx) => {
      await ctx.db.patch(root.assignmentId, { assignmentJson: JSON.stringify({ broken: true }) })
    })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-original',
    })).rejects.toThrow(/invalid/i)
  })

  test('P1 #1 regression: preserves case-distinct canonical URL pins so withdrawing /books/intro suppresses mixed-source decisions in live read & off-mode export while /books/Intro-only stays available', async () => {
    phaseFFlags.nextMovePlanner = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    const upperUrl = 'https://openstax.org/books/Intro'
    const lowerUrl = 'https://openstax.org/books/intro'

    const mixed = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'case-mixed-1',
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-case-mixed',
        sourceDependencies: [{ canonicalUrl: upperUrl }, { canonicalUrl: lowerUrl }],
      })),
    })
    const upperOnly = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'case-upper-1',
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-case-upper',
        sourceDependencies: [{ canonicalUrl: upperUrl }],
      })),
    })
    if (!mixed.ok || !upperOnly.ok) throw new Error('expected both case-distinct decisions frozen')

    // Verify TWO distinct source pins are stored on the mixed decision (no .toLowerCase() collapse!)
    const storedMixed = await t.run(async ctx => (await ctx.db.get(mixed.decisionId))!)
    expect(storedMixed.sourceCanonicalUrls).toEqual([upperUrl, lowerUrl])
    expect(storedMixed.sourceAuthorityPins).toEqual([
      { canonicalUrl: upperUrl, pathRightsRevision: 0, representationRightsRevision: 0 },
      { canonicalUrl: lowerUrl, pathRightsRevision: 0, representationRightsRevision: 0 },
    ])

    // Withdraw ONLY /books/intro (lowercase path)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [lowerUrl], reason: 'noarchive', now: BASE_TIME + 1_000 })
    })

    // Live query & mutation suppress mixed decision, while /books/Intro-only stays available!
    const liveState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(liveState?.withdrawnSourceDetected).toBe(true)
    expect(liveState?.decisions.find(d => d.decisionKey === mixed.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, decision: null,
    })
    expect(liveState?.decisions.find(d => d.decisionKey === upperOnly.decisionKey)).toMatchObject({
      availability: 'available', plannedMove: 'worked_example',
    })
    const upperPins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
    }, { keySuffix: 'case-upper' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: mixed.decisionKey, targetWorkState: 'admitted', originalActivityPinId: upperPins.activityPinId,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: upperOnly.decisionKey, targetWorkState: 'admitted', originalActivityPinId: upperPins.activityPinId,
    })).toMatchObject({ ok: true, workState: 'admitted' })

    // Off-mode owner export also suppresses mixed decision while keeping /books/Intro-only available!
    phaseFFlags.nextMovePlanner = false
    const authId = await authorizeExport(asA)
    const expPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect(expPage.page.find((r: any) => r.decisionKey === mixed.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, reasonCode: null,
    })
    expect(expPage.page.find((r: any) => r.decisionKey === upperOnly.decisionKey)).toMatchObject({
      availability: 'available', plannedMove: 'worked_example',
    })
  })

  test('P1 #2 regression: exercises real approved M1_CLOSED_BETA teaching-epoch registry ref across freeze, auto-binding, replay, and point-of-use drift/revocation', async () => {
    phaseFFlags.nextMovePlanner = true
    const t = convexTest(schema, modules)
    const seededA = await seedPhaseFOwner(t, USER_A)
    const seededB = await seedPhaseFOwner(t, USER_B)
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)
    const approvedRef = {
      version: 'learn-v2.teaching-execution.v1' as const,
      kind: 'treatment' as const,
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
      digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    }

    // Non-cohort owner (USER_B) cannot spoof a teachingEpochBinding
    await expect(asB.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededB.learningVoidId, objectiveId: seededB.objectiveId, idempotencyKey: 'spoof-epoch',
      snapshotJson: JSON.stringify(buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, sourceDependencies: [] })),
      teachingEpochBinding: approvedRef,
    })).rejects.toThrow(/does not match authoritative teaching execution reference/i)

    // Bind USER_A to the REAL approved M1 Closed-Beta cohort via registered internal mutation
    const bound = await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
      tokenIdentifier: USER_A.tokenIdentifier, arm: 'treatment',
      epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    })
    expect(bound.kind).toBe('bound')

    // 1. Freeze with REAL sha256:<64-hex> registry ref succeeds
    const cohortSnap = buildSnapshot({ teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, sourceDependencies: [] })
    const frozen = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-real-1',
      snapshotJson: JSON.stringify(cohortSnap), teachingEpochBinding: approvedRef,
    })
    expect(frozen).toMatchObject({ ok: true, idempotentReplay: false })
    if (!frozen.ok) throw new Error('expected frozen ok')
    expect((await t.run(async ctx => await ctx.db.get(frozen.decisionId)))?.teachingEpochBinding).toEqual(approvedRef)

    // 2. Omitting teachingEpochBinding CANNOT escape cohort binding: server auto-binds approvedRef and rejects wrong snapshot.teachingEpochId
    const autoBound = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-auto-bind',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-autobind', teachingEpochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, sourceDependencies: [] })),
    })
    expect(autoBound).toMatchObject({ ok: true })
    if (!autoBound.ok) throw new Error('expected autoBound ok')
    expect((await t.run(async ctx => await ctx.db.get(autoBound.decisionId)))?.teachingEpochBinding).toEqual(approvedRef)
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-escape-attempt',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-escape', teachingEpochId: 'unapproved-epoch-1', sourceDependencies: [] })),
    })).rejects.toThrow(/must match authoritative teaching epoch/i)

    // 3. Replay with exact match passes; digest mismatch & epochId mismatch reject!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-real-1',
      snapshotJson: JSON.stringify(cohortSnap), teachingEpochBinding: approvedRef,
    })).toMatchObject({ ok: true, idempotentReplay: true, decisionKey: frozen.decisionKey })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-real-1',
      snapshotJson: JSON.stringify(cohortSnap),
      teachingEpochBinding: { ...approvedRef, digest: `sha256:${'0'.repeat(64)}` },
    })).rejects.toThrow(/approved frozen teaching epoch/i)
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-real-1',
      snapshotJson: JSON.stringify(cohortSnap),
      teachingEpochBinding: { ...approvedRef, epochId: 'learn-v2.m1-closed-beta.epoch.99' },
    })).rejects.toThrow(/approved frozen teaching epoch/i)

    // 4. Point-of-use with matching approved epoch succeeds
    const epochPins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seededA.learningVoidId,
      blueprintRevisionId: seededA.blueprintRevisionId,
      objectiveId: seededA.objectiveId,
    }, { keySuffix: 'epoch-ok' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, decisionKey: frozen.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: epochPins.activityPinId,
    })).toMatchObject({ ok: true, workState: 'admitted' })

    // 5. Digest drift on stored binding OR revoked/unapproved owner membership fails closed at point-of-use & live read!
    await t.run(async (ctx) => {
      await ctx.db.patch(autoBound.decisionId, {
        teachingEpochBinding: { ...approvedRef, digest: `sha256:${'f'.repeat(64)}` },
      })
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, decisionKey: autoBound.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-digest-drift',
    })).toMatchObject({ ok: false, reason: 'live_authority_revoked' })

    // Revoke owner membership to baseline -> even admitted decision & query fail closed!
    await t.run(async (ctx) => {
      await ctx.db.patch(seededA.userDocId, {
        learnTeachingMembership: {
          version: 'learn-v2.teaching-membership.v1' as const, arm: 'baseline',
          epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID, digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST, boundAt: BASE_TIME + 500,
        },
      })
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, decisionKey: frozen.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: 'sub-revoked',
    })).toMatchObject({ ok: false, reason: 'live_authority_revoked' })
    const revokedState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })
    expect(revokedState?.decisions.find(d => d.decisionKey === frozen.decisionKey)).toMatchObject({
      availability: 'evidence_unavailable', reasonCode: 'live_authority_revoked', plannedMove: null, decision: null,
    })

    // Corrupt membership fails closed on freeze
    await t.run(async (ctx) => {
      await ctx.db.patch(seededA.userDocId, {
        learnTeachingMembership: { version: 'learn-v2.teaching-membership.v1' as const, arm: 'treatment', epochId: 'bad-unapproved', digest: `sha256:${'a'.repeat(64)}`, boundAt: BASE_TIME },
      })
    })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'epoch-corrupt-fail',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-corrupt', sourceDependencies: [] })),
    })).rejects.toThrow(/Teaching epoch authority is invalid or unapproved/i)
  })

  test('P1 #3 regression: atomically marks replaced predecessor supersededByDecisionKey, blocks re-admission & double replacement, and derives live staleness from DB learnMasteryLadderRecords', async () => {
    phaseFFlags.nextMovePlanner = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Seed matching live learnMasteryLadderRecords row at rung: 'practising'
    const ladderId = await t.run(async ctx => await ctx.db.insert('learnMasteryLadderRecords', {
      userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.objectiveId}`,
      learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
      assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'practising', liveReadiness: true,
      evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
      independentBasis: [], retainedBasis: [], createdAt: BASE_TIME, updatedAt: BASE_TIME,
    }))

    // 1. Freeze original decision D1
    const orig = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'p3-orig-1',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-p3-1', sourceDependencies: [] })),
    })
    if (!orig.ok) throw new Error('expected orig ok')

    // 2. Live DB mastery ladder drifts (rung -> needs_review, updatedAt advances) -> live query & mutation with omitted liveEvidenceAvailability BOTH detect evidence_stale!
    await t.run(async (ctx) => {
      await ctx.db.patch(ladderId, { rung: 'needs_review', updatedAt: BASE_TIME + 2_000 })
    })
    const liveStaleQuery = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(liveStaleQuery?.decisions.find(d => d.decisionKey === orig.decisionKey)).toMatchObject({
      availability: 'stale', reasonCode: 'evidence_stale', plannedMove: null, decision: null,
    })
    const serverStale = await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: orig.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-stale-omit',
    })
    expect(serverStale).toMatchObject({
      ok: false, enabled: true, reason: 'evidence_stale', requiresLinkedReplacementDecision: true, workState: 'unstarted',
    })
    // Passing caller liveEvidenceAvailability: 'available' CANNOT override server-detected staleness!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: orig.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-stale-override', liveEvidenceAvailability: 'available',
    })).toMatchObject({ ok: false, reason: 'evidence_stale', requiresLinkedReplacementDecision: true })

    // 3. Freeze linked replacement D2 matching live ladder state -> atomically marks D1 supersededByDecisionKey!
    const repl = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'p3-repl-1',
      replacesDecisionKey: orig.decisionKey,
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-p3-1', masteryRung: 'needs_review', capturedAtMs: BASE_TIME + 2_000,
        evidenceDigest: 'd'.repeat(32), sourceDependencies: [],
      })),
    })
    expect(repl).toMatchObject({ ok: true, decision: { move: 'remediation_targeted' } })
    if (!repl.ok) throw new Error('expected repl ok')
    const patchedOrig = await t.run(async ctx => (await ctx.db.get(orig.decisionId))!)
    expect(patchedOrig.supersededByDecisionKey).toBe(repl.decisionKey)
    expect(patchedOrig.revision).toBeGreaterThan(1)

    // 4. Admit replacement D2 -> SUCCEEDS!
    const replPins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
    }, { keySuffix: 'repl-admit' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: repl.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: replPins.activityPinId,
    })).toMatchObject({ ok: true, workState: 'admitted', originalActivityPinId: replPins.activityPinId })

    // 5. Attempt to admit original predecessor D1 -> REJECTED fail-closed!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: orig.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-orig-admit-blocked',
    })).toMatchObject({ ok: false, reason: 'decision_superseded', supersededByDecisionKey: repl.decisionKey, workState: 'unstarted' })

    // 6. Attempt to create a second replacement off original predecessor D1 -> REJECTED fail-closed!
    await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'p3-repl-2',
      replacesDecisionKey: orig.decisionKey,
      snapshotJson: JSON.stringify(buildSnapshot({
        opportunityId: 'opp-p3-2', masteryRung: 'needs_review', capturedAtMs: BASE_TIME + 3_000,
        evidenceDigest: 'e'.repeat(32), sourceDependencies: [],
      })),
    })).rejects.toThrow(/already been superseded/i)

    // 7. Live state marks D1 non-actionable with supersededByDecisionKey and D2 available/admitted
    const state = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(state?.decisions.find(d => d.decisionKey === orig.decisionKey)).toMatchObject({
      availability: 'superseded', supersededByDecisionKey: repl.decisionKey, plannedMove: null, decision: null, pointOfUse: null,
    })
    expect(state?.decisions.find(d => d.decisionKey === repl.decisionKey)).toMatchObject({
      availability: 'available', workState: 'admitted', replacesDecisionKey: orig.decisionKey,
    })
  })

  test('P2 #4 regression: enforces single root assignment per (blueprintRevisionId, milestoneId, analysisVersion) and rejects divergent milestoneRevisionId or measurementObjectiveId with zero second row', async () => {
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Add a second valid objective belonging to the SAME milestoneId
    const secondObjSameMilestone = await t.run(async ctx => await ctx.db.insert('learnObjectives', {
      userId: USER_A.tokenIdentifier, blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: seeded.milestoneId, stableKey: 'obj-1b', order: 1, title: 'Alternate objective in same milestone',
    }))

    // 1. Create root assignment (canonical milestoneRevisionId derived server-side)
    const canonicalId = deriveCanonicalMilestoneRevisionId(seeded.blueprintRevisionId, seeded.milestoneId)
    const root = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-p2-4',
    })
    expect(root).toMatchObject({ ok: true, idempotentReplay: false, milestoneRevisionId: canonicalId })
    if (!root.ok) throw new Error('expected root ok')

    // 2. Identical retry replays cleanly (both omitting and matching canonical milestoneRevisionId)
    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: canonicalId, measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-p2-4',
    })).toMatchObject({ ok: true, idempotentReplay: true, assignmentKey: root.assignmentKey, arm: root.arm })

    // 3. Retry with DIFFERENT milestoneRevisionId for same (blueprintRevisionId, milestoneId, analysisVersion) -> FAILS CLOSED!
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      milestoneRevisionId: 'msrev-second-root-attempt', measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-p2-4',
    })).rejects.toThrow(/must match the canonical server-derived/i)

    // 4. Retry with DIFFERENT measurementObjectiveId (even in same milestone!) -> FAILS CLOSED!
    await expect(asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: secondObjSameMilestone, preregistrationId: 'prereg-p2-4',
    })).rejects.toThrow(/immutable/i)

    // 5. Verify EXACTLY 1 assignment row exists (zero second row inserted!)
    const rows = await t.run(async ctx => await ctx.db.query('learnM4PhaseFMilestoneAssignments').withIndex('by_userId_and_bpRevId_and_milestoneId_and_analysisVersion', q => q.eq('userId', USER_A.tokenIdentifier).eq('blueprintRevisionId', seeded.blueprintRevisionId).eq('milestoneId', seeded.milestoneId).eq('analysisVersion', LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION)).take(5))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.milestoneRevisionId).toBe(canonicalId)
  })

  test('P1 #3 Fix Cycle 2 regression: withdrawing a ladder-only source snapshot suppresses replay, live state, linked exposures, and off-mode export even when direct sourceDependencies are empty', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)
    const ladderUrl = 'https://openstax.org/books/ladder-only-proof'

    // 1. Seed a real source identity + snapshot linked ONLY via learnResponseEvidenceLinks -> learnMasteryLadderRecords
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _respId, _creationTime: _respCreated, ...respRest } = responseTemplate
      if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') throw new Error('expected session response fixture')
      const submissionId = await ctx.db.insert('learnResponses', {
        ...respRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
      })
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-ladder-only', canonicalUrl: ladderUrl, publicLocator: ladderUrl, title: 'Ladder-Only Proof Source',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: identityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        contentHash: 'sha256:ladder-only-digest', publicLocator: ladderUrl, privateLocator: ladderUrl, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, submissionId,
        aggregate: { learningVoidId: seeded.learningVoidId }, evidenceStatus: 'available',
        dependency: { kind: 'snapshot', sourceSnapshotId: snapId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: 'sha256:ladder-only-manifest' },
        createdAt: BASE_TIME - 5_000,
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.objectiveId}`,
        learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'practising', liveReadiness: true,
        evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
        practisingEvidenceSubmissionId: submissionId, independentBasis: [], retainedBasis: [],
        createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
    })

    // 2. Freeze decision with ZERO direct sourceDependencies, assign milestone, and record linked delivered exposure (all with empty source URLs)
    const snapJson = JSON.stringify(buildSnapshot({ opportunityId: 'opp-ladder-only', sourceDependencies: [] }))
    const frozen = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'ladder-only-idem-1', snapshotJson: snapJson,
    })
    if (!frozen.ok) throw new Error('expected ladder-only decision frozen')
    const assign = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-ladder-only',
    })
    if (!assign.ok) throw new Error('expected assignment ok')
    const exp = await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assign.assignmentKey, decisionKey: frozen.decisionKey,
      exposureKey: 'exp-ladder-only-1', exposureStatus: 'delivered', deliveredMove: frozen.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })
    expect(exp).toMatchObject({ ok: true, exposureStatus: 'delivered', sourceWithdrawnSuppressed: false })

    // 3. Withdraw ONLY the ladder-backed snapshot via canonical rights withdrawal
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [ladderUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
    })

    // 4. Freeze replay MUST suppress (NEVER return stored decision!)
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'ladder-only-idem-1', snapshotJson: snapJson,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 5. Point-of-use advance MUST suppress (and redact replay to null)
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: frozen.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: 'act-ladder-blocked',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed', replay: null })

    // 6. Linked delivered exposure replay MUST fail closed, and new linked exposure MUST persist as withdrawn_suppressed
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assign.assignmentKey, decisionKey: frozen.decisionKey,
      exposureKey: 'exp-ladder-only-1', exposureStatus: 'delivered', deliveredMove: frozen.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assign.assignmentKey, decisionKey: frozen.decisionKey,
      exposureKey: 'exp-ladder-only-2', exposureStatus: 'delivered', deliveredMove: frozen.decision.move,
      recordedAtMs: BASE_TIME + 3_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'withdrawn_suppressed', sourceWithdrawnSuppressed: true })

    // 7. Live state MUST suppress both the decision AND linked delivered exposures
    const state = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(state?.withdrawnSourceDetected).toBe(true)
    expect(state?.decisions.find(d => d.decisionKey === frozen.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, reasonCode: 'source_withdrawn_suppressed', decision: null, replay: null,
    })
    expect(state?.deliveredExposures.find(e => e.exposureKey === 'exp-ladder-only-1')).toMatchObject({
      availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed', deliveredMove: null, exposure: null,
    })

    // 8. Off-mode export MUST suppress BOTH the decision (plannedMove: null, reasonCode: null) AND the linked delivered exposure!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    const expDecisions = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect((expDecisions.page as Array<Record<string, unknown>>).find(r => r.decisionKey === frozen.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, reasonCode: null,
    })
    const expExposures = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFDeliveredExposures', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect((expExposures.page as Array<Record<string, unknown>>).find(r => r.exposureKey === 'exp-ladder-only-1')).toMatchObject({
      availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed',
    })
  })

  test('M4 Exit Finding #2 regression: unified bounded withdrawal suppresses Phase F decisions, replay, exposures, and off-mode export via legacy sourceSnapshotIdsJson, ladder source_excerpt, and .take(N+1) overflow', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const legacyUrl = 'https://openstax.org/books/phase-f-legacy-attempt-only'
    const excerptUrl = 'https://openstax.org/books/phase-f-ladder-excerpt-only'

    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _rId, _creationTime: _rCt, ...respRest } = responseTemplate
      if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') throw new Error('expected session response')
      const subId = await ctx.db.insert('learnResponses', {
        ...respRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
      })

      const legacyIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-pf-legacy', canonicalUrl: legacyUrl, publicLocator: legacyUrl,
      })
      const legacySnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: legacyIdentityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        contentHash: 'sha256:pf-legacy-digest', publicLocator: legacyUrl, privateLocator: legacyUrl, createdAt: BASE_TIME,
      })
      const legacyAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
        kind: 'independent_application', attemptedAt: BASE_TIME - 5_000, idempotencyKey: 'att-pf-legacy-only',
        serverScorePercent: 90, response: 'Legacy basis attempt.', usedHint: false, usedReveal: false,
        allEssentialCriteriaMet: true, masteryStateBefore: 'guided', masteryStateAfter: 'independent',
        sourceSnapshotIdsJson: JSON.stringify([legacySnapId]),
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.objectiveId}`,
        learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'independent', liveReadiness: true,
        evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
        independentBasis: [{
          attemptId: legacyAttemptId, submissionId: subId, caseId: m.rows.learnAssessmentCases,
          acceptedAtUtcMs: BASE_TIME - 5_000, scoreCommittedAtUtcMs: BASE_TIME - 4_000, sequence: 1,
        }],
        retainedBasis: [], createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })

      const excerptIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-pf-excerpt', canonicalUrl: excerptUrl, publicLocator: excerptUrl,
      })
      const excerptSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: excerptIdentityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        contentHash: 'sha256:pf-excerpt-digest', publicLocator: excerptUrl, privateLocator: excerptUrl, createdAt: BASE_TIME,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: excerptSnapId, locator: 'ch-3:p-12', rightsStatus: 'permitted',
      })
      const otherLadderId = await ctx.db.insert('learnMasteryLadderRecords', {
        userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.otherObjectiveId}`,
        learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.otherObjectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'independent', liveReadiness: true,
        evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
        independentBasis: [], retainedBasis: [], createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier, ladderRecordId: otherLadderId, learningVoidId: seeded.learningVoidId,
        dependencyKind: 'source_excerpt', sourceExcerptId: excerptId, pinnedRevision: 1, createdAt: BASE_TIME - 4_000,
      })
    })

    // Freeze decisions with ZERO direct sourceDependencies on both objectives + record milestone assignments & exposures
    const snapLegacyJson = JSON.stringify(buildSnapshot({ opportunityId: 'opp-pf-legacy', masteryRung: 'independent', sourceDependencies: [] }))
    const decLegacy = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'pf-legacy-idem', snapshotJson: snapLegacyJson,
    })
    const decExcerpt = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.otherObjectiveId, idempotencyKey: 'pf-excerpt-idem',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-pf-excerpt', masteryRung: 'independent', sourceDependencies: [] })),
    })
    if (!decLegacy.ok || !decExcerpt.ok) throw new Error('expected both decisions frozen')

    const assign1 = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId, measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-f2-1',
    })
    const assign2 = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId, measurementObjectiveId: seeded.otherObjectiveId, preregistrationId: 'prereg-f2-2',
    })
    if (!assign1.ok || !assign2.ok) throw new Error('expected both assignments ok')

    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assign1.assignmentKey, decisionKey: decLegacy.decisionKey,
      exposureKey: 'exp-pf-legacy', exposureStatus: 'delivered', deliveredMove: decLegacy.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assign2.assignmentKey, decisionKey: decExcerpt.decisionKey,
      exposureKey: 'exp-pf-excerpt', exposureStatus: 'delivered', deliveredMove: decExcerpt.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })

    // Withdraw ONLY the legacy attempt URL and ladder excerpt URL
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [legacyUrl, excerptUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
    })

    // Live state, freeze replay, and exposures suppress BOTH!
    const state = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(state?.withdrawnSourceDetected).toBe(true)
    expect(state?.decisions.find(d => d.decisionKey === decLegacy.decisionKey)).toMatchObject({ availability: 'source_withdrawn_suppressed', plannedMove: null })
    expect(state?.decisions.find(d => d.decisionKey === decExcerpt.decisionKey)).toMatchObject({ availability: 'source_withdrawn_suppressed', plannedMove: null })
    expect(state?.milestoneAssignments.find(a => a.assignmentKey === assign1.assignmentKey)).toMatchObject({ availability: 'source_withdrawn_suppressed', assignment: null })
    expect(state?.milestoneAssignments.find(a => a.assignmentKey === assign2.assignmentKey)).toMatchObject({ availability: 'source_withdrawn_suppressed', assignment: null })
    expect(state?.deliveredExposures.find(e => e.exposureKey === 'exp-pf-legacy')).toMatchObject({ availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed' })
    expect(state?.deliveredExposures.find(e => e.exposureKey === 'exp-pf-excerpt')).toMatchObject({ availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 'pf-legacy-idem', snapshotJson: snapLegacyJson,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // Off-mode rollback export suppresses ALL decisions, assignments, and exposures!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    for (const collection of ['learnM4PhaseFNextMoveDecisions', 'learnM4PhaseFMilestoneAssignments', 'learnM4PhaseFDeliveredExposures'] as const) {
      const page = await asA.query(api.dataExport.getUserDataPage, {
        collection, authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
      })
      expect(page.page).toHaveLength(2)
      for (const row of page.page as Array<Record<string, unknown>>) {
        expect(row.availability).toBe('source_withdrawn_suppressed')
      }
    }
  })

  test('M4 Exit Finding #5 regression: recordDeliveredExposure and evaluateOrAdvanceNextMoveDecision enforce milestone-to-objective binding and authoritative activity/submission pins', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seededA = await seedPhaseFOwner(t, USER_A)
    const seededB = await seedPhaseFOwner(t, USER_B)
    const asA = t.withIdentity(USER_A)

    // Assign milestone 1 (milestoneId -> objectiveId)
    const assignM1 = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seededA.learningVoidId, milestoneId: seededA.milestoneId,
      measurementObjectiveId: seededA.objectiveId, preregistrationId: 'prereg-f5-m1',
    })
    if (!assignM1.ok) throw new Error('expected assignM1 ok')

    // Freeze decision on milestone 1 (objectiveId) AND decision on milestone 2 (otherObjectiveId) on the SAME blueprint revision
    const decM1 = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.objectiveId, idempotencyKey: 'f5-m1-dec',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-f5-m1', sourceDependencies: [] })),
    })
    const decM2 = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, objectiveId: seededA.otherObjectiveId, idempotencyKey: 'f5-m2-dec',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-f5-m2', sourceDependencies: [] })),
    })
    if (!decM1.ok || !decM2.ok) throw new Error('expected decisions frozen')

    // (a) Cross-milestone decision (otherObjectiveId on otherMilestoneId) linked to milestone 1 assignment MUST be rejected fail-closed!
    await expect(asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seededA.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decM2.decisionKey,
      exposureKey: 'exp-f5-cross-ms', exposureStatus: 'delivered', deliveredMove: decM2.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).rejects.toThrow(/does not belong to the assigned milestone/i)

    // Seed pins across: (i) valid same-objective pins, (ii) cross-objective pins, (iii) foreign-user pins, (iv) invalidated session pins
    const validPins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seededA.learningVoidId, blueprintRevisionId: seededA.blueprintRevisionId, objectiveId: seededA.objectiveId,
    }, { keySuffix: 'f5-valid' })
    const crossObjectivePins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seededA.learningVoidId, blueprintRevisionId: seededA.blueprintRevisionId, objectiveId: seededA.otherObjectiveId,
    }, { keySuffix: 'f5-cross-obj' })
    const foreignPins = await seedAuthoritativePhaseFPins(t, USER_B.tokenIdentifier, {
      learningVoidId: seededB.learningVoidId, blueprintRevisionId: seededB.blueprintRevisionId, objectiveId: seededB.objectiveId,
    }, { keySuffix: 'f5-foreign' })
    const cancelledPins = await seedAuthoritativePhaseFPins(t, USER_A.tokenIdentifier, {
      learningVoidId: seededA.learningVoidId, blueprintRevisionId: seededA.blueprintRevisionId, objectiveId: seededA.objectiveId,
    }, { keySuffix: 'f5-cancelled' })
    await t.run(async (ctx) => {
      await ctx.db.patch(cancelledPins.studySessionId, { status: 'cancelled' })
    })

    // (b) Format-valid non-existent, cross-objective, foreign-user, and invalidated activity pins MUST fail closed!
    for (const badActivityPin of ['act-nonexistent-format-ok', crossObjectivePins.activityPinId, foreignPins.activityPinId, cancelledPins.activityPinId]) {
      await expect(asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
        learningVoidId: seededA.learningVoidId, decisionKey: decM1.decisionKey,
        targetWorkState: 'admitted', originalActivityPinId: badActivityPin,
      })).rejects.toThrow(/originalActivityPinId/i)
    }

    // Valid same-objective authoritative activity pin admits cleanly!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, decisionKey: decM1.decisionKey,
      targetWorkState: 'admitted', originalActivityPinId: validPins.activityPinId,
    })).toMatchObject({ ok: true, workState: 'admitted', originalActivityPinId: validPins.activityPinId })

    // Format-valid non-existent, cross-objective, foreign-user, and mismatched-session submission pins MUST fail closed!
    for (const badSubmissionPin of ['sub-nonexistent-format-ok', crossObjectivePins.submissionPinId, foreignPins.submissionPinId, cancelledPins.submissionPinId]) {
      await expect(asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
        learningVoidId: seededA.learningVoidId, decisionKey: decM1.decisionKey,
        targetWorkState: 'submitted', originalSubmissionPinId: badSubmissionPin,
      })).rejects.toThrow(/originalSubmissionPinId/i)
    }

    // Valid linked authoritative submission pin submits cleanly!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seededA.learningVoidId, decisionKey: decM1.decisionKey,
      targetWorkState: 'submitted', originalSubmissionPinId: validPins.submissionPinId,
    })).toMatchObject({ ok: true, workState: 'submitted', originalSubmissionPinId: validPins.submissionPinId })

    // Genuinely bound same-milestone submitted decision succeeds on recordDeliveredExposure!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seededA.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decM1.decisionKey,
      exposureKey: 'exp-f5-valid', exposureStatus: 'delivered', deliveredMove: decM1.decision.move,
      recordedAtMs: BASE_TIME + 2_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered', sourceWithdrawnSuppressed: false })

    // (c) Withdrawn-source linked submission pin fails closed across live state, exposure, AND off-mode rollback export!
    const withdrawnPinUrl = 'https://openstax.org/books/f5-withdrawn-pin-source'
    const withdrawnSnapId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seededA.learningVoidId, origin: 'open_database',
        externalKey: 'ext-f5-pin-withdrawn', canonicalUrl: withdrawnPinUrl, publicLocator: withdrawnPinUrl,
      })
      const snap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seededA.learningVoidId, sourceIdentityId: id,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        publicLocator: withdrawnPinUrl, privateLocator: withdrawnPinUrl, createdAt: BASE_TIME,
      })
      await ctx.db.patch(validPins.attemptId, { sourceSnapshotIdsJson: JSON.stringify([snap]) })
      await withdrawObservedPublicAccess(ctx, { urls: [withdrawnPinUrl], reason: 'noarchive', now: BASE_TIME + 3_000 })
      return snap
    })
    expect(withdrawnSnapId).toBeTruthy()

    const afterPinWithdrawnState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seededA.learningVoidId })
    expect(afterPinWithdrawnState?.decisions.find(d => d.decisionKey === decM1.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null,
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seededA.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decM1.decisionKey,
      exposureKey: 'exp-f5-after-pin-withdrawn', exposureStatus: 'delivered', deliveredMove: decM1.decision.move,
      recordedAtMs: BASE_TIME + 4_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'withdrawn_suppressed', sourceWithdrawnSuppressed: true })

    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    const expDec = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    expect((expDec.page as Array<Record<string, unknown>>).find(r => r.decisionKey === decM1.decisionKey)?.availability).toBe('source_withdrawn_suppressed')

    // (d) Tampered / invalidated pin on an already-persisted decision MUST fail closed on recordDeliveredExposure!
    phaseFFlags.milestoneSequencingExperiment = true
    await t.run(async (ctx) => {
      await ctx.db.patch(validPins.studySessionId, { status: 'cancelled' })
    })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seededA.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decM1.decisionKey,
      exposureKey: 'exp-f5-invalidated-pin', exposureStatus: 'delivered', deliveredMove: decM1.decision.move,
      recordedAtMs: BASE_TIME + 5_000, outcomeWindowClosedAtMs: null,
    })).rejects.toThrow(/originalActivityPinId/i)
  })

  test('Stage 0 Tier 1 #2 regression: invalidated+withdrawn learnAssessmentOpportunities and learnResponses pins fail closed across state, freeze replay, exposure, and off-mode rollback export while non-withdrawn invalidated incoming pins still throw LearnAccessError', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const oppSourceUrl = 'https://openstax.org/books/s0-tier1-2-opp-source'
    const respSourceUrl = 'https://openstax.org/books/s0-tier1-2-resp-source'
    const cleanSourceUrl = 'https://openstax.org/books/s0-tier1-2-clean-source'

    // Grant canonical public-source authority at rev 0 for the three pin URLs
    const contentHashByUrl = new Map<string, string>([
      [oppSourceUrl, 'phase-f-pin-hash-1'],
      [respSourceUrl, 'phase-f-pin-hash-2'],
      [cleanSourceUrl, 'phase-f-pin-hash-3'],
    ])
    phaseGFlags.enabled = true
    try {
      for (const [idx, canonicalUrl] of [oppSourceUrl, respSourceUrl, cleanSourceUrl].entries()) {
        await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
          canonicalUrl,
          publicLocator: canonicalUrl,
          title: `Phase F Pin Source ${idx + 1}`,
          attribution: 'OpenStax',
          license: 'CC-BY-4.0',
          licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          rightsProvenance: 'html_license',
          contentHash: contentHashByUrl.get(canonicalUrl)!,
          contentType: 'text/html',
          verifiedExcerpt: 'Grounded source excerpt for Phase F pin verification.',
          expectedRightsRevision: 0,
        })
      }
    }
    finally {
      phaseGFlags.enabled = false
    }

    // Seed two real measurement opportunity + learnResponses pin pairs on seeded.objectiveId:
    // Pair 1 (withdrawnPair): will be BOTH withdrawn AND stamped evidenceStatus:'evidence_unavailable' / invalidatedAt
    // Pair 2 (nonWithdrawnPair): will be invalidated WITHOUT any underlying withdrawal
    const seededPins = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const itemTpl = (await ctx.db.get(m.rows.learnMeasurementItems))!
      const supportTpl = (await ctx.db.get(m.rows.learnMeasurementSupports))!
      const oppTpl = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
      const respTpl = (await ctx.db.get(m.rows.learnResponses))!
      const linkTpl = (await ctx.db.get(m.rows.learnResponseEvidenceLinks))!
      if (oppTpl.assessmentPins.kind !== 'measurement' || respTpl.scopeKind !== 'v2' || !('assessmentPins' in respTpl) || respTpl.assessmentPins.kind !== 'measurement') {
        throw new Error('expected measurement opportunity and response fixtures')
      }
      const baseItemPins = oppTpl.assessmentPins.itemPins

      const makePair = async (suffix: string, itemUrl: string, linkUrl: string) => {
        const itemSrcId = await ctx.db.insert('learnSourceIdentities', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
          externalKey: `ext-item-${suffix}`, canonicalUrl: itemUrl, publicLocator: itemUrl,
        })
        const itemSnapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: itemSrcId,
          revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
          contentHash: contentHashByUrl.get(itemUrl)!,
          publicLocator: itemUrl, privateLocator: itemUrl, createdAt: BASE_TIME,
        })
        const itemExcerptId = await ctx.db.insert('learnSourceExcerpts', {
          userId: USER_A.tokenIdentifier, sourceSnapshotId: itemSnapId, locator: `loc-item-${suffix}`, rightsStatus: 'permitted',
        })
        const { _id: _iId, _creationTime: _iCt, ...itemRest } = itemTpl
        const itemId = await ctx.db.insert('learnMeasurementItems', {
          ...itemRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          itemKey: `s0-item-${suffix}`,
        })
        const { _id: _supId, _creationTime: _supCt, ...supRest } = supportTpl
        await ctx.db.insert('learnMeasurementSupports', {
          ...supRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          itemId,
          sourceSnapshotId: itemSnapId,
          sourceExcerptId: itemExcerptId,
        })
        const scopedItemPins = { ...baseItemPins, itemId }
        const { _id: _oId, _creationTime: _oCt, submissionId: _origSub, ...oppRest } = oppTpl
        const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
          ...oppRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          delayedCheckId: `s0-opp-${suffix}`,
          assessmentPins: { kind: 'measurement', itemPins: scopedItemPins },
        })
        const { _id: _rId, _creationTime: _rCt, ...respRest } = respTpl
        const respId = await ctx.db.insert('learnResponses', {
          ...respRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          assessmentOpportunityId: oppId,
          assessmentPins: { kind: 'measurement', itemPins: scopedItemPins },
        })
        await ctx.db.patch(oppId, { submissionId: respId })

        const linkSrcId = await ctx.db.insert('learnSourceIdentities', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
          externalKey: `ext-link-${suffix}`, canonicalUrl: linkUrl, publicLocator: linkUrl,
        })
        const linkSnapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: linkSrcId,
          revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
          contentHash: contentHashByUrl.get(linkUrl)!,
          publicLocator: linkUrl, privateLocator: linkUrl, createdAt: BASE_TIME,
        })
        const { _id: _lId, _creationTime: _lCt, ...linkRest } = linkTpl
        const linkId = await ctx.db.insert('learnResponseEvidenceLinks', {
          ...linkRest,
          learningVoidId: seeded.learningVoidId,
          submissionId: respId,
          aggregate: { learningVoidId: seeded.learningVoidId },
          dependency: {
            kind: 'snapshot',
            sourceSnapshotId: linkSnapId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            supportManifestDigest: `manifest-${suffix}`,
          },
        })
        return { itemId, oppId, respId, linkId }
      }

      const withdrawnPair = await makePair('withdrawn', oppSourceUrl, respSourceUrl)
      const nonWithdrawnPair = await makePair('nonwithdrawn', cleanSourceUrl, cleanSourceUrl)
      const incomingInvalidPair = await makePair('incoming-invalid', cleanSourceUrl, cleanSourceUrl)
      return { withdrawnPair, nonWithdrawnPair, incomingInvalidPair }
    })

    // Assign milestone 1 and freeze 3 decisions (ZERO direct sourceDependencies so suppression comes strictly from pinned opp/resp!)
    const assignM1 = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-s0-t1-2',
    })
    if (!assignM1.ok) throw new Error('expected assignM1 ok')

    const snapWithdrawnJson = JSON.stringify(buildSnapshot({ opportunityId: 'opp-s0-t1-2-w', sourceDependencies: [] }))
    const decW = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's0-t1-2-dec-w', snapshotJson: snapWithdrawnJson,
    })
    const snapNonWJson = JSON.stringify(buildSnapshot({ opportunityId: 'opp-s0-t1-2-nw', sourceDependencies: [] }))
    const decNW = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's0-t1-2-dec-nw', snapshotJson: snapNonWJson,
    })
    const decIncoming = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's0-t1-2-dec-inc',
      snapshotJson: JSON.stringify(buildSnapshot({ opportunityId: 'opp-s0-t1-2-inc', sourceDependencies: [] })),
    })
    if (!decW.ok || !decNW.ok || !decIncoming.ok) throw new Error('expected decisions frozen')

    // Admit & submit decW with withdrawnPair, decNW with nonWithdrawnPair
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: decW.decisionKey, targetWorkState: 'admitted',
      originalActivityPinId: String(seededPins.withdrawnPair.oppId),
    })).toMatchObject({ ok: true, workState: 'admitted' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: decW.decisionKey, targetWorkState: 'submitted',
      originalSubmissionPinId: String(seededPins.withdrawnPair.respId),
    })).toMatchObject({ ok: true, workState: 'submitted' })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: decNW.decisionKey, targetWorkState: 'admitted',
      originalActivityPinId: String(seededPins.nonWithdrawnPair.oppId),
    })).toMatchObject({ ok: true, workState: 'admitted' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: decNW.decisionKey, targetWorkState: 'submitted',
      originalSubmissionPinId: String(seededPins.nonWithdrawnPair.respId),
    })).toMatchObject({ ok: true, workState: 'submitted' })

    // Record initial delivered exposures for both
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decW.decisionKey,
      exposureKey: 'exp-s0-t1-2-w', exposureStatus: 'delivered', deliveredMove: decW.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decNW.decisionKey,
      exposureKey: 'exp-s0-t1-2-nw', exposureStatus: 'delivered', deliveredMove: decNW.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })

    // Non-withdrawn invalidated incoming pin MUST STILL throw LearnAccessError on write path!
    await t.run(async (ctx) => {
      await ctx.db.patch(seededPins.incomingInvalidPair.oppId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: BASE_TIME + 1_500 })
      await ctx.db.patch(seededPins.incomingInvalidPair.respId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: BASE_TIME + 1_500 })
    })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, decisionKey: decIncoming.decisionKey, targetWorkState: 'admitted',
      originalActivityPinId: String(seededPins.incomingInvalidPair.oppId),
    })).rejects.toThrow(/originalActivityPinId/i)

    // Now:
    // (1) For withdrawnPair: BOTH withdraw the underlying sources AND stamp evidenceStatus:'evidence_unavailable' + invalidatedAt on opp AND resp!
    // (2) For nonWithdrawnPair: stamp evidenceStatus:'evidence_unavailable' + invalidatedAt on resp WITHOUT withdrawing underlying sources!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [oppSourceUrl, respSourceUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
      await ctx.db.patch(seededPins.withdrawnPair.oppId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: BASE_TIME + 2_000 })
      await ctx.db.patch(seededPins.withdrawnPair.respId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: BASE_TIME + 2_000 })
      await ctx.db.patch(seededPins.nonWithdrawnPair.respId, { evidenceStatus: 'evidence_unavailable', invalidatedAt: BASE_TIME + 2_000 })
    })

    // 1. getPhaseFPlannerState MUST suppress withdrawnPair as source_withdrawn_suppressed AND withhold nonWithdrawnPair (never available!)
    const state = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, { learningVoidId: seeded.learningVoidId })
    expect(state?.withdrawnSourceDetected).toBe(true)
    expect(state?.decisions.find(d => d.decisionKey === decW.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed', plannedMove: null, decision: null,
      originalActivityPinId: null, originalSubmissionPinId: null,
    })
    expect(state?.deliveredExposures.find(e => e.exposureKey === 'exp-s0-t1-2-w')).toMatchObject({
      availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed', deliveredMove: null,
    })
    expect(state?.decisions.find(d => d.decisionKey === decNW.decisionKey)).toMatchObject({
      availability: 'evidence_unavailable', plannedMove: null, decision: null,
      originalActivityPinId: null, originalSubmissionPinId: null,
    })
    expect(state?.deliveredExposures.find(e => e.exposureKey === 'exp-s0-t1-2-nw')).toMatchObject({
      availability: 'source_withdrawn_suppressed', exposureStatus: 'withdrawn_suppressed', deliveredMove: null,
    })

    // 2. freezeNextMoveDecision replay MUST fail closed for BOTH withdrawn+invalidated AND non-withdrawn invalidated!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's0-t1-2-dec-w', snapshotJson: snapWithdrawnJson,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId, objectiveId: seeded.objectiveId, idempotencyKey: 's0-t1-2-dec-nw', snapshotJson: snapNonWJson,
    })).toMatchObject({ ok: false, reason: 'evidence_unavailable' })

    // 3. recordDeliveredExposure MUST suppress withdrawn+invalidated pin (new exposure AND replay) while throwing on non-withdrawn invalidated pin!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decW.decisionKey,
      exposureKey: 'exp-s0-t1-2-w-after', exposureStatus: 'delivered', deliveredMove: decW.decision.move,
      recordedAtMs: BASE_TIME + 3_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'withdrawn_suppressed', sourceWithdrawnSuppressed: true })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decW.decisionKey,
      exposureKey: 'exp-s0-t1-2-w', exposureStatus: 'delivered', deliveredMove: decW.decision.move,
      recordedAtMs: BASE_TIME + 1_000, outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    await expect(asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId, assignmentKey: assignM1.assignmentKey, decisionKey: decNW.decisionKey,
      exposureKey: 'exp-s0-t1-2-nw-after', exposureStatus: 'delivered', deliveredMove: decNW.decision.move,
      recordedAtMs: BASE_TIME + 3_000, outcomeWindowClosedAtMs: null,
    })).rejects.toThrow(/originalSubmissionPinId/i)

    // 4. Off-mode rollback dataExport MUST suppress BOTH withdrawn+invalidated AND non-withdrawn invalidated decisions + exposures!
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    const authId = await authorizeExport(asA)
    const expDecisions = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFNextMoveDecisions', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    const decAvail = new Map((expDecisions.page as Array<Record<string, unknown>>).map(r => [String(r.decisionKey), r.availability]))
    expect(decAvail.get(decW.decisionKey)).toBe('source_withdrawn_suppressed')
    expect(decAvail.get(decNW.decisionKey)).toBe('source_withdrawn_suppressed')
    const expExposures = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4PhaseFDeliveredExposures', authorizationId: authId, paginationOpts: { cursor: null, numItems: 16 },
    })
    for (const row of expExposures.page as Array<Record<string, unknown>>) {
      expect(row.availability).toBe('source_withdrawn_suppressed')
    }
  })

  test('Stage 0 Tier 1 #3 regression: assignMilestoneSequencing fails closed on objective-ladder withdrawal and overflow across replay, root, and successor assignments', async () => {
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Create root assignment on milestone 1 (objectiveId) while clean
    const rootAssign = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-s0-t1-3',
    })
    if (!rootAssign.ok) throw new Error('expected rootAssign ok')

    // Withdraw a source referenced ONLY via objectiveId's mastery ladder
    const ladderUrl = 'https://openstax.org/books/s0-t1-3-assign-ladder'
    await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-s0-t1-3-ladder', canonicalUrl: ladderUrl, publicLocator: ladderUrl,
      })
      const snap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: id,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        publicLocator: ladderUrl, privateLocator: ladderUrl, createdAt: BASE_TIME,
      })
      const excerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: snap, locator: 's0:ch-1', rightsStatus: 'permitted',
      })
      const ladderId = await ctx.db.insert('learnMasteryLadderRecords', {
        userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.objectiveId}`,
        learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'independent', liveReadiness: true,
        evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
        independentBasis: [], retainedBasis: [], createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier, ladderRecordId: ladderId, learningVoidId: seeded.learningVoidId,
        dependencyKind: 'source_excerpt', sourceExcerptId: excerpt, pinnedRevision: 1, createdAt: BASE_TIME,
      })
      await withdrawObservedPublicAccess(ctx, { urls: [ladderUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
    })

    // 1. Idempotent replay of root assignment MUST fail closed with source_withdrawn_suppressed!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.milestoneId,
      measurementObjectiveId: seeded.objectiveId, preregistrationId: 'prereg-s0-t1-3',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 2. Graph successor assignment linked to withdrawn ancestor objective MUST fail closed!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId,
      measurementObjectiveId: seeded.otherObjectiveId, preregistrationId: 'prereg-s0-t1-3',
      parentMilestoneRevisionId: rootAssign.milestoneRevisionId,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 3. New root assignment on a second objective whose ladder overflows (> 32 dependencies) MUST fail closed!
    await t.run(async (ctx) => {
      const cleanId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'folder_document', externalKey: 's0-t1-3-ov',
      })
      const cleanSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: cleanId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', createdAt: BASE_TIME,
      })
      const otherLadderId = await ctx.db.insert('learnMasteryLadderRecords', {
        userId: USER_A.tokenIdentifier, scopeKey: `scope:${seeded.otherObjectiveId}`,
        learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.otherObjectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION, thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION, rung: 'independent', liveReadiness: true,
        evidenceAvailability: 'available', proofSequenceEpoch: 1, recordRevision: 1, lastDecisionSequence: 1,
        independentBasis: [], retainedBasis: [], createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      for (let i = 0; i < 33; i++) {
        await ctx.db.insert('learnMasteryLadderDependencies', {
          userId: USER_A.tokenIdentifier, ladderRecordId: otherLadderId, learningVoidId: seeded.learningVoidId,
          dependencyKind: 'source_snapshot', sourceSnapshotId: cleanSnap, pinnedRevision: 1, createdAt: BASE_TIME + i,
        })
      }
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId, milestoneId: seeded.otherMilestoneId,
      measurementObjectiveId: seeded.otherObjectiveId, preregistrationId: 'prereg-s0-t1-3-root-ov',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
  })

  test('P1-B registered E2E: unseeded fresh Today void bootstraps authoritative milestone assignment and frozen next-move decision from getPhaseFPlannerState and fails closed on live withdrawal', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Seed verified live public source + objective source link (fresh Today void with zero decisions/assignments)
    const { snapId, folderSnapId } = await t.run(async (ctx) => {
      const committed = await commitVerifiedPublicAccess(ctx, {
        submitted: SOURCE_A,
        fetched: SOURCE_A,
        hash: 'sha256:p1b-fresh-source-hash',
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committed.kind !== 'ok') {
        throw new Error(`Expected admitted public access, got ${committed.kind}`)
      }
      const pubIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'open_database',
        externalKey: 'ext-p1b-fresh-pub',
        canonicalUrl: SOURCE_A,
        publicLocator: SOURCE_A,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        sourceIdentityId: pubIdentityId,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        publicLocator: SOURCE_A,
        privateLocator: SOURCE_A,
        contentHash: 'sha256:p1b-fresh-source-hash',
        sourceRevision: 'source.v1',
        publicAccess: committed.publicAccess,
        publicRightsKey: committed.primaryRightsKey,
        publicRightsRevision: committed.primaryRightsRevision,
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: USER_A.tokenIdentifier,
        objectiveId: seeded.objectiveId,
        sourceSnapshotId: snapId,
        coverage: 'strong',
      })

      // Second objective backed by a folder document source (tests folder-doc withdrawal fail-closed too)
      const docId = await ctx.db.insert('documents', {
        userId: USER_A.tokenIdentifier,
        folderId: seeded.folderId,
        filename: 'bayes-lecture-notes.pdf',
        status: 'success',
        fileSize: 1024,
      })
      const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'folder_document',
        externalKey: 'ext-p1b-fresh-folder',
        folderDocumentId: docId,
      })
      const folderSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        sourceIdentityId: folderIdentityId,
        folderId: seeded.folderId,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: USER_A.tokenIdentifier,
        objectiveId: seeded.otherObjectiveId,
        sourceSnapshotId: folderSnapId,
        coverage: 'strong',
      })
      return { snapId, folderSnapId }
    })

    // 1. Fresh unseeded getPhaseFPlannerState returns real server-derived bootstrapCandidates
    const freshState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(freshState).not.toBeNull()
    expect(freshState!.decisions).toEqual([])
    expect(freshState!.milestoneAssignments).toEqual([])
    expect(freshState!.withdrawnSourceDetected).toBe(false)

    const boot1 = freshState!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)
    expect(boot1).toBeDefined()
    expect(boot1!.availability).toBe('available')
    expect(boot1!.milestoneId).toBe(seeded.milestoneId)
    expect(boot1!.milestoneRevisionId).toBe(deriveCanonicalMilestoneRevisionId(seeded.blueprintRevisionId, seeded.milestoneId))
    expect(boot1!.sourceCanonicalUrls).toEqual([SOURCE_A])
    expect(boot1!.sourceSnapshotIds).toEqual([snapId])
    expect(boot1!.evidenceDigest).toMatch(/^[0-9a-f]{64}$/u)
    expect(boot1!.snapshot).not.toBeNull()
    expect(boot1!.snapshotJson).not.toBeNull()
    // Validate returned snapshot directly against the real strict PhaseFPlannerSnapshot schema!
    const parsedSnap = phaseFPlannerSnapshotSchema.parse(JSON.parse(boot1!.snapshotJson!))
    expect(parsedSnap.sourceDependencies).toHaveLength(1)
    expect(parsedSnap.sourceDependencies[0]!.canonicalUrl).toBe(SOURCE_A)

    // 2. Pass bootstrapCandidate DIRECTLY into registered assignMilestoneSequencing & freezeNextMoveDecision (ZERO synthetic fields!)
    const assigned = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: boot1!.milestoneId!,
      milestoneRevisionId: boot1!.milestoneRevisionId!,
      measurementObjectiveId: boot1!.objectiveId,
      preregistrationId: boot1!.preregistrationId,
      sourceCanonicalUrls: boot1!.sourceCanonicalUrls,
    })
    expect(assigned).toMatchObject({ ok: true, enabled: true, awardsMastery: false })

    const frozen = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: boot1!.objectiveId,
      idempotencyKey: 'p1b-fresh-bootstrap-freeze-1',
      snapshotJson: boot1!.snapshotJson!,
    })
    expect(frozen).toMatchObject({ ok: true, enabled: true, workState: 'unstarted', awardsMastery: false })

    // 3. Canonically withdraw SOURCE_A -> bootstrap candidate immediately suppresses fail-closed AND rejects fresh freeze/assign!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })
    const withdrawnState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(withdrawnState!.withdrawnSourceDetected).toBe(true)
    const withdrawnBoot1 = withdrawnState!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)
    expect(withdrawnBoot1).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      snapshot: null,
      snapshotJson: null,
      sourceCanonicalUrls: [],
      sourceSnapshotIds: [],
    })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: boot1!.objectiveId,
      idempotencyKey: 'p1b-fresh-bootstrap-freeze-after-withdraw',
      snapshotJson: boot1!.snapshotJson!,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 4. Post-bootstrap folder-document purge MUST fail closed across ALREADY-FROZEN decisions,
    //    milestone assignments, idempotent replays, decision advances, delivered exposures, AND off-mode export!
    const boot2Before = freshState!.bootstrapCandidates.find(c => c.objectiveId === seeded.otherObjectiveId)
    expect(boot2Before?.availability).toBe('available')
    const assigned2Before = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: boot2Before!.milestoneId!,
      milestoneRevisionId: boot2Before!.milestoneRevisionId!,
      measurementObjectiveId: boot2Before!.objectiveId,
      preregistrationId: boot2Before!.preregistrationId,
    })
    expect(assigned2Before).toMatchObject({ ok: true })
    if (!assigned2Before.ok) throw new Error('Expected pre-purge assignment2 to succeed')
    const frozen2Before = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: boot2Before!.objectiveId,
      idempotencyKey: 'p1b-folder-pre-purge-freeze',
      snapshotJson: boot2Before!.snapshotJson!,
    })
    expect(frozen2Before).toMatchObject({ ok: true })
    if (!frozen2Before.ok) throw new Error('Expected pre-purge freeze2 to succeed')

    await t.run(async (ctx) => {
      await ctx.db.patch(folderSnapId, { evidencePurgedAt: BASE_TIME + 6_000 })
    })
    const afterFolderPurge = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterFolderPurge!.bootstrapCandidates.find(c => c.objectiveId === seeded.otherObjectiveId)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      snapshot: null,
      snapshotJson: null,
    })
    expect(afterFolderPurge!.decisions.find(d => d.decisionKey === frozen2Before.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      plannedMove: null,
      decision: null,
    })
    expect(afterFolderPurge!.milestoneAssignments.find(a => a.assignmentKey === assigned2Before.assignmentKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      assignment: null,
    })
    // Replay of already-stored assignment & decision AND new freeze/advance/exposure ALL fail closed!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: boot2Before!.milestoneId!,
      milestoneRevisionId: boot2Before!.milestoneRevisionId!,
      measurementObjectiveId: boot2Before!.objectiveId,
      preregistrationId: boot2Before!.preregistrationId,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: boot2Before!.objectiveId,
      idempotencyKey: 'p1b-folder-purge-freeze',
      snapshotJson: boot2Before!.snapshotJson!,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      decisionKey: frozen2Before.decisionKey,
      targetWorkState: 'admitted',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId,
      assignmentKey: assigned2Before.assignmentKey,
      decisionKey: frozen2Before.decisionKey,
      exposureKey: 'p1b-folder-purge-exposure-001',
      exposureStatus: 'delivered',
      deliveredMove: 'worked_example',
      recordedAtMs: BASE_TIME + 7_000,
      outcomeWindowClosedAtMs: null,
    })).toMatchObject({
      ok: true,
      exposureStatus: 'withdrawn_suppressed',
      sourceWithdrawnSuppressed: true,
    })
    // Off-mode export helper ALSO marks already-stored decision and assignment as withdrawn!
    const exportSuppressed = await t.run(async (ctx) => {
      const decRow = await ctx.db.get(frozen2Before.decisionId)
      const assignRow = await ctx.db.get(assigned2Before.assignmentId)
      return {
        decision: decRow ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFNextMoveDecisions', decRow) : false,
        assignment: assignRow ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFMilestoneAssignments', assignRow) : false,
      }
    })
    expect(exportSuppressed).toEqual({ decision: true, assignment: true })

    // 5. Off-mode returns null with zero bootstrap projection
    phaseFFlags.nextMovePlanner = false
    phaseFFlags.milestoneSequencingExperiment = false
    expect(await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })).toBeNull()
  })

  test('Fix Cycle 1 P1 registered two-session regression: Session B on the same objectiveId freezes a distinct decision, advances with Session B pins, and records exposure against Session B decisionKey', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Seed TWO distinct authoritative measurement opportunities + responses on the SAME objectiveId!
    const { oppA, respA, oppB, respB } = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const oppTpl = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
      const respTpl = (await ctx.db.get(m.rows.learnResponses))!
      if (oppTpl.assessmentPins.kind !== 'measurement' || respTpl.scopeKind !== 'v2' || !('assessmentPins' in respTpl) || respTpl.assessmentPins.kind !== 'measurement') {
        throw new Error('Expected measurement fixtures')
      }
      const itemTpl = (await ctx.db.get(m.rows.learnMeasurementItems))!
      const { _id: _iId, _creationTime: _iCt, ...itemRest } = itemTpl
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        ...itemRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        itemKey: 'fc1-two-sess-item',
      })
      const itemPins = { ...oppTpl.assessmentPins.itemPins, itemId }

      const makeOppAndResp = async (suffix: string) => {
        const { _id: _oId, _creationTime: _oCt, submissionId: _origSub, ...oppRest } = oppTpl
        const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
          ...oppRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          delayedCheckId: `fc1-two-sess-${suffix}`,
          assessmentPins: { kind: 'measurement', itemPins },
        })
        const { _id: _rId, _creationTime: _rCt, ...respRest } = respTpl
        const respId = await ctx.db.insert('learnResponses', {
          ...respRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId: seeded.objectiveId,
          assessmentOpportunityId: oppId,
          assessmentPins: { kind: 'measurement', itemPins },
        })
        await ctx.db.patch(oppId, { submissionId: respId })
        return { oppId, respId }
      }

      const sessionA = await makeOppAndResp('session-a')
      const sessionB = await makeOppAndResp('session-b')
      return {
        oppA: sessionA.oppId,
        respA: sessionA.respId,
        oppB: sessionB.oppId,
        respB: sessionB.respId,
      }
    })

    // 1. Session A: assign milestone, freeze decision A, admit oppA, record exposure A, submit respA
    const stateBeforeA = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    const bootA = stateBeforeA!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
    expect(bootA.availability).toBe('available')

    const assign = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: bootA.milestoneId!,
      milestoneRevisionId: bootA.milestoneRevisionId!,
      measurementObjectiveId: bootA.objectiveId,
      preregistrationId: bootA.preregistrationId,
    })
    if (!assign.ok) throw new Error('Expected milestone assignment to succeed')

    const decA = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      idempotencyKey: `today-freeze:sess-a:${String(oppA)}:${bootA.evidenceDigest.slice(0, 12)}`,
      snapshotJson: bootA.snapshotJson!,
    })
    if (!decA.ok) throw new Error('Expected Session A decision freeze to succeed')

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      decisionKey: decA.decisionKey,
      targetWorkState: 'admitted',
      originalActivityPinId: String(oppA),
    })).toMatchObject({ ok: true, workState: 'admitted', originalActivityPinId: String(oppA) })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      assignmentKey: assign.assignmentKey,
      decisionKey: decA.decisionKey,
      exposureKey: `exp:sess-a:${String(oppA)}`,
      exposureStatus: 'delivered',
      deliveredMove: decA.decision.move,
      recordedAtMs: BASE_TIME + 1_000,
      outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      decisionKey: decA.decisionKey,
      targetWorkState: 'submitted',
      originalActivityPinId: String(oppA),
      originalSubmissionPinId: String(respA),
    })).toMatchObject({
      ok: true,
      workState: 'submitted',
      originalActivityPinId: String(oppA),
      originalSubmissionPinId: String(respA),
    })

    // 2. Session B opens a NEW opportunity (oppB) on the EXACT SAME objectiveId!
    const stateBeforeB = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    const bootB = stateBeforeB!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
    expect(bootB.availability).toBe('available')
    expect(stateBeforeB!.decisions.find(d => d.decisionKey === decA.decisionKey)).toMatchObject({
      availability: 'available',
      workState: 'submitted',
      originalActivityPinId: String(oppA),
      originalSubmissionPinId: String(respA),
    })

    const decB = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId,
      idempotencyKey: `today-freeze:sess-b:${String(oppB)}:${bootB.evidenceDigest.slice(0, 12)}`,
      snapshotJson: bootB.snapshotJson!,
    })
    if (!decB.ok) throw new Error('Expected Session B distinct decision freeze to succeed')
    expect(decB.decisionKey).not.toBe(decA.decisionKey)
    expect(decB.idempotentReplay).toBe(false)
    expect(decB.workState).toBe('unstarted')

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      decisionKey: decB.decisionKey,
      targetWorkState: 'admitted',
      originalActivityPinId: String(oppB),
    })).toMatchObject({ ok: true, decisionKey: decB.decisionKey, workState: 'admitted', originalActivityPinId: String(oppB) })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.recordDeliveredExposure, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      assignmentKey: assign.assignmentKey,
      decisionKey: decB.decisionKey,
      exposureKey: `exp:sess-b:${String(oppB)}`,
      exposureStatus: 'delivered',
      deliveredMove: decB.decision.move,
      recordedAtMs: BASE_TIME + 2_000,
      outcomeWindowClosedAtMs: null,
    })).toMatchObject({ ok: true, exposureStatus: 'delivered' })

    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      decisionKey: decB.decisionKey,
      targetWorkState: 'submitted',
      originalActivityPinId: String(oppB),
      originalSubmissionPinId: String(respB),
    })).toMatchObject({
      ok: true,
      decisionKey: decB.decisionKey,
      workState: 'submitted',
      originalActivityPinId: String(oppB),
      originalSubmissionPinId: String(respB),
    })

    // 3. Final state preserves BOTH Session A and Session B decisions & exposures cleanly without collision!
    const finalState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(finalState!.decisions).toHaveLength(2)
    expect(finalState!.decisions.find(d => d.decisionKey === decA.decisionKey)).toMatchObject({
      workState: 'submitted',
      originalActivityPinId: String(oppA),
      originalSubmissionPinId: String(respA),
    })
    expect(finalState!.decisions.find(d => d.decisionKey === decB.decisionKey)).toMatchObject({
      workState: 'submitted',
      originalActivityPinId: String(oppB),
      originalSubmissionPinId: String(respB),
    })
    expect(finalState!.deliveredExposures.find(e => e.exposureKey === `exp:sess-a:${String(oppA)}`)?.decisionKey).toBe(decA.decisionKey)
    expect(finalState!.deliveredExposures.find(e => e.exposureKey === `exp:sess-b:${String(oppB)}`)?.decisionKey).toBe(decB.decisionKey)
  })

  test('Fix Cycle 1 P2 #2 regression: excludes private URL paths/queries and privateLocator from bootstrap snapshots/JSON while preserving live fail-closed withdrawal and purge enforcement', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const privateUserUrlA = 'https://notes.example.org/private/course-4/draft-notes?share=private-link-alpha'
    const redactedOriginA = 'https://notes.example.org/'
    const privateOnlyUrlB = 'https://vault.example.org/hidden/exam-outline?invite=private-link-beta'

    const { snapA, snapB } = await t.run(async (ctx) => {
      // Source A: user_url matching learnV2Sources.registerCandidate (canonicalUrl + privateLocator have private path/query, publicLocator is origin-only)
      const committedA = await commitVerifiedPublicAccess(ctx, {
        submitted: privateUserUrlA,
        fetched: privateUserUrlA,
        hash: 'sha256:fc1-private-user-url-a',
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committedA.kind !== 'ok') throw new Error(`Expected admitted access A, got ${committedA.kind}`)
      const identA = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'user_url',
        externalKey: 'ext-fc1-priv-a',
        canonicalUrl: privateUserUrlA,
        publicLocator: redactedOriginA,
        privateLocator: privateUserUrlA,
      })
      const snapA = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        sourceIdentityId: identA,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        publicLocator: redactedOriginA,
        privateLocator: privateUserUrlA,
        contentHash: 'sha256:fc1-private-user-url-a',
        sourceRevision: 'source.v1',
        publicAccess: committedA.publicAccess,
        publicRightsKey: committedA.primaryRightsKey,
        publicRightsRevision: committedA.primaryRightsRevision,
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: USER_A.tokenIdentifier,
        objectiveId: seeded.objectiveId,
        sourceSnapshotId: snapA,
        coverage: 'strong',
      })

      // Source B: user_url where publicLocator is absent and ONLY privateLocator / canonicalUrl carry the private URL
      const committedB = await commitVerifiedPublicAccess(ctx, {
        submitted: privateOnlyUrlB,
        fetched: privateOnlyUrlB,
        hash: 'sha256:fc1-private-user-url-b',
        rightsProvenance: 'link_license',
        license: 'CC-BY-4.0',
        now: BASE_TIME,
        mode: 'admit',
      })
      if (committedB.kind !== 'ok') throw new Error(`Expected admitted access B, got ${committedB.kind}`)
      const identB = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'user_url',
        externalKey: 'ext-fc1-priv-b',
        canonicalUrl: privateOnlyUrlB,
        privateLocator: privateOnlyUrlB,
      })
      const snapB = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        sourceIdentityId: identB,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        privateLocator: privateOnlyUrlB,
        contentHash: 'sha256:fc1-private-user-url-b',
        sourceRevision: 'source.v1',
        publicAccess: committedB.publicAccess,
        publicRightsKey: committedB.primaryRightsKey,
        publicRightsRevision: committedB.primaryRightsRevision,
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: USER_A.tokenIdentifier,
        objectiveId: seeded.otherObjectiveId,
        sourceSnapshotId: snapB,
        coverage: 'strong',
      })
      return { snapA, snapB }
    })

    // 1. Bootstrap projection MUST exclude ALL private path/query components and NEVER fall back to privateLocator!
    const stateBefore = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateBefore).not.toBeNull()
    const serializedBefore = JSON.stringify(stateBefore)
    for (const forbidden of ['course-4', 'draft-notes', 'private-link-alpha', 'exam-outline', 'private-link-beta', 'vault.example.org']) {
      expect(serializedBefore).not.toContain(forbidden)
    }

    const bootA = stateBefore!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
    expect(bootA.availability).toBe('available')
    expect(bootA.sourceCanonicalUrls).toEqual([redactedOriginA])
    expect(bootA.sourceSnapshotIds).toEqual([snapA])
    expect(bootA.snapshotJson).not.toContain('draft-notes')
    expect(bootA.snapshotJson).not.toContain('private-link-alpha')

    const bootB = stateBefore!.bootstrapCandidates.find(c => c.objectiveId === seeded.otherObjectiveId)!
    expect(bootB.availability).toBe('available')
    expect(bootB.sourceCanonicalUrls).toEqual([])
    expect(bootB.sourceSnapshotIds).toEqual([snapB])
    expect(bootB.snapshotJson).not.toContain('exam-outline')
    expect(bootB.snapshotJson).not.toContain('private-link-beta')

    // 2. Freeze decisions + assign milestones directly from the redacted bootstrap candidates
    const assignA = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: bootA.milestoneId!,
      milestoneRevisionId: bootA.milestoneRevisionId!,
      measurementObjectiveId: bootA.objectiveId,
      preregistrationId: bootA.preregistrationId,
      sourceCanonicalUrls: bootA.sourceCanonicalUrls,
    })
    const decA = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: bootA.objectiveId,
      idempotencyKey: 'fc1-priv-a-freeze',
      snapshotJson: bootA.snapshotJson!,
    })
    const assignB = await asA.mutation(api.learnM4PhaseFPlanner.assignMilestoneSequencing, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: bootB.milestoneId!,
      milestoneRevisionId: bootB.milestoneRevisionId!,
      measurementObjectiveId: bootB.objectiveId,
      preregistrationId: bootB.preregistrationId,
    })
    const decB = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: bootB.objectiveId,
      idempotencyKey: 'fc1-priv-b-freeze',
      snapshotJson: bootB.snapshotJson!,
    })
    if (!assignA.ok || !decA.ok || !assignB.ok || !decB.ok) {
      throw new Error('Expected redacted bootstrap assignments and decisions to persist cleanly')
    }

    // 3. Canonically withdraw privateUserUrlA AND purge snapB -> BOTH bootstrap AND stored records MUST fail closed!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [privateUserUrlA], reason: 'noarchive', now: BASE_TIME + 5_000 })
      await ctx.db.patch(snapB, { evidencePurgedAt: BASE_TIME + 5_000 })
    })

    const stateAfter = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfter!.withdrawnSourceDetected).toBe(true)
    expect(stateAfter!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      snapshot: null,
      snapshotJson: null,
      sourceCanonicalUrls: [],
      sourceSnapshotIds: [],
    })
    expect(stateAfter!.bootstrapCandidates.find(c => c.objectiveId === seeded.otherObjectiveId)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      snapshot: null,
      snapshotJson: null,
      sourceCanonicalUrls: [],
      sourceSnapshotIds: [],
    })
    expect(stateAfter!.decisions.find(d => d.decisionKey === decA.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      plannedMove: null,
      decision: null,
    })
    expect(stateAfter!.decisions.find(d => d.decisionKey === decB.decisionKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      plannedMove: null,
      decision: null,
    })
    expect(stateAfter!.milestoneAssignments.find(a => a.assignmentKey === assignA.assignmentKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      assignment: null,
    })
    expect(stateAfter!.milestoneAssignments.find(a => a.assignmentKey === assignB.assignmentKey)).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      assignment: null,
    })

    // Fresh freeze, advance, and off-mode export all fail closed too!
    expect(await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: bootA.objectiveId,
      idempotencyKey: 'fc1-priv-a-freeze-after',
      snapshotJson: bootA.snapshotJson!,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
    expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
      learningVoidId: seeded.learningVoidId,
      decisionKey: decB.decisionKey,
      targetWorkState: 'admitted',
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    const exportWithdrawn = await t.run(async (ctx) => {
      const decRowA = await ctx.db.get(decA.decisionId)
      const decRowB = await ctx.db.get(decB.decisionId)
      const assignRowA = await ctx.db.get(assignA.assignmentId)
      const assignRowB = await ctx.db.get(assignB.assignmentId)
      return {
        decA: decRowA ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFNextMoveDecisions', decRowA) : false,
        decB: decRowB ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFNextMoveDecisions', decRowB) : false,
        assignA: assignRowA ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFMilestoneAssignments', assignRowA) : false,
        assignB: assignRowB ? await isPhaseFRowSourceWithdrawnForExportInTx(ctx, USER_A.tokenIdentifier, 'learnM4PhaseFMilestoneAssignments', assignRowB) : false,
      }
    })
    expect(exportWithdrawn).toEqual({ decA: true, decB: true, assignA: true, assignB: true })
  })

  test('M4 Exit P1-B regression: getPhaseFPlannerState exposes idempotencyKey so returning to unstarted Session A across advancing Date.now() recovers pfd_1 cleanly while freezeNextMoveDecision preserves strict snapshotDigest validation', async () => {
    phaseFFlags.nextMovePlanner = true
    phaseFFlags.milestoneSequencingExperiment = true
    const t = convexTest(schema, modules)
    const seeded = await seedPhaseFOwner(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const { oppA, oppB } = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const oppTpl = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
      if (oppTpl.assessmentPins.kind !== 'measurement') {
        throw new Error('Expected measurement opportunity template')
      }
      const itemTpl = (await ctx.db.get(m.rows.learnMeasurementItems))!
      const { _id: _iId, _creationTime: _iCt, ...itemRest } = itemTpl
      const itemId = await ctx.db.insert('learnMeasurementItems', {
        ...itemRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        itemKey: 'p1b-advancing-clock-item',
      })
      const itemPins = { ...oppTpl.assessmentPins.itemPins, itemId }
      const { _id: _oId, _creationTime: _oCt, submissionId: _origSub, ...oppRest } = oppTpl
      const oppA = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        delayedCheckId: 'p1b-sess-a',
        assessmentPins: { kind: 'measurement', itemPins },
      })
      const oppB = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        delayedCheckId: 'p1b-sess-b',
        assessmentPins: { kind: 'measurement', itemPins },
      })
      return { oppA, oppB }
    })

    let nowMs = BASE_TIME + 10_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    try {
      // 1. At T1: Session A freezes an unstarted decision (decA) with deterministic scoped idempotencyKey.
      const stateT1 = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
        learningVoidId: seeded.learningVoidId,
      })
      const bootT1 = stateT1!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
      expect(bootT1.availability).toBe('available')
      expect(bootT1.snapshot?.capturedAtMs).toBe(nowMs)

      const idemA = `today-freeze:sess-a:${String(oppA)}:${String(seeded.objectiveId)}:${bootT1.evidenceDigest.slice(0, 16)}`
      const idemB = `today-freeze:sess-b:${String(oppB)}:${String(seeded.objectiveId)}:${bootT1.evidenceDigest.slice(0, 16)}`

      const decA = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        idempotencyKey: idemA,
        snapshotJson: bootT1.snapshotJson!,
      })
      if (!decA.ok) throw new Error('Expected Session A freeze at T1 to succeed')
      expect(decA.workState).toBe('unstarted')

      // 2. Advance clock to T2 > T1: switch to Session B before Session A is admitted.
      nowMs = BASE_TIME + 70_000
      const stateT2 = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
        learningVoidId: seeded.learningVoidId,
      })
      const bootT2 = stateT2!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
      expect(bootT2.snapshot?.capturedAtMs).toBe(nowMs)
      expect(bootT2.evidenceDigest).toBe(bootT1.evidenceDigest)
      expect(computePhaseFPlannerSnapshotDigest(bootT2.snapshot!)).not.toBe(decA.snapshotDigest)

      // Projected Session A row exposes idempotencyKey === idemA (and does NOT match idemB).
      const projectedAatT2 = stateT2!.decisions.find(d => d.decisionKey === decA.decisionKey)
      expect(projectedAatT2).toMatchObject({
        decisionKey: decA.decisionKey,
        idempotencyKey: idemA,
        workState: 'unstarted',
        originalActivityPinId: null,
        availability: 'available',
      })
      expect(stateT2!.decisions.find(d => d.idempotencyKey === idemB)).toBeUndefined()

      // Session B freezes its own distinct decB and admits oppB cleanly while decA stays untouched.
      const decB = await asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        idempotencyKey: idemB,
        snapshotJson: bootT2.snapshotJson!,
      })
      if (!decB.ok) throw new Error('Expected Session B freeze at T2 to succeed')
      expect(decB.decisionKey).not.toBe(decA.decisionKey)

      expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        decisionKey: decB.decisionKey,
        targetWorkState: 'admitted',
        originalActivityPinId: String(oppB),
      })).toMatchObject({
        ok: true,
        decisionKey: decB.decisionKey,
        workState: 'admitted',
        originalActivityPinId: String(oppB),
      })

      // 3. Advance clock to T3 > T2: return to Session A with a fresh capturedAtMs = T3!
      nowMs = BASE_TIME + 130_000
      const stateT3 = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
        learningVoidId: seeded.learningVoidId,
      })
      const bootT3 = stateT3!.bootstrapCandidates.find(c => c.objectiveId === seeded.objectiveId)!
      expect(bootT3.snapshot?.capturedAtMs).toBe(nowMs)
      expect(bootT3.evidenceDigest).toBe(bootT1.evidenceDigest)
      expect(computePhaseFPlannerSnapshotDigest(bootT3.snapshot!)).not.toBe(decA.snapshotDigest)

      // Strict snapshotDigest validation MUST remain 100% enforced on raw freezeNextMoveDecision replay!
      await expect(asA.mutation(api.learnM4PhaseFPlanner.freezeNextMoveDecision, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        idempotencyKey: idemA,
        snapshotJson: bootT3.snapshotJson!,
      })).rejects.toThrow(/idempotencyKey already bound to a different Phase F decision/i)

      // Authoritative recovery via projected decision.idempotencyKey resolves Session A's EXACT decA
      // without re-calling freezeNextMoveDecision, then advances decA cleanly to admitted with oppA!
      const recoveredA = stateT3!.decisions.find(
        d =>
          d.availability === 'available'
          && !d.supersededByDecisionKey
          && d.objectiveId === seeded.objectiveId
          && d.originalActivityPinId === null
          && d.workState === 'unstarted'
          && d.idempotencyKey === idemA,
      )
      expect(recoveredA).toBeDefined()
      expect(recoveredA!.decisionKey).toBe(decA.decisionKey)

      expect(await asA.mutation(api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        decisionKey: recoveredA!.decisionKey,
        targetWorkState: 'admitted',
        originalActivityPinId: String(oppA),
      })).toMatchObject({
        ok: true,
        decisionKey: decA.decisionKey,
        workState: 'admitted',
        originalActivityPinId: String(oppA),
      })

      const finalState = await asA.query(api.learnM4PhaseFPlanner.getPhaseFPlannerState, {
        learningVoidId: seeded.learningVoidId,
      })
      expect(finalState!.decisions).toHaveLength(2)
      expect(finalState!.decisions.find(d => d.decisionKey === decA.decisionKey)).toMatchObject({
        idempotencyKey: idemA,
        workState: 'admitted',
        originalActivityPinId: String(oppA),
      })
      expect(finalState!.decisions.find(d => d.decisionKey === decB.decisionKey)).toMatchObject({
        idempotencyKey: idemB,
        workState: 'admitted',
        originalActivityPinId: String(oppB),
      })
    }
    finally {
      nowSpy.mockRestore()
    }
  })
})
