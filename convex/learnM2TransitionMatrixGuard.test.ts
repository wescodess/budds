// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  PHASE_G_MONTHLY_BUDGET_MICRO_USD,
  utcMonthEndMs,
  utcMonthKeyFromTimestamp,
  utcMonthStartMs,
} from './learnPhaseGSearch'
import {
  approveConceptMappingInTx,
  createOrUpdateConceptInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { computeObjectiveSubjectDigest } from './lib/learnConceptLineage'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2SessionStates'
import schema from './schema'

const m2Flags = vi.hoisted(() => ({
  enabled: true,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get HAS_M2_EXPANDING_MAPS_CAPABILITY() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        expandingMaps: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        expandingMaps: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    isLearnM2ExpandingMapsEnabled() {
      return m2Flags.enabled
    },
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const OWNER_A = {
  tokenIdentifier: 'https://m2-transition-matrix.example|owner-a',
  name: 'Transition Owner A',
  email: 'transition.a@example.com',
}

const OWNER_B = {
  tokenIdentifier: 'https://m2-transition-matrix.example|owner-b',
  name: 'Transition Owner B',
  email: 'transition.b@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 12, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

function hexHash(seed: string): string {
  const repeated = seed.replace(/[^a-f0-9]/gu, 'a').padEnd(64, '0').slice(0, 64)
  return `sha256:${repeated}`
}

function keyedFingerprint(seed: string): string {
  const repeated = seed.replace(/[^a-f0-9]/gu, 'b').padEnd(64, '0').slice(0, 64)
  return `hmac-sha256:${repeated}`
}

async function seedEntitledOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
) {
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (!existing) {
      await ctx.db.insert('users', {
        tokenIdentifier: identity.tokenIdentifier,
        name: identity.name,
        email: identity.email,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
    }
  })
}

async function seedDailyLoopFixture(t: TestConvex<typeof schema>) {
  await seedEntitledOwner(t, OWNER_A)
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER_A.tokenIdentifier,
      name: 'Transition Folder',
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER_A.tokenIdentifier,
      folderId,
      filename: 'systems.txt',
      status: 'success',
      fileSize: 128,
      sourceType: 'file',
      contentHash: 'c'.repeat(64),
      sourceRevision: 'sys.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER_A.tokenIdentifier,
      folderId,
      title: 'Operating Systems',
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER_A.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      desiredDepth: 'working',
      mode: 'understand',
      sourcePolicy: 'folder_only',
      sessionMinutes: 25,
      createdAt: BASE_TIME - 7 * DAY_MS,
      updatedAt: BASE_TIME - 7 * DAY_MS,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER_A.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Explain virtual memory page tables',
      depth: 'working',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'OS Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'c'.repeat(64),
      sourceRevision: 'sys.r1',
      createdAt: BASE_TIME - 5 * DAY_MS,
      updatedAt: BASE_TIME - 5 * DAY_MS,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER_A.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER_A.tokenIdentifier,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      status: 'active',
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: OWNER_A.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      scheduledStartAt: BASE_TIME + HOUR_MS,
      scheduledEndAt: BASE_TIME + HOUR_MS + 30 * 60_000,
      status: 'ready',
      revision: 1,
      placementKind: 'learning',
    })

    return {
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      sourceSnapshotId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
    }
  })
}

async function seedCompletedExpandingMission(
  t: TestConvex<typeof schema>,
  options: {
    voidStatus?: 'completed' | 'active' | 'archived'
    verified?: boolean
    startingLevel?: number
  } = {},
) {
  await seedEntitledOwner(t, OWNER_A)
  const verified = options.verified ?? true
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER_A.tokenIdentifier,
      name: 'Expanding Matrix Folder',
      documentCount: 1,
    })
    const storageId = await ctx.storage.store(new Blob(['matrix notes']))
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER_A.tokenIdentifier,
      folderId,
      filename: 'linalg.pdf',
      fileId: storageId,
      fileSize: 64,
      mimeType: 'application/pdf',
      status: 'success',
      contentHash: 'd'.repeat(64),
      sourceRevision: 'la.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER_A.tokenIdentifier,
      folderId,
      title: 'Linear Algebra',
      status: options.voidStatus ?? 'completed',
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER_A.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      desiredDepth: 'working',
      mode: 'understand',
      sourcePolicy: 'folder_only',
      sessionMinutes: 25,
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - 14 * DAY_MS,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'Linear Algebra Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER_A.tokenIdentifier,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'd'.repeat(64),
      sourceRevision: 'la.r1',
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - 14 * DAY_MS,
    })

    const indepAt = BASE_TIME - 10 * DAY_MS
    const retAt = BASE_TIME - 2 * DAY_MS
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER_A.tokenIdentifier,
      blueprintRevisionId,
      stableKey: 'svd-decomp',
      order: 0,
      title: 'Compute singular value decompositions',
      capability: 'Factor rectangular matrices via SVD',
      depth: 'working',
      assessmentContract: {
        version: LEARN_V2_ASSESSMENT_V2_VERSION,
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: 'Compute U, Sigma, V^T.',
        passingScorePercent: 80,
        criteria: [{ key: 'svd-factors', description: 'Derives singular values and vectors', weightPercent: 100 }],
        essentialCriterionKeys: ['svd-factors'],
      },
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER_A.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })

    if (verified) {
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        scopeKey: `scope:${String(blueprintRevisionId)}:${String(objectiveId)}`,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 2,
        independentAttainedAtUtcMs: indepAt,
        retainedAttainedAtUtcMs: retAt,
        independentBasis: [],
        retainedBasis: [],
        lastDecisionSequence: 2,
        lastVerifiedResultAtUtcMs: retAt,
        createdAt: indepAt,
        updatedAt: retAt,
      })

      const concept = await createOrUpdateConceptInTx(ctx, OWNER_A.tokenIdentifier, {
        mode: 'create',
        label: 'Singular Value Decomposition',
        canonicalDefinition: 'Factorization A = U Sigma V^T into orthogonal bases and singular values.',
        learningVoidId,
        initialCapability: {
          operation: 'Compute SVD factors of a matrix',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          criterionKeys: ['svd-factors'],
        },
        now: indepAt,
      })
      const objDoc = (await ctx.db.get(objectiveId))!
      const proposal = await proposeConceptMappingInTx(ctx, OWNER_A.tokenIdentifier, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${objectiveId}`,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        conceptId: concept.conceptId,
        capabilityId: concept.capabilityId!,
        relation: 'exact',
        coveredCriterionKeys: ['svd-factors'],
        subjectRevision: 1,
        subjectDigest: computeObjectiveSubjectDigest(objDoc),
        modelSuggestion: {
          modelVersion: 'test-model.v1',
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          inputDigest: `sha256:${'d'.repeat(64)}`,
          definitionDigest: concept.definitionDigest,
          demandDigest: concept.capabilityDemandDigest!,
          confidence: 0.96,
        },
        idempotencyKey: `propose-svd-${String(objectiveId)}`,
        now: indepAt,
      })
      await approveConceptMappingInTx(ctx, OWNER_A.tokenIdentifier, {
        mode: 'existing',
        mappingId: proposal.mappingId,
        expectedMappingRevision: proposal.mappingRevision,
        equivalenceBasis: 'Matches exact capability demand and rubric criteria',
        idempotencyKey: `approve-svd-${String(objectiveId)}`,
        now: indepAt + 1_000,
      })
    }

    if (options.startingLevel !== undefined) {
      await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: 'learn-v2.m2-daily-loop-storage.v1',
        userId: OWNER_A.tokenIdentifier,
        learningVoidId,
        lifecycle: 'active',
        priority: 'medium',
        progressionLevel: options.startingLevel,
        progressionStatus: 'in_progress',
        revision: 1,
        createdAt: BASE_TIME - 5 * DAY_MS,
        updatedAt: BASE_TIME - DAY_MS,
      })
    }

    return {
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
    }
  })
}

async function seedPhaseGExaOwnerAndScope(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  now: number,
  options: { seedExaProfile?: boolean } = {},
) {
  await seedEntitledOwner(t, identity)
  if (options.seedExaProfile !== false) {
    const monthKey = utcMonthKeyFromTimestamp(now)
    await t.mutation(internal.learnPhaseGSearch.upsertApprovedProviderProfile, {
      provider: 'web_exa_lite',
      providerAccountKey: 'exa-matrix-acct',
      profileVersion: `exa-${monthKey}-v1`,
      approvalStatus: 'approved',
      approvedBy: 'owner-operator',
      billingMode: 'paid',
      windowKind: 'utc_month',
      windowStartsAt: utcMonthStartMs(monthKey),
      windowEndsAt: utcMonthEndMs(monthKey),
      providerWindowKey: monthKey,
      maxRequestsPerWindow: 10_000,
      maxSpendMicroUsdPerWindow: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      maxChargeMicroUsdPerRequest: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
      costHeadroomMicroUsd: 0,
      maxConcurrentDispatches: 1,
      rateLimitRequests: 10,
      rateLimitWindowMs: 60_000,
      requireDispatchLease: true,
      enabled: true,
      nowMs: now,
    })
  }
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: identity.tokenIdentifier,
      name: `Phase G Folder ${identity.name}`,
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: identity.tokenIdentifier,
      folderId,
      title: 'Quantum Error Correction',
      status: 'sourcing',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: identity.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: identity.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'source_review',
      desiredDepth: 'working',
      mode: 'understand',
      sourcePolicy: 'folder_plus_web',
      sessionMinutes: 25,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    return {
      learningVoidId,
      blueprintRevisionId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
    }
  })
}

beforeEach(() => {
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-transition-matrix-secret-key')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.unstubAllEnvs()
})

describe('Guard (e) — learnM2DailyLoop Transition Matrix', () => {
  test('saveSessionWorkingState: exact replay, conflicting revision, stale revision, and monotonic regressions', async () => {
    const t = convexTest(schema, modules)
    const base = await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    const basePayload = {
      studySessionId: base.studySessionId,
      phase: 'guided_practice' as const,
      draftText: 'Page tables map virtual pages to physical frames.',
      draftRevision: 1,
      activeStudySeconds: 180,
      hintTierUsed: 1 as const,
      assistedHelpUsed: true,
      timerState: 'running' as const,
    }

    const first = await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, basePayload)
    expect(first).toMatchObject({ enabled: true, status: 'saved', workingState: { draftRevision: 1, activeStudySeconds: 180 } })

    // Exact replay deduplicates cleanly without mutating.
    const replay = await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, basePayload)
    expect(replay).toMatchObject({ enabled: true, status: 'replayed', workingState: { draftRevision: 1, activeStudySeconds: 180 } })

    // Conflicting payload on reused draftRevision: 1 fails closed.
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftText: 'Conflicting draft text at same revision 1',
    })).rejects.toThrow(/Conflicting draft revision/u)

    // Monotonic regressions on next revision all fail closed.
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftRevision: 2,
      activeStudySeconds: 120,
    })).rejects.toThrow(/Active study seconds cannot decrease/u)

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftRevision: 2,
      activeStudySeconds: 180 + 14_401,
    })).rejects.toThrow(/exceeds maximum single-save delta/u)

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftRevision: 2,
      hintTierUsed: 0,
    })).rejects.toThrow(/Hint tier cannot decrease/u)

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftRevision: 2,
      assistedHelpUsed: false,
    })).rejects.toThrow(/Assisted help usage cannot be cleared/u)

    // Valid revision 2 succeeds, then stale revision 1 fails closed.
    const rev2 = await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      ...basePayload,
      draftRevision: 2,
      activeStudySeconds: 240,
      draftText: 'Updated with TLB cache lookup explanation.',
    })
    expect(rev2).toMatchObject({ enabled: true, status: 'saved', workingState: { draftRevision: 2, activeStudySeconds: 240 } })

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, basePayload)).rejects.toThrow(/Stale draft revision/u)
  })

  test('endSessionPartially: pause transition, idempotent double-click replay, missing/conflicting/stale revision rejection', async () => {
    const t = convexTest(schema, modules)
    const base = await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: base.studySessionId,
      phase: 'guided_practice',
      draftText: 'Initial draft',
      draftRevision: 1,
      activeStudySeconds: 300,
      hintTierUsed: 1,
      assistedHelpUsed: true,
      timerState: 'running',
    })

    // Changing content without explicit draftRevision rejects fail-closed.
    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
      draftText: 'Modified without revision',
    })).rejects.toThrow(/Draft revision is required/u)

    // Reusing active draftRevision: 1 rejects fail-closed.
    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
      draftRevision: 1,
      draftText: 'Conflicting pause draft',
    })).rejects.toThrow(/Conflicting draft revision/u)

    // Valid pause advances draftRevision 1 -> 2 and preserves resumePhase.
    const paused = await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
      draftRevision: 2,
      draftText: 'Saved before break',
      activeStudySeconds: 360,
    })
    expect(paused).toMatchObject({
      enabled: true,
      resumable: true,
      workingState: {
        phase: 'paused_partial',
        resumePhase: 'guided_practice',
        draftRevision: 2,
        timerState: 'paused',
      },
    })

    // Double-click replay while already paused_partial is strictly idempotent (no revision drift).
    const doubleClick = await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
    })
    expect(doubleClick).toMatchObject({
      enabled: true,
      resumable: true,
      workingState: {
        phase: 'paused_partial',
        draftRevision: 2,
      },
    })

    // Stale revision 1 and monotonic regressions fail closed.
    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
      draftRevision: 1,
    })).rejects.toThrow(/Stale draft revision/u)

    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: base.studySessionId,
      draftRevision: 3,
      activeStudySeconds: 100,
    })).rejects.toThrow(/Active study seconds cannot decrease/u)
  })

  test('selectDailyEnergyMode: mode transitions, double-click safety, and invalid input pre-DB rejection', async () => {
    const t = convexTest(schema, modules)
    await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    const full = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'full_45',
      localDate: '2026-12-14',
      nowUtcMs: BASE_TIME,
    })
    expect(full).toMatchObject({ enabled: true, selection: { mode: 'full_45', localDate: '2026-12-14' } })

    const min15 = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'minimum_15',
      localDate: '2026-12-14',
      nowUtcMs: BASE_TIME,
    })
    expect(min15.enabled).toBe(true)
    if (!min15.enabled) throw new Error('expected enabled')
    expect(min15.dailyPlan.mode).toBe('minimum_15')
    expect(min15.dailyPlan.plannedMinutes).toBeLessThanOrEqual(15)

    // Double-clicking minimum_15 stays consistent and never duplicates profiles.
    const repeat = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'minimum_15',
      localDate: '2026-12-14',
      nowUtcMs: BASE_TIME,
    })
    expect(repeat).toMatchObject({ enabled: true, selection: { mode: 'minimum_15' } })

    const profileCount = await t.run(async ctx =>
      (await ctx.db
        .query('learnWeeklyAvailabilityProfiles')
        .withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier))
        .collect()).length,
    )
    expect(profileCount).toBe(1)

    // Invalid inputs reject fail-closed pre-DB.
    await expect(asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'standard_25',
      nowUtcMs: Number.NaN,
    })).rejects.toThrow(/finite timestamp/u)

    await expect(asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'standard_25',
      localDate: '2026-99-99',
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/YYYY-MM-DD|localDate/iu)
  })

  test('reflowCrossSubjectMissedSessions: dry-run, apply, double-click idempotent replay, and paused/fixed-assessment immutability', async () => {
    const t = convexTest(schema, modules)
    const base = await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    const { missedId, fixedAssessmentId, pausedMissedId } = await t.run(async (ctx) => {
      const mId = await ctx.db.insert('studySessions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanRevisionId: base.studyPlanRevisionId,
        primaryObjectiveId: base.objectiveId,
        scheduledStartAt: BASE_TIME - 4 * HOUR_MS,
        scheduledEndAt: BASE_TIME - 3 * HOUR_MS,
        status: 'missed',
        revision: 1,
        placementKind: 'learning',
      })
      const fixedId = await ctx.db.insert('studySessions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanRevisionId: base.studyPlanRevisionId,
        primaryObjectiveId: base.objectiveId,
        scheduledStartAt: BASE_TIME - 2 * HOUR_MS,
        scheduledEndAt: BASE_TIME - HOUR_MS,
        status: 'missed',
        revision: 1,
        schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
        placementKind: 'retained_review',
      })
      // Paused subject with a missed session — MUST NEVER be reflowed back to planned!
      const pausedVoidId = await ctx.db.insert('learningVoids', {
        userId: OWNER_A.tokenIdentifier,
        folderId: base.folderId,
        title: 'Paused Art History',
        status: 'paused',
        revision: 1,
        createdAt: BASE_TIME - 7 * DAY_MS,
        updatedAt: BASE_TIME - DAY_MS,
      })
      const pausedBpId = await ctx.db.insert('learnBlueprints', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: pausedVoidId,
        revision: 1,
        createdAt: BASE_TIME - 7 * DAY_MS,
      })
      const pausedBpRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: OWNER_A.tokenIdentifier,
        blueprintId: pausedBpId,
        learningVoidId: pausedVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'active',
        desiredDepth: 'working',
        mode: 'understand',
        sourcePolicy: 'folder_only',
        sessionMinutes: 25,
        createdAt: BASE_TIME - 7 * DAY_MS,
        updatedAt: BASE_TIME - 7 * DAY_MS,
      })
      await ctx.db.patch(pausedVoidId, { activeBlueprintRevisionId: pausedBpRevId })
      const pausedObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER_A.tokenIdentifier,
        blueprintRevisionId: pausedBpRevId,
        order: 0,
        title: 'Identify Renaissance chiaroscuro',
      })
      const pausedPlanId = await ctx.db.insert('studyPlans', {
        userId: OWNER_A.tokenIdentifier,
        learningVoidId: pausedVoidId,
        revision: 1,
        createdAt: BASE_TIME - 7 * DAY_MS,
      })
      const pausedPlanRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanId: pausedPlanId,
        learningVoidId: pausedVoidId,
        blueprintRevisionId: pausedBpRevId,
        revision: 1,
        status: 'active',
        createdAt: BASE_TIME - 7 * DAY_MS,
      })
      await ctx.db.patch(pausedPlanId, { activeRevisionId: pausedPlanRevId })
      const pMissedId = await ctx.db.insert('studySessions', {
        userId: OWNER_A.tokenIdentifier,
        studyPlanRevisionId: pausedPlanRevId,
        primaryObjectiveId: pausedObjId,
        scheduledStartAt: BASE_TIME - 5 * HOUR_MS,
        scheduledEndAt: BASE_TIME - 4 * HOUR_MS,
        status: 'missed',
        revision: 1,
        placementKind: 'learning',
      })
      return { missedId: mId, fixedAssessmentId: fixedId, pausedMissedId: pMissedId }
    })

    // 1. Dry-run (`apply: false`) leaves DB completely unchanged.
    const dryRun = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: false,
    })
    expect(dryRun.enabled).toBe(true)
    if (!dryRun.enabled) throw new Error('expected enabled')
    expect(dryRun.applied).toBe(false)
    expect(dryRun.result.reflowedSessions).toHaveLength(1)
    expect((await t.run(ctx => ctx.db.get(missedId)))?.status).toBe('missed')

    // 2. Real apply reschedules ONLY the active subject's non-fixed missed session.
    const applied = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    expect(applied.enabled).toBe(true)
    if (!applied.enabled) throw new Error('expected enabled')
    expect(applied.applied).toBe(true)
    expect(applied.result.reflowedSessions).toHaveLength(1)

    const [afterMissed, afterFixed, afterPaused] = await t.run(ctx => Promise.all([
      ctx.db.get(missedId),
      ctx.db.get(fixedAssessmentId),
      ctx.db.get(pausedMissedId),
    ]))
    expect(afterMissed?.status).toBe('planned')
    expect(afterMissed?.revision).toBe(2)
    expect(afterFixed?.status).toBe('missed')
    expect(afterPaused?.status).toBe('missed')

    // 3. Immediate double-click replay is an idempotent no-op (zero extra revision bumps).
    const replay = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    expect(replay.enabled).toBe(true)
    if (!replay.enabled) throw new Error('expected enabled')
    expect(replay.result.reflowedSessions).toHaveLength(0)
    expect((await t.run(ctx => ctx.db.get(missedId)))?.revision).toBe(2)
  })

  test('updateMisconceptionStatus: full lifecycle transitions, normalization deduplication, and invalid tag rejection', async () => {
    const t = convexTest(schema, modules)
    const base = await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    const step1 = await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: '  TLB   Miss-Confusion ',
      objectiveId: base.objectiveId,
      status: 'active',
      learnerNote: 'Confused TLB miss with page fault.',
    })
    expect(step1).toMatchObject({
      enabled: true,
      resolution: { tag: 'TLB Miss-Confusion', status: 'active', resolvedAt: null, revision: 1 },
    })

    // Case/whitespace variant resolves to the exact same resolutionKey (no duplicate rows).
    const step2 = await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'tlb miss-confusion',
      objectiveId: base.objectiveId,
      status: 'improving',
    })
    expect(step2).toMatchObject({
      enabled: true,
      resolution: { status: 'improving', resolvedAt: null, revision: 2 },
    })

    const step3 = await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'TLB Miss-Confusion',
      objectiveId: base.objectiveId,
      status: 'resolved',
    })
    expect(step3.enabled).toBe(true)
    if (!step3.enabled) throw new Error('expected enabled')
    expect(step3.resolution.status).toBe('resolved')
    expect(step3.resolution.resolvedAt).toEqual(expect.any(Number))
    expect(step3.resolution.revision).toBe(3)

    // Reopening from resolved -> active clears resolvedAt and bumps revision to 4.
    const step4 = await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'TLB Miss-Confusion',
      objectiveId: base.objectiveId,
      status: 'active',
    })
    expect(step4).toMatchObject({
      enabled: true,
      resolution: { status: 'active', resolvedAt: null, revision: 4 },
    })

    const rowCount = await t.run(async ctx =>
      (await ctx.db
        .query('learnMisconceptionResolutions')
        .withIndex('by_userId', q => q.eq('userId', OWNER_A.tokenIdentifier))
        .collect()).length,
    )
    expect(rowCount).toBe(1)

    await expect(asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: '<script>alert(1)</script>',
      status: 'active',
    })).rejects.toThrow(/safe identifier/u)
  })
})

describe('Guard (e) — learnM2Tutor Hint Ladder, Optimistic Cycle, & Fresh Problem Matrix', () => {
  test('progressive hint ladder monotonicity, skip rejection, replay without regression, stale expectedAttemptCycle, and fresh-problem double-click guard', async () => {
    const t = convexTest(schema, modules)
    const base = await seedDailyLoopFixture(t)
    const asA = t.withIdentity(OWNER_A)

    // 1. Fresh independent problem BEFORE any assisted help rejects fail-closed!
    await expect(asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: base.studySessionId,
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/prior assisted help|not contaminated/iu)

    // 2. Invalid action routing and missing/extra requestedHintTier reject pre-DB.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'fresh_independent_problem',
      provenanceTier: 'T0',
      tutorResponse: 'Should not bypass requestFreshIndependentProblem',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/Use requestFreshIndependentProblem/u)

    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'progressive_hint',
      provenanceTier: 'T0',
      tutorResponse: 'Missing requestedHintTier',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/requestedHintTier is required/u)

    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'explain_simpler',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Extra requestedHintTier',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/requestedHintTier is only allowed/u)

    // 3. Skipping hint tiers (0 -> 2, 0 -> 3, 0 -> 4) rejects fail-closed!
    for (const skippedTier of [2, 3, 4] as const) {
      await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: base.studySessionId,
        action: 'progressive_hint',
        requestedHintTier: skippedTier,
        expectedAttemptCycle: 1,
        provenanceTier: 'T0',
        tutorResponse: `Skipped to H${skippedTier}`,
        pinnedSourceSnapshotIds: [base.sourceSnapshotId],
      })).rejects.toThrow(/Cannot skip/u)
    }

    // 4. Valid H1 -> H2 -> H3 progression works and contaminates the attempt.
    for (const tier of [1, 2, 3] as const) {
      const res = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: base.studySessionId,
        action: 'progressive_hint',
        requestedHintTier: tier,
        expectedAttemptCycle: 1,
        provenanceTier: 'T0',
        tutorResponse: `Valid hint tier ${tier}.`,
        pinnedSourceSnapshotIds: [base.sourceSnapshotId],
        citedSourceSnapshotIds: [base.sourceSnapshotId],
      })
      expect(res).toMatchObject({
        enabled: true,
        state: {
          attemptCycle: 1,
          currentHintTier: tier,
          assistedAttemptContaminated: true,
          freshProblemEligible: true,
        },
      })
    }

    // 5. Re-viewing unlocked H2 while at H3 succeeds WITHOUT regressing currentHintTierAfter (stays 3).
    const reviewH2 = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 2,
      expectedAttemptCycle: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Reviewing strategy hint H2.',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })
    expect(reviewH2).toMatchObject({
      enabled: true,
      turn: { hintTierDisclosed: 2, currentHintTierAfter: 3 },
      state: { currentHintTier: 3, attemptCycle: 1 },
    })

    // 6. requestFreshIndependentProblem resets hint tier to 0 and increments cycle 1 -> 2.
    const fresh = await asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: base.studySessionId,
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })
    expect(fresh).toMatchObject({
      enabled: true,
      previousAttemptCycle: 1,
      attemptCycle: 2,
      currentHintTier: 0,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
    })

    // 7. Immediate double-click on requestFreshIndependentProblem rejects fail-closed (no cycle 3 jump!).
    await expect(asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: base.studySessionId,
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/prior assisted help|not contaminated/iu)

    // 8. Stale expectedAttemptCycle: 1 rejects fail-closed after cycle advanced to 2!
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'explain_simpler',
      expectedAttemptCycle: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Stale cycle turn',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/Stale tutor attempt cycle/u)

    // 9. Sealed assessment lock blocks tutor interactions fail-closed.
    await t.run(async (ctx) => {
      await ctx.db.patch(base.studySessionId, { assessmentPurpose: 'retained_transfer' })
    })
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: base.studySessionId,
      action: 'explain_simpler',
      expectedAttemptCycle: 2,
      provenanceTier: 'T0',
      tutorResponse: 'Should fail on sealed assessment',
      pinnedSourceSnapshotIds: [base.sourceSnapshotId],
    })).rejects.toThrow(/locked or held-out assessment/iu)
  })
})

describe('Guard (e) — learnM2ExpandingMaps Maintenance, Advance, Fork-Replay & Concurrency Matrix', () => {
  test('moveMissionToMaintenance: ineligible rejection, expectedProfileRevision conflict, valid transition, stale retry rejection', async () => {
    const t = convexTest(schema, modules)
    const ineligible = await seedCompletedExpandingMission(t, { voidStatus: 'active', verified: false })
    const asA = t.withIdentity(OWNER_A)

    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: ineligible.learningVoidId,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/not eligible to move to maintenance/iu)

    const eligible = await seedCompletedExpandingMission(t, { voidStatus: 'completed', verified: true })

    // Wrong expectedProfileRevision (1 when no profile row exists yet -> revision 0) rejects!
    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: eligible.learningVoidId,
      expectedProfileRevision: 1,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/Optimistic portfolio profile revision conflict/u)

    const moved = await asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: eligible.learningVoidId,
      expectedProfileRevision: 0,
      maintenanceCadenceDays: 14,
      nowUtcMs: BASE_TIME,
    })
    expect(moved).toMatchObject({
      enabled: true,
      profile: { lifecycle: 'maintenance', progressionStatus: 'maintenance', maintenanceCadenceDays: 14, revision: 1 },
    })

    // Stale retry with expectedProfileRevision: 0 rejects fail-closed!
    await expect(asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: eligible.learningVoidId,
      expectedProfileRevision: 0,
      maintenanceCadenceDays: 21,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/Optimistic portfolio profile revision conflict/u)

    // Matching expectedProfileRevision: 1 updates cadence cleanly to revision 2.
    const updated = await asA.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, {
      learningVoidId: eligible.learningVoidId,
      expectedProfileRevision: 1,
      maintenanceCadenceDays: 21,
      nowUtcMs: BASE_TIME,
    })
    expect(updated).toMatchObject({
      enabled: true,
      profile: { lifecycle: 'maintenance', maintenanceCadenceDays: 21, revision: 2 },
    })
  })

  test('advanceMissionToNextLevel: max-level & revision guards, idempotency replay, conflicting payload rejection, double-click dedupe, and advance -> forkBlueprintDraft -> replay', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(OWNER_A)

    // Max progression level (20) rejects fail-closed.
    const maxLevel = await seedCompletedExpandingMission(t, { voidStatus: 'completed', verified: true, startingLevel: 20 })
    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: maxLevel.learningVoidId,
      idempotencyKey: 'advance-max-level',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 1,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/maximum progression level|not eligible to advance/iu)

    const eligible = await seedCompletedExpandingMission(t, { voidStatus: 'completed', verified: true })

    // Optimistic revision mismatch before advance rejects fail-closed.
    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-wrong-rev',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 5,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/Optimistic portfolio profile revision conflict/u)

    // 1. Fresh advance succeeds (`replayed: false`).
    const advanced = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-key-1',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(advanced.enabled).toBe(true)
    if (!advanced.enabled) throw new Error('expected enabled')
    expect(advanced.replayed).toBe(false)
    expect(advanced.childBlueprintRevisionId).not.toBeNull()

    // 2. Exact replay with same idempotencyKey returns `replayed: true` and exact same child void.
    const exactReplay = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-key-1',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(exactReplay).toMatchObject({
      enabled: true,
      replayed: true,
      childLearningVoidId: advanced.childLearningVoidId,
      childBlueprintRevisionId: advanced.childBlueprintRevisionId,
    })

    // 3. Conflicting payload on reused idempotencyKey rejects fail-closed!
    await expect(asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-key-1',
      parentLifecycleAfterAdvance: 'archived',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })).rejects.toThrow(/Idempotency key already used with different advanceMissionToNextLevel parameters/u)

    // 4. Real `advance -> forkBlueprintDraft -> replay` lifecycle!
    const forked = await asA.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: advanced.childBlueprintRevisionId!,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'fork-child-draft-rev3',
    })
    expect(forked._id).not.toBe(advanced.childBlueprintRevisionId)
    expect(forked.revision).toBe(3)

    // Replay with original key AND double-click with a brand new key BOTH resolve the forked Rev 3 draft!
    const replayAfterFork = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-key-1',
      parentLifecycleAfterAdvance: 'maintenance',
      expectedProfileRevision: 0,
      nowUtcMs: BASE_TIME,
    })
    expect(replayAfterFork).toMatchObject({
      enabled: true,
      replayed: true,
      childLearningVoidId: advanced.childLearningVoidId,
      childBlueprintRevisionId: forked._id,
    })

    const doubleClickNewKey = await asA.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
      learningVoidId: eligible.learningVoidId,
      idempotencyKey: 'advance-key-double-click-2',
      parentLifecycleAfterAdvance: 'maintenance',
      nowUtcMs: BASE_TIME + 500,
    })
    expect(doubleClickNewKey).toMatchObject({
      enabled: true,
      replayed: true,
      childLearningVoidId: advanced.childLearningVoidId,
      childBlueprintRevisionId: forked._id,
    })

    // Confirm zero duplicate Level N+1 voids were created for this parent!
    const childProfiles = await t.run(ctx =>
      ctx.db
        .query('learnSubjectPortfolioProfiles')
        .withIndex('by_userId_and_parentLearningVoidId', q =>
          q.eq('userId', OWNER_A.tokenIdentifier).eq('parentLearningVoidId', eligible.learningVoidId))
        .collect(),
    )
    expect(childProfiles).toHaveLength(1)
  })
})

describe('Guard (e) — Phase G Exa $25/mo Reservation Ceiling & Lease Transition Fail-Closed Matrix', () => {
  test('enforces $25/mo ceiling under concurrent competition, idempotency conflict, single-use permit, exclusive dispatch lease, post-dispatch cancel denial, and idempotent settlement', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 10, 14, 0, 0)
    const monthKey = utcMonthKeyFromTimestamp(now)

    const scopeA = await seedPhaseGExaOwnerAndScope(t, OWNER_A, now, { seedExaProfile: true })
    const scopeB = await seedPhaseGExaOwnerAndScope(t, OWNER_B, now, { seedExaProfile: false })

    // Pre-fill month ledger so ONLY 4,000 micro-USD (1 Exa call) remains under $25.00!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: monthKey,
        ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD - PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    })

    // 1. Concurrent competing reservations for the final $0.004 admit AT MOST ONE.
    const [resA, resB] = await Promise.all([
      t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        ...scopeA,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('1001'),
        requestFingerprint: hexHash('2001'),
        queryFingerprint: keyedFingerprint('3001'),
        nowMs: now,
      }),
      t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
        tokenIdentifier: OWNER_B.tokenIdentifier,
        ...scopeB,
        provider: 'web_exa_lite',
        idempotencyKeyHash: hexHash('1002'),
        requestFingerprint: hexHash('2002'),
        queryFingerprint: keyedFingerprint('3002'),
        nowMs: now,
      }),
    ]) as Array<{
      kind: string
      reason?: string
      reservationId?: Id<'phaseGSearchReservations'>
      permitToken?: string
      revision?: number
      fallbackTier?: string
    }>

    const admitted = [resA, resB].find(r => r.kind === 'admitted')!
    const denied = [resA, resB].find(r => r.kind === 'denied')!
    expect(admitted).toBeDefined()
    expect(denied).toMatchObject({
      kind: 'denied',
      reason: 'monthly_budget_exhausted',
      fallbackTier: 'T2',
    })

    const winnerOwner = resA.kind === 'admitted' ? OWNER_A : OWNER_B
    const winnerScope = resA.kind === 'admitted' ? scopeA : scopeB
    const winnerIdemHash = resA.kind === 'admitted' ? hexHash('1001') : hexHash('1002')
    const winnerReqFp = resA.kind === 'admitted' ? hexHash('2001') : hexHash('2002')
    const winnerQueryFp = resA.kind === 'admitted' ? keyedFingerprint('3001') : keyedFingerprint('3002')

    // 2. Reusing the same idempotencyKeyHash with a DIFFERENT requestFingerprint fails closed!
    await expect(t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      ...winnerScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: winnerIdemHash,
      requestFingerprint: hexHash('9999'),
      queryFingerprint: winnerQueryFp,
      nowMs: now + 50,
    })).rejects.toThrow(/idempotency|different request/iu)

    // Exact idempotency replay does NOT double-reserve budget.
    const idemReplay = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      ...winnerScope,
      provider: 'web_exa_lite',
      idempotencyKeyHash: winnerIdemHash,
      requestFingerprint: winnerReqFp,
      queryFingerprint: winnerQueryFp,
      nowMs: now + 60,
    }) as Record<string, unknown>
    expect(idemReplay.reservationId).toBe(admitted.reservationId)

    // 3. Wrong permit token on markPermitDispatched fails closed.
    await expect(t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: 'wrong-permit-token-value',
      expectedRevision: admitted.revision!,
      nowMs: now + 100,
    })).rejects.toThrow(/permit/iu)

    // 4. First valid dispatch acquires exclusive lease; replaying permit returns already_dispatched.
    const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      expectedRevision: admitted.revision!,
      nowMs: now + 120,
    }) as Record<string, unknown>
    expect(dispatched).toMatchObject({ kind: 'dispatched', heldMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD })

    const replayDispatch = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      expectedRevision: admitted.revision!,
      nowMs: now + 150,
    }) as Record<string, unknown>
    expect(replayDispatch).toMatchObject({ kind: 'already_dispatched' })

    // 5. Attempting to cancel an already-dispatched reservation MUST fail closed (never release budget!).
    await expect(t.mutation(internal.learnPhaseGSearch.cancelUndispatchedReservation, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      reasonCode: 'late_cancel_attempt',
      nowMs: now + 180,
    })).rejects.toThrow(/Dispatched or ambiguous reservation cannot be cancelled/u)

    // 6. Settling reservation consumes the 4,000 micro-USD hold; duplicate settlement is idempotent; conflicting settlement rejects!
    const settled = await t.mutation(internal.learnPhaseGSearch.settleReservation, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      settlementIdempotencyKey: 'matrix-settle-1',
      outcome: 'charged',
      actualChargeMicroUsd: 3_500,
      resultCount: 3,
      nowMs: now + 300,
    }) as Record<string, unknown>
    expect(settled).toMatchObject({
      kind: 'settled',
      status: 'settled_charged',
      heldMicroUsd: 0,
      settledMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
    })

    const replaySettle = await t.mutation(internal.learnPhaseGSearch.settleReservation, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      settlementIdempotencyKey: 'matrix-settle-1',
      outcome: 'charged',
      actualChargeMicroUsd: 3_500,
      nowMs: now + 350,
    }) as Record<string, unknown>
    expect(replaySettle).toMatchObject({ kind: 'replayed', settledMicroUsd: PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD })

    await expect(t.mutation(internal.learnPhaseGSearch.settleReservation, {
      tokenIdentifier: winnerOwner.tokenIdentifier,
      reservationId: admitted.reservationId!,
      permitToken: admitted.permitToken!,
      settlementIdempotencyKey: 'matrix-settle-1',
      outcome: 'definitive_no_charge',
      nowMs: now + 400,
    })).rejects.toThrow(/different outcome/u)

    // 7. After hitting exact $25.00 ceiling, any further Exa reservation is denied with zero runaway spend!
    const postCeiling = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('5555'),
      requestFingerprint: hexHash('6666'),
      queryFingerprint: keyedFingerprint('7777'),
      nowMs: now + 500,
    }) as Record<string, unknown>
    expect(postCeiling).toMatchObject({
      kind: 'denied',
      reason: 'monthly_budget_exhausted',
      fallbackTier: 'T2',
    })

    const ledger = await t.query(internal.learnPhaseGSearch.getBudgetLedgerStatus, {
      productMonthKey: monthKey,
    }) as Record<string, unknown>
    expect(ledger).toMatchObject({
      ceilingMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      reservedMicroUsd: 0,
      consumedMicroUsd: PHASE_G_MONTHLY_BUDGET_MICRO_USD,
      availableMicroUsd: 0,
    })
  })

  test('enforces exclusive dispatch lease contention (maxConcurrentDispatches: 1) before ceiling is exhausted', async () => {
    const t = convexTest(schema, modules)
    const now = Date.UTC(2026, 11, 11, 10, 0, 0)
    const scopeA = await seedPhaseGExaOwnerAndScope(t, OWNER_A, now, { seedExaProfile: true })
    const scopeB = await seedPhaseGExaOwnerAndScope(t, OWNER_B, now, { seedExaProfile: false })

    const first = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      ...scopeA,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('aa01'),
      requestFingerprint: hexHash('bb01'),
      queryFingerprint: keyedFingerprint('cc01'),
      nowMs: now,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(first.kind).toBe('admitted')

    // Acquire active dispatch lease on first reservation.
    const dispatched = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      reservationId: first.reservationId,
      permitToken: first.permitToken,
      expectedRevision: first.revision,
      nowMs: now + 50,
    }) as Record<string, unknown>
    expect(dispatched.kind).toBe('dispatched')

    // Second reservation reserves a permit, then attempting to dispatch while the first
    // holds the exclusive dispatch lease MUST fail closed with `dispatch_lease_busy` and
    // atomically release the second undispatched hold (zero concurrent paid egress!).
    const second = await t.mutation(internal.learnPhaseGSearch.reserveAndSealDispatchPermit, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      ...scopeB,
      provider: 'web_exa_lite',
      idempotencyKeyHash: hexHash('aa02'),
      requestFingerprint: hexHash('bb02'),
      queryFingerprint: keyedFingerprint('cc02'),
      nowMs: now + 100,
    }) as { kind: string, reservationId: Id<'phaseGSearchReservations'>, permitToken: string, revision: number }
    expect(second.kind).toBe('admitted')

    const secondDispatch = await t.mutation(internal.learnPhaseGSearch.markPermitDispatched, {
      tokenIdentifier: OWNER_B.tokenIdentifier,
      reservationId: second.reservationId,
      permitToken: second.permitToken,
      expectedRevision: second.revision,
      nowMs: now + 150,
    }) as Record<string, unknown>
    expect(secondDispatch).toMatchObject({
      kind: 'denied',
      reason: 'dispatch_lease_busy',
      fallbackTier: 'T2',
    })

    // Verify the denied second reservation's 4,000 micro-USD hold was released cleanly (only 4,000 remains held).
    const statusAfterBusy = await t.query(internal.learnPhaseGSearch.getBudgetLedgerStatus, {
      productMonthKey: utcMonthKeyFromTimestamp(now),
    }) as Record<string, unknown>
    expect(statusAfterBusy.reservedMicroUsd).toBe(PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD)
  })
})
