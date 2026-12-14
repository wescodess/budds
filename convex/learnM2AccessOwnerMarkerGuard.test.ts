// @vitest-environment node
/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  LEARN_M2_DAILY_LOOP_COLLECTIONS,
  LEARN_M2_DAILY_LOOP_POLICY_VERSION,
  LEARN_M2_TUTOR_POLICY_VERSION,
} from '../shared/learn-m2-capabilities'
import { LearnAccessError, markOwnerHasM2DailyLoopRecords } from './learnM2DailyLoop'
import {
  auditAllConvexM2CollectionInsertsAst,
  auditAllLearnRegisteredEntrypointsAst,
  auditLearnM2ModuleAst,
  auditOwnerMarkerHelperAst,
} from '../tests/fixtures/learn-access-ast-inventory'
import { measuredModules, observeParityCase } from '../tests/fixtures/c4-off-parity/registration-parity'

const m2Flags = vi.hoisted(() => ({
  enabled: true,
  actualHasM2: false,
  actualDailyLoop: false,
  actualInSessionTutor: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  m2Flags.actualHasM2 = actual.HAS_M2_DAILY_LOOP_CAPABILITIES
  m2Flags.actualDailyLoop = actual.LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop
  m2Flags.actualInSessionTutor = actual.LEARN_M2_DAILY_LOOP_CAPABILITIES.inSessionTutor
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_CAPABILITIES,
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
  }
})

const CONVEX_DIR = fileURLToPath(new URL('.', import.meta.url))
const rawModules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const modules = measuredModules(rawModules)

const BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)

const USER_A = {
  tokenIdentifier: 'https://guard-a.example.com|owner_a',
  name: 'Owner A',
  email: 'owner-a@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://guard-a.example.com|owner_b',
  name: 'Owner B',
  email: 'owner-b@example.com',
}

const USER_NO_ROW = {
  tokenIdentifier: 'https://guard-a.example.com|missing_user_row',
  name: 'Missing User Row',
  email: 'missing@example.com',
}

async function seedOwnerGraph(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email?: string },
  options: { createUsersRow?: boolean, title?: string } = {},
) {
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    let userRowId: Id<'users'> | null = null
    if (options.createUsersRow !== false) {
      const existing = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .unique()
      if (existing) {
        userRowId = existing._id
      }
      else {
        userRowId = await ctx.db.insert('users', {
          tokenIdentifier: userId,
          name: identity.name,
          email: identity.email,
          learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
        })
      }
    }

    const title = options.title ?? 'Guard A Linear Algebra'
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${title} Folder`,
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'notes.txt',
      status: 'success',
      fileSize: 128,
      sourceType: 'file',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title,
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: 'folder_only',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Vector Spaces',
      capability: 'Identify vector space axioms and linear independence',
      depth: 'working',
    })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${documentId}`,
      folderDocumentId: documentId,
      title: 'Linear Algebra Notes',
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
      folderId,
      filename: 'notes.txt',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_TIME,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: BASE_TIME + 3_600_000,
      scheduledEndAt: BASE_TIME + 5_400_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'learning',
      effectiveDurationMinutes: 30,
    })

    return {
      userRowId,
      folderId,
      documentId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      folderSnapshotId,
      studyPlanRevisionId,
      studySessionId,
    }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Guard (a) — Learn M2 & V2 Access + Owner-Marker AST Inventory', () => {
  test('every exported query/mutation in learnM2DailyLoop, learnM2Tutor, and learnM2Exports satisfies capability, access, and owner-marker AST invariants', () => {
    const dailyLoopSource = readFileSync(join(CONVEX_DIR, 'learnM2DailyLoop.ts'), 'utf8')
    const tutorSource = readFileSync(join(CONVEX_DIR, 'learnM2Tutor.ts'), 'utf8')
    const exportsSource = readFileSync(join(CONVEX_DIR, 'learnM2Exports.ts'), 'utf8')

    const dailyLoopAudit = auditLearnM2ModuleAst(dailyLoopSource, 'learnM2DailyLoop.ts', {
      capabilityGateSymbols: ['isLearnM2DailyLoopEnabled', 'HAS_M2_DAILY_LOOP_CAPABILITIES'],
    })
    expect(dailyLoopAudit.violations).toEqual([])
    expect(dailyLoopAudit.entrypoints).toHaveLength(14)

    const tutorAudit = auditLearnM2ModuleAst(tutorSource, 'learnM2Tutor.ts', {
      capabilityGateSymbols: ['isLearnM2TutorEnabled', 'HAS_M2_DAILY_LOOP_CAPABILITIES'],
    })
    expect(tutorAudit.violations).toEqual([])
    expect(tutorAudit.entrypoints).toHaveLength(3)

    // Documented rollback-safe owner-only read-only export exemption (`docs/qa/learn-v2-access-gates.md`):
    // remains available under capability/V2 rollback but MUST enforce `requireAuth(ctx)` before DB access.
    const exportsAudit = auditLearnM2ModuleAst(exportsSource, 'learnM2Exports.ts', {
      capabilityGateSymbols: [],
      readOnlyRollbackExportExemptions: new Set([
        'exportStudyScheduleIcs',
        'exportVerifiedAcademicTranscript',
      ]),
    })
    expect(exportsAudit.violations).toEqual([])
    expect(exportsAudit.entrypoints.sort()).toEqual([
      'exportStudyScheduleIcs',
      'exportVerifiedAcademicTranscript',
    ])

    // Every table in LEARN_M2_DAILY_LOOP_COLLECTIONS has at least one audited insert site.
    const coveredTables = new Set([
      ...dailyLoopAudit.m2InsertSites.map(s => s.table),
      ...tutorAudit.m2InsertSites.map(s => s.table),
    ])
    expect([...coveredTables].sort()).toEqual([...LEARN_M2_DAILY_LOOP_COLLECTIONS].sort())
  })

  test('markOwnerHasM2DailyLoopRecords enforces users by_tokenIdentifier lookup, LearnAccessError throw, and atomic hasM2DailyLoopRecords patch; zero unstamped M2 inserts exist anywhere in convex/', () => {
    const dailyLoopSource = readFileSync(join(CONVEX_DIR, 'learnM2DailyLoop.ts'), 'utf8')
    const helperAudit = auditOwnerMarkerHelperAst(dailyLoopSource, 'learnM2DailyLoop.ts')
    expect(helperAudit).toEqual({
      found: true,
      queriesUsersByTokenIdentifier: true,
      throwsLearnAccessError: true,
      patchesHasM2DailyLoopRecords: true,
    })

    const expandingMapsSource = readFileSync(join(CONVEX_DIR, 'learnM2ExpandingMaps.ts'), 'utf8')
    const expandingMapsHelperAudit = auditOwnerMarkerHelperAst(expandingMapsSource, 'learnM2ExpandingMaps.ts')
    expect(expandingMapsHelperAudit).toEqual({
      found: true,
      queriesUsersByTokenIdentifier: true,
      throwsLearnAccessError: true,
      patchesHasM2DailyLoopRecords: true,
    })

    const wholeRepoAudit = auditAllConvexM2CollectionInsertsAst(CONVEX_DIR)
    expect(wholeRepoAudit.unstampedSites).toEqual([])
    expect(wholeRepoAudit.insertSites.length).toBeGreaterThanOrEqual(LEARN_M2_DAILY_LOOP_COLLECTIONS.length)
  })

  test('every registered public query/mutation/action across all convex/learnV2*.ts and convex/learnM2*.ts resolves to a server access guard with zero caller-supplied userId args', () => {
    const learnAudit = auditAllLearnRegisteredEntrypointsAst(CONVEX_DIR)
    expect(learnAudit.totalEntrypoints).toBeGreaterThanOrEqual(150)
    expect(learnAudit.callerSuppliedUserIdViolations).toEqual([])
    expect(learnAudit.unguardedEntrypoints).toEqual([])
  })

  test('AST guard rejects synthetic regressions (missing gate, missing access guard, DB-before-guard, caller userId, unstamped M2 insert)', () => {
    const brokenModule = `
      export const missingAccess = query({
        args: { studySessionId: v.id('studySessions') },
        handler: async (ctx, args) => {
          if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
          return await ctx.db.get(args.studySessionId)
        },
      })
      export const missingGate = query({
        args: {},
        handler: async (ctx) => {
          const userId = await requireLearnV2QueryAccess(ctx)
          return await ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', userId)).first()
        },
      })
      export const unstampedInsert = mutation({
        args: { userId: v.string() },
        handler: async (ctx, args) => {
          if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
          const owner = await requireLearnV2MutationAccess(ctx)
          return await ctx.db.insert('learnSessionWorkingState', { userId: owner })
        },
      })
    `
    const audit = auditLearnM2ModuleAst(brokenModule, 'synthetic-broken.ts', {
      capabilityGateSymbols: ['isLearnM2DailyLoopEnabled'],
    })
    const codes = audit.violations.map(v => `${v.entrypoint}:${v.code}`)
    expect(codes).toContain('missingAccess:missing_access_guard')
    expect(codes).toContain('missingGate:missing_capability_gate')
    expect(codes).toContain('unstampedInsert:caller_supplied_user_id')
    expect(codes).toContain('unstampedInsert:m2_insert_missing_owner_marker')
  })
})

describe('Guard (a) — Paired Registered Runtime Assertions (Disabled 0-Read/0-Write, Cross-User Isolation, Missing-Owner Fail-Closed & Atomic Marker)', () => {
  test('disabled-mode short-circuits every gated M2 endpoint with exact 0 DB reads, 0 DB writes, and 0 scheduled jobs', async () => {
    expect(m2Flags.actualHasM2).toBe(false)
    expect(m2Flags.actualDailyLoop).toBe(false)
    expect(m2Flags.actualInSessionTutor).toBe(false)

    m2Flags.enabled = false
    const t = convexTest({ schema, modules, transactionLimits: true })
    const graph = await seedOwnerGraph(t, USER_A)
    const asA = t.withIdentity(USER_A)

    const dailyDisabled = {
      enabled: false,
      policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
      reason: 'm2_daily_loop_disabled',
    }
    const tutorDisabled = {
      enabled: false,
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      reason: 'm2_in_session_tutor_disabled',
    }

    const cases: Array<{ name: string, expected: unknown, run: () => Promise<unknown> }> = [
      {
        name: 'learnM2DailyLoop.saveSessionWorkingState',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
          studySessionId: graph.studySessionId,
          phase: 'orient',
          draftText: 'off-mode test',
          draftRevision: 1,
          activeStudySeconds: 30,
          hintTierUsed: 0,
          assistedHelpUsed: false,
          timerState: 'running',
        }),
      },
      {
        name: 'learnM2DailyLoop.endSessionPartially',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.endSessionPartially, { studySessionId: graph.studySessionId }),
      },
      {
        name: 'learnM2DailyLoop.getSessionWorkingState',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.getSessionWorkingState, { studySessionId: graph.studySessionId }),
      },
      {
        name: 'learnM2DailyLoop.upsertSubjectPortfolioSettings',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
          learningVoidId: graph.learningVoidId,
          lifecycle: 'active',
          priority: 'high',
        }),
      },
      {
        name: 'learnM2DailyLoop.listSubjectPortfolio',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.listSubjectPortfolio, {}),
      },
      {
        name: 'learnM2DailyLoop.getLearnerWeeklyBudget',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {}),
      },
      {
        name: 'learnM2DailyLoop.upsertLearnerWeeklyBudget',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
          timezone: 'UTC',
          weeklyMinutesCap: 180,
          dailyWindows: [{ weekday: 1, start: '18:00', end: '19:00' }],
        }),
      },
      {
        name: 'learnM2DailyLoop.computeCrossSubjectTimetable',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {}),
      },
      {
        name: 'learnM2DailyLoop.previewSubjectFeasibility',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
          lifecycle: 'active',
          priority: 'medium',
          requestedWeeklyMinutes: 60,
        }),
      },
      {
        name: 'learnM2DailyLoop.selectDailyEnergyMode',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'standard_25' }),
      },
      {
        name: 'learnM2DailyLoop.reflowCrossSubjectMissedSessions',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {}),
      },
      {
        name: 'learnM2DailyLoop.getMisconceptionRegister',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.getMisconceptionRegister, {}),
      },
      {
        name: 'learnM2DailyLoop.updateMisconceptionStatus',
        expected: dailyDisabled,
        run: () => asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
          tag: 'sign-error',
          status: 'improving',
        }),
      },
      {
        name: 'learnM2DailyLoop.getWeeklyReviewSummary',
        expected: dailyDisabled,
        run: () => asA.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {}),
      },
      {
        name: 'learnM2Tutor.getSessionTutorContext',
        expected: tutorDisabled,
        run: () => asA.query(api.learnM2Tutor.getSessionTutorContext, { studySessionId: graph.studySessionId }),
      },
      {
        name: 'learnM2Tutor.recordTutorInteraction',
        expected: tutorDisabled,
        run: () => asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
          studySessionId: graph.studySessionId,
          action: 'explain_simpler',
          provenanceTier: 'T0',
          tutorResponse: 'Should not execute off-mode.',
          pinnedSourceSnapshotIds: [graph.folderSnapshotId],
        }),
      },
      {
        name: 'learnM2Tutor.requestFreshIndependentProblem',
        expected: tutorDisabled,
        run: () => asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
          studySessionId: graph.studySessionId,
        }),
      },
    ]

    for (const entry of cases) {
      const observed = await observeParityCase(t, [...LEARN_M2_DAILY_LOOP_COLLECTIONS, 'users'], false, async () => {
        const result = await entry.run()
        expect(result, entry.name).toEqual(entry.expected)
        return null
      })
      expect(observed.cost.documents, `${entry.name} documents read`).toBe(0)
      expect(observed.cost.bytes, `${entry.name} bytes read`).toBe(0)
      expect(observed.cost.writes, `${entry.name} writes`).toBe(0)
      expect(observed.cost.scheduled, `${entry.name} scheduled jobs`).toBe(0)
      const handlerIndexes = Object.keys(observed.cost.indexes)
        .filter(key => key !== 'learnPilotFolderTombstones.by_userId_and_provisionedOnly')
      expect(handlerIndexes, `${entry.name} handler index queries`).toEqual([])
      expect(observed.documents, `${entry.name} persisted diffs`).toEqual([])
    }
  })

  test('enforces strict cross-user isolation across learnM2DailyLoop, learnM2Tutor, and learnM2Exports', async () => {
    const t = convexTest(schema, rawModules)
    const graphA = await seedOwnerGraph(t, USER_A, { title: 'User A Private Physics' })
    await seedOwnerGraph(t, USER_B, { title: 'User B Biology' })

    const asB = t.withIdentity(USER_B)

    // User B cannot read or mutate User A's session, void, or objective.
    await expect(asB.query(api.learnM2DailyLoop.getSessionWorkingState, {
      studySessionId: graphA.studySessionId,
    })).rejects.toThrow(/not found/i)

    await expect(asB.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graphA.studySessionId,
      phase: 'orient',
      draftText: 'cross-user write attempt',
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })).rejects.toThrow(/not found/i)

    await expect(asB.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'paused',
      priority: 'low',
    })).rejects.toThrow(/not found/i)

    await expect(asB.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'cross-user-tag',
      objectiveId: graphA.objectiveId,
      status: 'resolved',
    })).rejects.toThrow(/not found/i)

    await expect(asB.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: graphA.studySessionId,
    })).rejects.toThrow(/not found/i)

    await expect(asB.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graphA.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Cross-user tutor write attempt',
      pinnedSourceSnapshotIds: [graphA.folderSnapshotId],
    })).rejects.toThrow(/not found/i)

    await expect(asB.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: graphA.learningVoidId,
    })).rejects.toThrow(/not found for authenticated owner/i)

    await expect(asB.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: graphA.learningVoidId,
    })).rejects.toThrow(/not found for authenticated owner/i)

    // Portfolio and exports for User B contain zero User A data.
    const portfolioB = await asB.query(api.learnM2DailyLoop.listSubjectPortfolio, {})
    expect(JSON.stringify(portfolioB)).not.toContain('User A Private Physics')
    const icsB = await asB.query(api.learnM2Exports.exportStudyScheduleIcs, {})
    expect(icsB.icsContent).not.toContain('User A Private Physics')
  })

  test('fails closed with LearnAccessError when owner users row is absent and atomically stamps users.hasM2DailyLoopRecords on every M2 collection write', async () => {
    const t = convexTest(schema, rawModules)
    const missingGraph = await seedOwnerGraph(t, USER_NO_ROW, { createUsersRow: false, title: 'Pre-Bootstrap Subject' })

    // 1. Direct pre-bootstrap helper throws LearnAccessError when owner users row is missing.
    await expect(
      t.run(async ctx => await markOwnerHasM2DailyLoopRecords(ctx, USER_NO_ROW.tokenIdentifier)),
    ).rejects.toThrow(LearnAccessError)

    // 2. Registered M2 writing mutations fail closed when owner users row is absent, writing 0 M2 rows.
    const asMissing = t.withIdentity(USER_NO_ROW)
    await expect(asMissing.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: missingGraph.studySessionId,
      phase: 'orient',
      draftText: 'blocked',
      draftRevision: 1,
      activeStudySeconds: 10,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })).rejects.toThrow(/denied|required/i)

    await expect(asMissing.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: missingGraph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
    })).rejects.toThrow(/denied|required/i)

    await expect(asMissing.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 180,
      dailyWindows: [{ weekday: 1, start: '18:00', end: '19:00' }],
    })).rejects.toThrow(/denied|required/i)

    await expect(asMissing.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'pre-bootstrap',
      status: 'active',
    })).rejects.toThrow(/denied|required/i)

    await expect(asMissing.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: missingGraph.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'blocked',
      pinnedSourceSnapshotIds: [missingGraph.folderSnapshotId],
    })).rejects.toThrow(/denied|required/i)

    for (const table of LEARN_M2_DAILY_LOOP_COLLECTIONS) {
      const rows = await t.run(ctx =>
        ctx.db.query(table).withIndex('by_userId', q => q.eq('userId', USER_NO_ROW.tokenIdentifier)).collect(),
      )
      expect(rows, `pre-bootstrap missing-owner must leave ${table} empty`).toHaveLength(0)
    }

    // 3. Atomic marker stamping across EVERY table in LEARN_M2_DAILY_LOOP_COLLECTIONS.
    const writerCases: Array<{
      table: typeof LEARN_M2_DAILY_LOOP_COLLECTIONS[number]
      run: (asOwner: ReturnType<TestConvex<typeof schema>['withIdentity']>, graph: Awaited<ReturnType<typeof seedOwnerGraph>>) => Promise<void>
    }> = [
      {
        table: 'learnSessionWorkingState',
        run: async (asOwner, graph) => {
          await asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
            studySessionId: graph.studySessionId,
            phase: 'orient',
            draftText: 'atomic marker check',
            draftRevision: 1,
            activeStudySeconds: 60,
            hintTierUsed: 0,
            assistedHelpUsed: false,
            timerState: 'running',
          })
        },
      },
      {
        table: 'learnSubjectPortfolioProfiles',
        run: async (asOwner, graph) => {
          await asOwner.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
            learningVoidId: graph.learningVoidId,
            lifecycle: 'active',
            priority: 'high',
          })
        },
      },
      {
        table: 'learnWeeklyAvailabilityProfiles',
        run: async (asOwner) => {
          await asOwner.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
            timezone: 'UTC',
            weeklyMinutesCap: 180,
            dailyWindows: [{ weekday: 1, start: '18:00', end: '19:00' }],
          })
        },
      },
      {
        table: 'learnMisconceptionResolutions',
        run: async (asOwner, graph) => {
          await asOwner.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
            tag: 'vector-basis-confusion',
            objectiveId: graph.objectiveId,
            status: 'improving',
          })
        },
      },
      {
        table: 'learnSessionTutorTurns',
        run: async (asOwner, graph) => {
          await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
            studySessionId: graph.studySessionId,
            action: 'explain_simpler',
            provenanceTier: 'T0',
            tutorResponse: 'A basis is a linearly independent spanning set.',
            pinnedSourceSnapshotIds: [graph.folderSnapshotId],
          })
        },
      },
    ]

    for (const writerCase of writerCases) {
      const identity = {
        tokenIdentifier: `https://guard-a.example.com|marker_${writerCase.table}`,
        name: `Marker ${writerCase.table}`,
      }
      const graph = await seedOwnerGraph(t, identity)
      const beforeUser = await t.run(ctx => ctx.db.get(graph.userRowId!))
      expect(beforeUser?.hasM2DailyLoopRecords).toBeUndefined()

      await writerCase.run(t.withIdentity(identity), graph)

      const afterUser = await t.run(ctx => ctx.db.get(graph.userRowId!))
      expect(afterUser?.hasM2DailyLoopRecords, `writer for ${writerCase.table} must stamp hasM2DailyLoopRecords`).toBe(true)

      const inserted = await t.run(ctx =>
        ctx.db.query(writerCase.table).withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).collect(),
      )
      expect(inserted.length, `${writerCase.table} should have 1 inserted row`).toBe(1)
    }
  })
})
