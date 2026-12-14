// @vitest-environment node
/// <reference types="vite/client" />
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_V2_LEARNER_MODEL_VERSION } from '../shared/learn-v2-learner-model'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import {
  auditAllLearnM2BoundedScansOnDisk,
  auditLearnM2BoundedScansInSource,
  runBoundedScanBoundaryMatrix,
  seedBoundaryRows,
} from '../tests/fixtures/learn-bounded-scan-guard'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  approveConceptMappingInTx,
  createOrUpdateConceptInTx,
  proposeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { computeObjectiveSubjectDigest } from './lib/learnConceptLineage'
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
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

const OWNER = {
  tokenIdentifier: 'https://m2-bounded-scan.example|owner-a',
  name: 'Boundary Tester',
  email: 'boundary.tester@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 12, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

async function seedEntitledOwner(t: TestConvex<typeof schema>) {
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier))
      .unique()
    if (!existing) {
      await ctx.db.insert('users', {
        tokenIdentifier: OWNER.tokenIdentifier,
        name: OWNER.name,
        email: OWNER.email,
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
    }
  })
}

async function seedDailyLoopBase(t: TestConvex<typeof schema>) {
  await seedEntitledOwner(t)
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Bounded Scan Folder',
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Distributed Systems',
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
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
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Explain Raft leader election',
      depth: 'working',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      status: 'active',
      createdAt: BASE_TIME - 7 * DAY_MS,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    return {
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
    }
  })
}

async function seedTutorBase(t: TestConvex<typeof schema>) {
  const base = await seedDailyLoopBase(t)
  return await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId: base.folderId,
      filename: 'raft-notes.txt',
      status: 'success',
      fileSize: 256,
      sourceType: 'file',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'raft.r1',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: base.learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'Raft Paper Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      learningVoidId: base.learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'raft.r1',
      createdAt: BASE_TIME - 5 * DAY_MS,
      updatedAt: BASE_TIME - 5 * DAY_MS,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId: base.objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId: base.studyPlanRevisionId,
      primaryObjectiveId: base.objectiveId,
      scheduledStartAt: BASE_TIME + HOUR_MS,
      scheduledEndAt: BASE_TIME + HOUR_MS + 30 * 60_000,
      status: 'ready',
      revision: 1,
      placementKind: 'learning',
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId,
      revision: 1,
      status: 'ready',
      publicSourceSnapshotIds: [sourceSnapshotId],
      createdAt: BASE_TIME - HOUR_MS,
    })
    await ctx.db.patch(studySessionId, { startedSessionContentId: sessionContentId })

    return {
      ...base,
      documentId,
      sourceIdentityId,
      sourceSnapshotId,
      studySessionId,
      sessionContentId,
    }
  })
}

async function seedExpandingMissionBase(
  t: TestConvex<typeof schema>,
  options: {
    objectiveCount?: number
    withExactMappingOnFirst?: boolean
  } = {},
) {
  await seedEntitledOwner(t)
  const objectiveCount = options.objectiveCount ?? 1
  const withExactMapping = options.withExactMappingOnFirst ?? true

  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Expanding Boundary Folder',
      documentCount: 1,
    })
    const storageId = await ctx.storage.store(new Blob(['bounded scan source']))
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'boundary.pdf',
      fileId: storageId,
      fileSize: 64,
      mimeType: 'application/pdf',
      status: 'success',
      contentHash: 'b'.repeat(64),
      sourceRevision: 'doc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Probability Theory',
      status: 'completed',
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - DAY_MS,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME - 14 * DAY_MS,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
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
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'Probability Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'b'.repeat(64),
      sourceRevision: 'doc.r1',
      createdAt: BASE_TIME - 14 * DAY_MS,
      updatedAt: BASE_TIME - 14 * DAY_MS,
    })

    const indepAt = BASE_TIME - 10 * DAY_MS
    const retAt = BASE_TIME - 2 * DAY_MS
    const objectiveIds: Id<'learnObjectives'>[] = []

    for (let index = 0; index < objectiveCount; index++) {
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId,
        stableKey: `prob-obj-${index}`,
        order: index,
        title: `Compute conditional probability ${index}`,
        capability: `Apply Bayes rule step ${index}`,
        depth: 'working',
        assessmentContract: {
          version: LEARN_V2_ASSESSMENT_V2_VERSION,
          kind: 'bounded_rubric',
          responseFormat: 'short_text',
          instructions: 'Show Bayes formula steps.',
          passingScorePercent: 80,
          criteria: [{ key: 'bayes-rule', description: 'Applies Bayes theorem accurately', weightPercent: 100 }],
          essentialCriterionKeys: ['bayes-rule'],
        },
      })
      objectiveIds.push(objectiveId)

      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId,
        sourceSnapshotId,
        coverage: 'strong',
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId: OWNER.tokenIdentifier,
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
    }

    let conceptId: Id<'learnConcepts'> | null = null
    let capabilityId: Id<'learnConceptCapabilities'> | null = null
    let mappingId: Id<'learnConceptMappings'> | null = null
    let demandDigest: string | null = null
    let subjectDigest: string | null = null

    if (withExactMapping && objectiveIds[0]) {
      const firstObjId = objectiveIds[0]
      const concept = await createOrUpdateConceptInTx(ctx, OWNER.tokenIdentifier, {
        mode: 'create',
        label: 'Bayes Conditional Inference',
        canonicalDefinition: 'Updating prior probabilities with conditional likelihoods.',
        learningVoidId,
        initialCapability: {
          operation: 'Compute posterior probability using Bayes theorem',
          depth: 'working',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
          assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          criterionKeys: ['bayes-rule'],
        },
        now: indepAt,
      })
      conceptId = concept.conceptId
      capabilityId = concept.capabilityId!
      const capDoc = (await ctx.db.get(capabilityId))!
      demandDigest = capDoc.demandDigest
      const objDoc = (await ctx.db.get(firstObjId))!
      subjectDigest = computeObjectiveSubjectDigest(objDoc)

      const proposal = await proposeConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${firstObjId}`,
        learningVoidId,
        blueprintRevisionId,
        objectiveId: firstObjId,
        conceptId,
        capabilityId,
        relation: 'exact',
        coveredCriterionKeys: ['bayes-rule'],
        subjectRevision: 1,
        subjectDigest,
        modelSuggestion: {
          modelVersion: 'test-model.v1',
          policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
          inputDigest: `sha256:${'a'.repeat(64)}`,
          definitionDigest: concept.definitionDigest,
          demandDigest: concept.capabilityDemandDigest!,
          confidence: 0.96,
        },
        idempotencyKey: `propose-map-${String(firstObjId)}`,
        now: indepAt,
      })
      await approveConceptMappingInTx(ctx, OWNER.tokenIdentifier, {
        mode: 'existing',
        mappingId: proposal.mappingId,
        expectedMappingRevision: proposal.mappingRevision,
        equivalenceBasis: 'Matches exact capability demand and rubric criteria',
        idempotencyKey: `approve-map-${String(firstObjId)}`,
        now: indepAt + 1_000,
      })
      mappingId = proposal.mappingId
    }

    return {
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      sourceSnapshotId,
      objectiveIds,
      conceptId,
      capabilityId,
      mappingId,
      demandDigest,
      subjectDigest,
    }
  })
}

beforeEach(() => {
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.unstubAllEnvs()
})

describe('Guard (d) — AST zero-.collect() invariant across convex/learnM2*.ts', () => {
  test('zero .collect() calls exist on user-growable tables in any production convex/learnM2*.ts file', () => {
    const report = auditAllLearnM2BoundedScansOnDisk(REPO_ROOT)

    expect(report.filesScanned).toEqual([
      'convex/learnM2DailyLoop.ts',
      'convex/learnM2ExpandingMaps.ts',
      'convex/learnM2Exports.ts',
      'convex/learnM2Tutor.ts',
    ])
    expect(report.collectViolations).toEqual([])

    // Verify every M2 module uses bounded `.take(... + 1)` overflow sentinels on critical scans.
    const plusOneByFile = new Map<string, number>()
    for (const site of report.takeSites) {
      if (site.hasPlusOneSentinel) {
        plusOneByFile.set(site.file, (plusOneByFile.get(site.file) ?? 0) + 1)
      }
    }
    expect(plusOneByFile.get('convex/learnM2DailyLoop.ts') ?? 0).toBeGreaterThanOrEqual(3)
    expect(plusOneByFile.get('convex/learnM2Tutor.ts') ?? 0).toBeGreaterThanOrEqual(7)
    expect(plusOneByFile.get('convex/learnM2Exports.ts') ?? 0).toBeGreaterThanOrEqual(8)
    expect(plusOneByFile.get('convex/learnM2ExpandingMaps.ts') ?? 0).toBeGreaterThanOrEqual(11)
  })

  test('AST detector fails loudly when a synthetic .collect() call is introduced on a Convex query', () => {
    const synthetic = `
      export async function badScan(ctx: any, userId: string) {
        return await ctx.db
          .query('learnSessionTutorTurns')
          .withIndex('by_userId', (q: any) => q.eq('userId', userId))
          .collect()
      }
    `
    const report = auditLearnM2BoundedScansInSource('convex/learnM2Synthetic.ts', synthetic)
    expect(report.collectViolations).toHaveLength(1)
    expect(report.collectViolations[0]).toMatchObject({
      file: 'convex/learnM2Synthetic.ts',
      table: 'learnSessionTutorTurns',
    })
  })
})

describe('Guard (d) — learnM2DailyLoop N-1 / N / N+1 bounded-scan overflow matrix', () => {
  test('MAX_SESSIONS_SCAN (256) on computeCrossSubjectTimetable & reflowCrossSubjectMissedSessions fails closed at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 256,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedDailyLoopBase(t)
        const asOwner = t.withIdentity(OWNER)

        const missedSessionId = await t.run(async (ctx) => {
          // Give generous weekly budget & wide daily windows so 255/256 1-minute planned
          // sessions fit comfortably within capacity while still exercising the exact
          // `MAX_SESSIONS_SCAN = 256` `.take(257)` slice boundary.
          await ctx.db.insert('learnWeeklyAvailabilityProfiles', {
            storageVersion: 'learn-v2.m2-daily-loop-storage.v1',
            userId: OWNER.tokenIdentifier,
            timezone: 'UTC',
            weeklyMinutesCap: 2400,
            minRestMinutes: 10,
            dailyWindows: [
              { weekday: 1, start: '18:00', end: '22:00' },
              { weekday: 2, start: '18:00', end: '22:00' },
              { weekday: 3, start: '18:00', end: '22:00' },
              { weekday: 4, start: '18:00', end: '22:00' },
              { weekday: 5, start: '18:00', end: '22:00' },
            ],
            revision: 1,
            createdAt: BASE_TIME - DAY_MS,
            updatedAt: BASE_TIME - DAY_MS,
          })
          // Place the `count` planned sessions in the early-morning window (01:00..06:00 UTC)
          // so they are scanned by `blockingWindowSlices` without colliding with evening reflow slots.
          const earlyMorningBase = Date.UTC(2026, 11, 15, 1, 0, 0)
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('studySessions', {
              userId: OWNER.tokenIdentifier,
              studyPlanRevisionId: base.studyPlanRevisionId,
              primaryObjectiveId: base.objectiveId,
              scheduledStartAt: earlyMorningBase + index * 60_000,
              scheduledEndAt: earlyMorningBase + (index + 1) * 60_000,
              effectiveDurationMinutes: 1,
              status: 'planned',
              revision: 1,
              placementKind: 'learning',
            })
          })
          return await ctx.db.insert('studySessions', {
            userId: OWNER.tokenIdentifier,
            studyPlanRevisionId: base.studyPlanRevisionId,
            primaryObjectiveId: base.objectiveId,
            scheduledStartAt: BASE_TIME - 2 * HOUR_MS,
            scheduledEndAt: BASE_TIME - HOUR_MS,
            effectiveDurationMinutes: 25,
            status: 'missed',
            revision: 1,
            placementKind: 'learning',
          })
        })

        const timetable = await asOwner.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
          nowUtcMs: BASE_TIME,
          horizonDays: 7,
        })
        const reflow = await asOwner.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
          nowUtcMs: BASE_TIME,
          horizonDays: 7,
          apply: true,
        })
        const missedAfter = await t.run(ctx => ctx.db.get(missedSessionId))
        return { timetable, reflow, missedAfter }
      },
      assertWithinCap: ({ timetable, reflow, missedAfter }) => {
        expect(timetable.enabled).toBe(true)
        if (!timetable.enabled) throw new Error('expected enabled')
        expect(timetable.inventoryTruncated).toBe(false)
        expect(reflow.enabled).toBe(true)
        if (!reflow.enabled) throw new Error('expected enabled')
        expect(reflow.inventoryTruncated).toBe(false)
        expect(reflow.applied).toBe(true)
        expect(missedAfter?.status).toBe('planned')
      },
      assertOverflow: ({ timetable, reflow, missedAfter }) => {
        expect(timetable.enabled).toBe(true)
        if (!timetable.enabled) throw new Error('expected enabled')
        expect(timetable.inventoryTruncated).toBe(true)
        expect(reflow.enabled).toBe(true)
        if (!reflow.enabled) throw new Error('expected enabled')
        expect(reflow.inventoryTruncated).toBe(true)
        // Fail-closed: MUST NOT write/reflow when session inventory overflows the scan cap!
        expect(reflow.applied).toBe(false)
        expect(missedAfter?.status).toBe('missed')
      },
    })
  })

  test('MAX_SESSIONS_SCAN (256) on getWeeklyReviewSummary working-state scan flags inventoryTruncated at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 256,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedDailyLoopBase(t)
        const asOwner = t.withIdentity(OWNER)

        await t.run(async (ctx) => {
          await seedBoundaryRows(count, async (index) => {
            const sessionId = await ctx.db.insert('studySessions', {
              userId: OWNER.tokenIdentifier,
              studyPlanRevisionId: base.studyPlanRevisionId,
              primaryObjectiveId: base.objectiveId,
              scheduledStartAt: BASE_TIME - 10 * DAY_MS - index * 60_000,
              status: 'cancelled',
              revision: 1,
            })
            await ctx.db.insert('learnSessionWorkingState', {
              storageVersion: 'learn-v2.m2-daily-loop-storage.v1',
              userId: OWNER.tokenIdentifier,
              studySessionId: sessionId,
              learningVoidId: base.learningVoidId,
              phase: 'paused_partial',
              resumePhase: 'orient',
              draftText: `draft-${index}`,
              draftRevision: 1,
              activeStudySeconds: 300,
              activeStudyMinutes: 5,
              hintTierUsed: 0,
              assistedHelpUsed: false,
              timerState: 'paused',
              lastSavedAt: BASE_TIME - HOUR_MS + index * 1_000,
              createdAt: BASE_TIME - HOUR_MS,
              updatedAt: BASE_TIME - HOUR_MS,
            })
          })
        })

        return await asOwner.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {
          nowUtcMs: BASE_TIME,
        })
      },
      assertWithinCap: (summary) => {
        expect(summary.enabled).toBe(true)
        if (!summary.enabled) throw new Error('expected enabled')
        expect(summary.summary.inventoryTruncated).toBe(false)
      },
      assertOverflow: (summary) => {
        expect(summary.enabled).toBe(true)
        if (!summary.enabled) throw new Error('expected enabled')
        expect(summary.summary.inventoryTruncated).toBe(true)
      },
    })
  })
})

describe('Guard (d) — learnM2Tutor N-1 / N / N+1 bounded-scan overflow matrix', () => {
  test('MAX_ASSESSMENT_OPPORTUNITIES_SCAN (8) fails closed into sealedAssessmentLocked at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 8,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedTutorBase(t)
        const asOwner = t.withIdentity(OWNER)

        await t.run(async (ctx) => {
          const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
          const templateOpp = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
          const { _id, _creationTime, ...oppRest } = templateOpp
          if (oppRest.contextPins.kind !== 'session') {
            throw new Error('Expected session-scoped learnAssessmentOpportunities fixture row')
          }
          const sessionContextPins = oppRest.contextPins
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('learnAssessmentOpportunities', {
              ...oppRest,
              userId: OWNER.tokenIdentifier,
              learningVoidId: base.learningVoidId,
              blueprintRevisionId: base.blueprintRevisionId,
              objectiveId: base.objectiveId,
              purpose: { kind: 'calibration' },
              phase: 'cancelled',
              contextPins: {
                ...sessionContextPins,
                studyPlanId: base.studyPlanId,
                studyPlanRevisionId: base.studyPlanRevisionId,
                studySessionId: base.studySessionId,
                sessionContentId: base.sessionContentId,
              },
              openAt: BASE_TIME - 2 * DAY_MS,
              closeAt: BASE_TIME + DAY_MS,
              createdAt: BASE_TIME - DAY_MS + index,
            })
          })
        })

        const context = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
          studySessionId: base.studySessionId,
        })
        let mutationError: string | null = null
        try {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: base.studySessionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: 'A leader sends heartbeats to retain authority.',
            pinnedSourceSnapshotIds: [base.sourceSnapshotId],
            citedSourceSnapshotIds: [base.sourceSnapshotId],
          })
        } catch (error) {
          mutationError = error instanceof Error ? error.message : String(error)
        }
        return { context, mutationError }
      },
      assertWithinCap: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.sealedAssessmentLocked).toBe(false)
        expect(mutationError).toBeNull()
      },
      assertOverflow: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.sealedAssessmentLocked).toBe(true)
        expect(mutationError).toMatch(/locked or held-out assessment/iu)
      },
    })
  })

  test('MAX_SESSION_RESPONSES_SCAN (16) fails closed as submissionEvidenceWithdrawn at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 16,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedTutorBase(t)
        const asOwner = t.withIdentity(OWNER)

        await t.run(async (ctx) => {
          const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
          const responseRow = (await ctx.db.get(m.rows.learnResponses))!
          const { _id, _creationTime, ...rest } = responseRow
          if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
            throw new Error('Expected session-scoped learnResponses fixture row')
          }
          const sessionContextPins = rest.contextPins
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('learnResponses', {
              ...rest,
              learningVoidId: base.learningVoidId,
              blueprintRevisionId: base.blueprintRevisionId,
              objectiveId: base.objectiveId,
              contextPins: {
                ...sessionContextPins,
                studyPlanId: base.studyPlanId,
                studyPlanRevisionId: base.studyPlanRevisionId,
                studySessionId: base.studySessionId,
                sessionContentId: base.sessionContentId,
              },
              createdAt: BASE_TIME - HOUR_MS + index,
            })
          })
        })

        const context = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
          studySessionId: base.studySessionId,
        })
        let mutationError: string | null = null
        try {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: base.studySessionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: 'Consensus requires a strict quorum majority.',
            pinnedSourceSnapshotIds: [base.sourceSnapshotId],
            citedSourceSnapshotIds: [base.sourceSnapshotId],
          })
        } catch (error) {
          mutationError = error instanceof Error ? error.message : String(error)
        }
        return { context, mutationError }
      },
      assertWithinCap: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.submissionEvidenceWithdrawn).toBe(false)
        expect(mutationError).toBeNull()
      },
      assertOverflow: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.submissionEvidenceWithdrawn).toBe(true)
        expect(mutationError).toMatch(/Submission-linked source evidence has been withdrawn/iu)
      },
    })
  })

  test('MAX_EVIDENCE_LINKS_SCAN (64) fails closed on submission evidence overflow at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 64,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedTutorBase(t)
        const asOwner = t.withIdentity(OWNER)

        const submissionId = await t.run(async (ctx) => {
          const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
          const responseRow = (await ctx.db.get(m.rows.learnResponses))!
          const { _id, _creationTime, ...rest } = responseRow
          if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
            throw new Error('Expected session-scoped learnResponses fixture row')
          }
          const subId = await ctx.db.insert('learnResponses', {
            ...rest,
            learningVoidId: base.learningVoidId,
            blueprintRevisionId: base.blueprintRevisionId,
            objectiveId: base.objectiveId,
            contextPins: {
              ...rest.contextPins,
              studyPlanId: base.studyPlanId,
              studyPlanRevisionId: base.studyPlanRevisionId,
              studySessionId: base.studySessionId,
              sessionContentId: base.sessionContentId,
            },
          })
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('learnResponseEvidenceLinks', {
              storageVersion: 'learn-v2.measurement-storage.v1',
              userId: OWNER.tokenIdentifier,
              learningVoidId: base.learningVoidId,
              submissionId: subId,
              aggregate: { learningVoidId: base.learningVoidId },
              evidenceStatus: 'available',
              dependency: {
                kind: 'snapshot',
                sourceSnapshotId: base.sourceSnapshotId,
                sourceSnapshotRevision: 1,
                sourceRecordRevision: 1,
                supportManifestDigest: `sha256:manifest-${index}`,
              },
              createdAt: BASE_TIME - HOUR_MS + index,
            })
          })
          return subId
        })

        const context = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
          studySessionId: base.studySessionId,
          submissionId,
        })
        let mutationError: string | null = null
        try {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: base.studySessionId,
            submissionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: 'Each Raft term has at most one leader.',
            pinnedSourceSnapshotIds: [base.sourceSnapshotId],
            citedSourceSnapshotIds: [base.sourceSnapshotId],
          })
        } catch (error) {
          mutationError = error instanceof Error ? error.message : String(error)
        }
        return { context, mutationError }
      },
      assertWithinCap: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.submissionEvidenceWithdrawn).toBe(false)
        expect(mutationError).toBeNull()
      },
      assertOverflow: ({ context, mutationError }) => {
        expect(context.enabled).toBe(true)
        if (!context.enabled) throw new Error('expected enabled')
        expect(context.submissionEvidenceWithdrawn).toBe(true)
        expect(mutationError).toMatch(/Submission-linked source evidence has been withdrawn/iu)
      },
    })
  })

  test('MAX_CONTENT_BLOCKS_SCAN (16) blocks tutor persistence fail-closed at N+1 so held-out blocks beyond row 16 are never missed', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 16,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedTutorBase(t)
        const asOwner = t.withIdentity(OWNER)

        await t.run(async (ctx) => {
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('sessionContentBlocks', {
              userId: OWNER.tokenIdentifier,
              sessionContentId: base.sessionContentId,
              order: index,
              kind: 'concept_explanation',
              content: `Safe teaching block ${index}: Raft uses randomized election timeouts.`,
            })
          })
        })

        let mutationError: string | null = null
        try {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: base.studySessionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: 'Randomized election timeouts prevent repeated split votes.',
            pinnedSourceSnapshotIds: [base.sourceSnapshotId],
            citedSourceSnapshotIds: [base.sourceSnapshotId],
          })
        } catch (error) {
          mutationError = error instanceof Error ? error.message : String(error)
        }
        return { mutationError }
      },
      assertWithinCap: ({ mutationError }) => {
        expect(mutationError).toBeNull()
      },
      assertOverflow: ({ mutationError }) => {
        expect(mutationError).toMatch(/Learn Standard #20 isolation policy/iu)
      },
    })
  })

  test('recentTurnsLimit pagination sentinel (.take(recentLimit + 1)) reports exact truncated flag at N-1, N, N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 3,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedTutorBase(t)
        const asOwner = t.withIdentity(OWNER)

        await seedBoundaryRows(count, async (index) => {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: base.studySessionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: `Explanation turn number ${index + 1}.`,
            pinnedSourceSnapshotIds: [base.sourceSnapshotId],
            citedSourceSnapshotIds: [base.sourceSnapshotId],
          })
        })

        return await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
          studySessionId: base.studySessionId,
          recentTurnsLimit: 3,
        })
      },
      assertWithinCap: (ctxResult, { count }) => {
        expect(ctxResult.enabled).toBe(true)
        if (!ctxResult.enabled) throw new Error('expected enabled')
        expect(ctxResult.truncated).toBe(false)
        expect(ctxResult.recentTurns).toHaveLength(count)
      },
      assertOverflow: (ctxResult) => {
        expect(ctxResult.enabled).toBe(true)
        if (!ctxResult.enabled) throw new Error('expected enabled')
        expect(ctxResult.truncated).toBe(true)
        expect(ctxResult.recentTurns).toHaveLength(3)
        expect(ctxResult.recentTurns.map(turn => turn.turnSequence)).toEqual([2, 3, 4])
      },
    })
  })
})

describe('Guard (d) — learnM2ExpandingMaps N-1 / N / N+1 bounded-scan overflow & fork-count matrix', () => {
  test('revoked-mapping flood on canonical objective:<id> (31 / 32 / 33 rejected rows) NEVER silently drops the live approved exact mapping', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 32,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedExpandingMissionBase(t, { objectiveCount: 1, withExactMappingOnFirst: true })
        const asOwner = t.withIdentity(OWNER)

        // Flood `count` historical rejected mappings on the SAME canonical `objective:<id>` key.
        await t.run(async (ctx) => {
          const template = (await ctx.db.get(base.mappingId!))!
          const { _id, _creationTime, ...rest } = template
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('learnConceptMappings', {
              ...rest,
              state: 'rejected',
              createdAt: BASE_TIME - 12 * DAY_MS + index,
              updatedAt: BASE_TIME - 12 * DAY_MS + index,
            })
          })
        })

        return await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
          learningVoidId: base.learningVoidId,
          nowUtcMs: BASE_TIME,
        })
      },
      assertWithinCap: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.carriedPrerequisites).toHaveLength(1)
        expect(proposal.readiness.excludedNonExactCount).toBe(0)
      },
      assertOverflow: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        // Compound index `(userId, subjectKey, state='approved')` runs FIRST, so 33+
        // historical revoked/rejected canonical mappings NEVER drop the live approved mapping!
        expect(proposal.carriedPrerequisites).toHaveLength(1)
        expect(proposal.readiness.excludedNonExactCount).toBe(0)
      },
    })
  })

  test('non-canonical mapping overflow at MAX_MAPPINGS_PER_OBJECTIVE (32) fails closed as ambiguous at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 32,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedExpandingMissionBase(t, { objectiveCount: 1, withExactMappingOnFirst: true })
        const asOwner = t.withIdentity(OWNER)

        // Seed `count - 1` extra mappings (so total rows on `by_userId_and_objectiveId` === `count`,
        // including the 1 approved canonical mapping, with a non-canonical subjectKey present).
        await t.run(async (ctx) => {
          const template = (await ctx.db.get(base.mappingId!))!
          const { _id, _creationTime, ...rest } = template
          await seedBoundaryRows(count - 1, async (index) => {
            await ctx.db.insert('learnConceptMappings', {
              ...rest,
              subjectKey: `legacy-alias:${index}:${base.objectiveIds[0]!}`,
              relation: 'related',
              state: 'rejected',
              createdAt: BASE_TIME - 12 * DAY_MS + index,
              updatedAt: BASE_TIME - 12 * DAY_MS + index,
            })
          })
        })

        return await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
          learningVoidId: base.learningVoidId,
          nowUtcMs: BASE_TIME,
        })
      },
      assertWithinCap: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.carriedPrerequisites).toHaveLength(1)
      },
      assertOverflow: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        // Non-canonical subjectKey present beyond the 32-row objective scan fails closed as ambiguous!
        expect(proposal.carriedPrerequisites).toHaveLength(0)
        expect(proposal.readiness.excludedNonExactCount).toBe(1)
      },
    })
  })

  test('MAX_OBJECTIVES_SCAN (128) on Expanding Maps fails closed on overflow at N+1', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 128,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedExpandingMissionBase(t, { objectiveCount: count, withExactMappingOnFirst: false })
        const asOwner = t.withIdentity(OWNER)

        const proposal = await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
          learningVoidId: base.learningVoidId,
          nowUtcMs: BASE_TIME,
        })
        let advanceError: string | null = null
        if (count > 128) {
          try {
            await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
              learningVoidId: base.learningVoidId,
              idempotencyKey: 'overflow-objectives-advance',
              parentLifecycleAfterAdvance: 'maintenance',
              nowUtcMs: BASE_TIME,
            })
          } catch (error) {
            advanceError = error instanceof Error ? error.message : String(error)
          }
        }
        return { proposal, advanceError }
      },
      assertWithinCap: ({ proposal }, { count }) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.readiness.eligibleForProgression).toBe(true)
        expect(proposal.readiness.totalObjectiveCount).toBe(count)
      },
      assertOverflow: ({ proposal, advanceError }) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.readiness.eligibleForProgression).toBe(false)
        expect(proposal.readiness.blockingReason).toBe('no_objectives')
        expect(advanceError).toMatch(/not eligible to advance/iu)
      },
    })
  })

  test('MAX_OPEN_DISPUTES_SCAN (32) on Expanding Maps fails closed at N+1 without leaking disputed proofs', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 32,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedExpandingMissionBase(t, { objectiveCount: 1, withExactMappingOnFirst: true })
        const asOwner = t.withIdentity(OWNER)

        await t.run(async (ctx) => {
          await seedBoundaryRows(count, async (index) => {
            await ctx.db.insert('learnLearnerModelEvents', {
              userId: OWNER.tokenIdentifier,
              policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
              sequence: index + 1,
              eventKind: 'evidence_disputed',
              actor: 'owner',
              reasonCode: `unrelated_dispute_${index}`,
              disputeStatus: 'open',
              disputeLayer: 'knowledge',
              createdAt: BASE_TIME - HOUR_MS + index,
            })
          })
        })

        return await asOwner.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
          learningVoidId: base.learningVoidId,
          nowUtcMs: BASE_TIME,
        })
      },
      assertWithinCap: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.carriedPrerequisites).toHaveLength(1)
        expect(proposal.readiness.excludedDisputedCount).toBe(0)
      },
      assertOverflow: (proposal) => {
        expect(proposal.enabled).toBe(true)
        if (!proposal.enabled) throw new Error('expected enabled')
        expect(proposal.carriedPrerequisites).toHaveLength(0)
        expect(proposal.readiness.excludedDisputedCount).toBe(1)
      },
    })
  })

  test('Expanding Maps fork-count boundary (16 / 17 / 18 child blueprints) resolves newest non-superseded forked draft cleanly on replay', async () => {
    await runBoundedScanBoundaryMatrix({
      cap: 17,
      runCase: async ({ count }) => {
        const t = convexTest(schema, modules)
        const base = await seedExpandingMissionBase(t, { objectiveCount: 1, withExactMappingOnFirst: true })
        const asOwner = t.withIdentity(OWNER)

        const advanced = await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
          learningVoidId: base.learningVoidId,
          idempotencyKey: `fork-boundary-${count}`,
          parentLifecycleAfterAdvance: 'maintenance',
          expectedProfileRevision: 0,
          nowUtcMs: BASE_TIME,
        })
        expect(advanced.enabled).toBe(true)
        if (!advanced.enabled) throw new Error('expected enabled')

        // Perform a real forkBlueprintDraft on the child draft first (Rev 2 -> Rev 3).
        const forked = await asOwner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
          blueprintRevisionId: advanced.childBlueprintRevisionId!,
          expectedRecordRevision: 1,
          expectedVoidRevision: 1,
          idempotencyKey: `fork-rev3-${count}`,
        })

        // Seed additional child `learnBlueprints` docs so total child blueprints === `count`
        // (16, 17, 18), with the newest blueprint carrying the highest non-superseded revision.
        const newestExpectedRevId = await t.run(async (ctx) => {
          let latestRevId = forked._id
          const extraCount = count - 1
          for (let index = 0; index < extraCount; index++) {
            const bpId = await ctx.db.insert('learnBlueprints', {
              userId: OWNER.tokenIdentifier,
              learningVoidId: advanced.childLearningVoidId,
              revision: index + 10,
              createdAt: BASE_TIME + (index + 1) * 1_000,
            })
            const isLast = index === extraCount - 1
            const revId = await ctx.db.insert('learnBlueprintRevisions', {
              userId: OWNER.tokenIdentifier,
              blueprintId: bpId,
              learningVoidId: advanced.childLearningVoidId,
              revision: isLast ? 100 + count : index + 10,
              recordRevision: 1,
              status: isLast ? 'draft' : 'superseded',
              desiredDepth: 'deep',
              mode: 'understand',
              sourcePolicy: 'folder_only',
              sessionMinutes: 25,
              createdAt: BASE_TIME + (index + 1) * 1_000,
              updatedAt: BASE_TIME + (index + 1) * 1_000,
            })
            if (isLast) {
              latestRevId = revId
            }
          }
          return latestRevId
        })

        const replayed = await asOwner.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, {
          learningVoidId: base.learningVoidId,
          idempotencyKey: `fork-boundary-${count}`,
          parentLifecycleAfterAdvance: 'maintenance',
          expectedProfileRevision: 0,
          nowUtcMs: BASE_TIME,
        })
        return { replayed, newestExpectedRevId }
      },
      assertWithinCap: ({ replayed, newestExpectedRevId }) => {
        expect(replayed.enabled).toBe(true)
        if (!replayed.enabled) throw new Error('expected enabled')
        expect(replayed.replayed).toBe(true)
        expect(replayed.childBlueprintRevisionId).toBe(newestExpectedRevId)
      },
      assertOverflow: ({ replayed, newestExpectedRevId }) => {
        expect(replayed.enabled).toBe(true)
        if (!replayed.enabled) throw new Error('expected enabled')
        expect(replayed.replayed).toBe(true)
        // Because `buildReplayAdvanceResponseInTx` queries `learnBlueprints` with `.order('desc').take(17)`,
        // even at 18 total blueprints the newest forked draft is NEVER silently dropped!
        expect(replayed.childBlueprintRevisionId).toBe(newestExpectedRevId)
      },
    })
  })
})
