/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_M2_DAILY_LOOP_POLICY_VERSION } from '../shared/learn-m2-capabilities'
import { LearnAccessError, markOwnerHasM2DailyLoopRecords } from './learnM2DailyLoop'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2SessionStates'

const m2Flags = vi.hoisted(() => ({
  enabled: true,
  actualHasM2: false,
  actualDailyLoop: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  m2Flags.actualHasM2 = actual.HAS_M2_DAILY_LOOP_CAPABILITIES
  m2Flags.actualDailyLoop = actual.LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
      }
    },
  }
})

const modules = import.meta.glob('./**/*.ts')

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|m2_user_a',
  name: 'Alice M2',
  email: 'alice.m2@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|m2_user_b',
  name: 'Bob M2',
  email: 'bob.m2@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 8, 0, 0) // Monday 2026-12-14 08:00 UTC

interface SeededSubject {
  folderId: Id<'folders'>
  learningVoidId: Id<'learningVoids'>
  blueprintId: Id<'learnBlueprints'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
}

interface TestIdentity {
  tokenIdentifier: string
  name: string
  email?: string
}

async function seedOwnerUser(
  t: TestConvex<typeof schema>,
  identity: TestIdentity,
  options: { entitled?: boolean } = {},
) {
  const entitled = options.entitled ?? true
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
        ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      })
    }
    else if (entitled && existing.learnV2Entitlement?.enabled !== true) {
      await ctx.db.patch(existing._id, {
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
    }
  })
}

async function seedSubjectGraph(
  t: TestConvex<typeof schema>,
  identity: TestIdentity,
  options: {
    title: string
    objectiveTitle?: string
    sessionStartAt?: number
    sessionEndAt?: number
    sessionStatus?: 'planned' | 'ready' | 'in_progress' | 'completed' | 'missed' | 'needs_reschedule'
    placementKind?: 'learning' | 'review' | 'retained_review'
    schedulerVersion?: string
    secretRubricCanary?: string
  },
): Promise<SeededSubject> {
  await seedOwnerUser(t, identity)
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${options.title} Folder`,
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: options.title,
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
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: options.objectiveTitle ?? `${options.title} Core Concept`,
      depth: 'working',
      ...(options.secretRubricCanary
        ? {
            assessmentContract: {
              version: 'learn-v2.assessment.v1' as const,
              kind: 'bounded_rubric' as const,
              responseFormat: 'short_text' as const,
              instructions: `PRIVATE_INSTRUCTIONS_${options.secretRubricCanary}`,
              passingScorePercent: 80 as const,
              criteria: [
                {
                  key: `secret_crit_${options.secretRubricCanary}`,
                  description: `ANSWER_KEY_${options.secretRubricCanary}`,
                  weightPercent: 100,
                },
              ],
            },
          }
        : {}),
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
    const startAt = options.sessionStartAt ?? (BASE_TIME + 60 * 60_000)
    const endAt = options.sessionEndAt ?? (startAt + 30 * 60_000)
    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: options.sessionStatus ?? 'planned',
      revision: 1,
      scheduledStartAt: startAt,
      scheduledEndAt: endAt,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: options.placementKind ?? 'learning',
      effectiveDurationMinutes: Math.round((endAt - startAt) / 60_000),
      ...(options.schedulerVersion ? { schedulerVersion: options.schedulerVersion } : {}),
    })
    if (options.secretRubricCanary) {
      await ctx.db.insert('sessionContent', {
        userId,
        studySessionId,
        studyPlanRevisionId,
        blueprintRevisionId,
        objectiveId,
        revision: 1,
        status: 'published',
        inputDigest: 'sha256:input',
        candidateDigest: 'sha256:candidate',
        assessmentRubricSnapshot: JSON.stringify({
          secretAnswer: `RUBRIC_SECRET_${options.secretRubricCanary}`,
          criteria: [`GRADING_KEY_${options.secretRubricCanary}`],
        }),
        createdAt: BASE_TIME,
        publishedAt: BASE_TIME,
      })
    }
    return {
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
    }
  })
}

async function drainAccountDeletion(t: TestConvex<typeof schema>, userId: string) {
  for (let batch = 0; batch < 120; batch++) {
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
    if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') return
  }
  throw new Error('Account deletion did not finish bounded database phases')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'm2-test-export-cursor-secret')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('M2 capability-off parity', () => {
  test('ships default-off and all registered endpoints return disabled envelope with zero reads and zero writes when HAS_M2_DAILY_LOOP_CAPABILITIES is false', async () => {
    expect(m2Flags.actualHasM2).toBe(false)
    expect(m2Flags.actualDailyLoop).toBe(false)
    m2Flags.enabled = false
    const t = convexTest(schema, modules)
    const graph = await seedSubjectGraph(t, USER_A, { title: 'Linear Algebra' })
    const asA = t.withIdentity(USER_A)
    const expected = {
      enabled: false,
      policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
      reason: 'm2_daily_loop_disabled',
    }

    expect(await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'orient',
      draftText: 'test',
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.endSessionPartially, { studySessionId: graph.studySessionId })).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.getSessionWorkingState, { studySessionId: graph.studySessionId })).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
    })).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.listSubjectPortfolio, {})).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 180,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '10:00' }],
    })).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {})).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
      lifecycle: 'active',
      priority: 'medium',
      requestedWeeklyMinutes: 60,
    })).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'minimum_15' })).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {})).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.getMisconceptionRegister, {})).toEqual(expected)
    expect(await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, { tag: 'sign_error', status: 'resolved' })).toEqual(expected)
    expect(await asA.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {})).toEqual(expected)

    // Verify zero rows written to M2 tables while disabled.
    const counts = await t.run(async ctx => ({
      ws: (await ctx.db.query('learnSessionWorkingState').collect()).length,
      port: (await ctx.db.query('learnSubjectPortfolioProfiles').collect()).length,
      bud: (await ctx.db.query('learnWeeklyAvailabilityProfiles').collect()).length,
      misc: (await ctx.db.query('learnMisconceptionResolutions').collect()).length,
    }))
    expect(counts).toEqual({ ws: 0, port: 0, bud: 0, misc: 0 })
  })
})

describe('1. Session working state, partial END SESSION & monotonic guards', () => {
  test('persists phase, draft, active minutes across reload, enforces monotonic revision/seconds, and supports partial safe exit', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedSubjectGraph(t, USER_A, { title: 'Linear Algebra', secretRubricCanary: 'CANARY_WS_99' })
    const asA = t.withIdentity(USER_A)

    // Initially null before any save.
    const initial = await asA.query(api.learnM2DailyLoop.getSessionWorkingState, { studySessionId: graph.studySessionId })
    expect(initial).toEqual({ enabled: true, workingState: null })

    // Pre-DB validation rejects oversized draftText (> 24,000 chars).
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'x'.repeat(24_001),
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })).rejects.toThrow(/24000/u)

    // Save rev 1.
    const saved1 = await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Matrix multiplication is associative.',
      draftRevision: 1,
      activeStudySeconds: 360,
      hintTierUsed: 1,
      assistedHelpUsed: true,
      timerState: 'running',
    })
    expect(saved1).toMatchObject({
      enabled: true,
      status: 'saved',
      workingState: {
        studySessionId: graph.studySessionId,
        learningVoidId: graph.learningVoidId,
        phase: 'guided_practice',
        resumePhase: 'guided_practice',
        draftText: 'Matrix multiplication is associative.',
        draftRevision: 1,
        activeStudySeconds: 360,
        activeStudyMinutes: 6,
        hintTierUsed: 1,
        assistedHelpUsed: true,
        timerState: 'running',
        endedPartiallyAt: null,
      },
    })

    // Exact replay is idempotent.
    const replayed = await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Matrix multiplication is associative.',
      draftRevision: 1,
      activeStudySeconds: 360,
      hintTierUsed: 1,
      assistedHelpUsed: true,
      timerState: 'running',
    })
    expect(replayed).toMatchObject({ enabled: true, status: 'replayed' })

    // Conflicting same revision rejected.
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Different draft at rev 1',
      draftRevision: 1,
      activeStudySeconds: 360,
      hintTierUsed: 1,
      assistedHelpUsed: true,
      timerState: 'running',
    })).rejects.toThrow('Conflicting draft revision')

    // Regressing activeStudySeconds rejected.
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Draft rev 2',
      draftRevision: 2,
      activeStudySeconds: 300,
      hintTierUsed: 1,
      assistedHelpUsed: true,
      timerState: 'running',
    })).rejects.toThrow('Active study seconds cannot decrease')

    // Regressing hint tier or clearing assistedHelpUsed rejected.
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Draft rev 2',
      draftRevision: 2,
      activeStudySeconds: 420,
      hintTierUsed: 0,
      assistedHelpUsed: true,
      timerState: 'running',
    })).rejects.toThrow('Hint tier cannot decrease')

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Draft rev 2',
      draftRevision: 2,
      activeStudySeconds: 420,
      hintTierUsed: 1,
      assistedHelpUsed: false,
      timerState: 'running',
    })).rejects.toThrow('Assisted help usage cannot be cleared')

    // Advance to rev 2 then reject stale rev 1.
    vi.setSystemTime(BASE_TIME + 120_000)
    await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Updated matrix explanation with basis vectors.',
      draftRevision: 2,
      activeStudySeconds: 480,
      hintTierUsed: 2,
      assistedHelpUsed: true,
      timerState: 'running',
    })

    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Late stale overwrite',
      draftRevision: 1,
      activeStudySeconds: 500,
      hintTierUsed: 2,
      assistedHelpUsed: true,
      timerState: 'running',
    })).rejects.toThrow('Stale draft revision')

    // Defect 1 guard: endSessionPartially with older draftText or content change and omitted draftRevision MUST reject and leave rev 2 intact.
    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.studySessionId,
      draftText: 'Older rev 1 draft attempting overwrite without revision',
    })).rejects.toThrow('Draft revision is required to update saved draft')

    await expect(asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.studySessionId,
      activeStudySeconds: 540,
    })).rejects.toThrow('Draft revision is required to update saved working state')

    const afterRejectedPartial = await asA.query(api.learnM2DailyLoop.getSessionWorkingState, {
      studySessionId: graph.studySessionId,
    })
    expect(afterRejectedPartial).toMatchObject({
      enabled: true,
      workingState: {
        phase: 'guided_practice',
        draftText: 'Updated matrix explanation with basis vectors.',
        draftRevision: 2,
        activeStudySeconds: 480,
      },
    })

    // Pure pause (omitted draftText & draftRevision) preserves rev 2 draft verbatim and advances revision to 3.
    vi.setSystemTime(BASE_TIME + 200_000)
    const purePause = await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.studySessionId,
    })
    expect(purePause).toMatchObject({
      enabled: true,
      resumable: true,
      workingState: {
        phase: 'paused_partial',
        resumePhase: 'guided_practice',
        draftText: 'Updated matrix explanation with basis vectors.',
        draftRevision: 3,
        activeStudySeconds: 480,
        activeStudyMinutes: 8,
        timerState: 'paused',
        endedPartiallyAt: BASE_TIME + 200_000,
      },
    })

    // Replaying pure pause while already paused is idempotent (keeps rev 3), while stale callers at rev 2/3 are rejected.
    const purePauseReplay = await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.studySessionId,
    })
    expect(purePauseReplay).toMatchObject({
      enabled: true,
      resumable: true,
      workingState: { draftRevision: 3, phase: 'paused_partial' },
    })
    await expect(asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.studySessionId,
      phase: 'guided_practice',
      draftText: 'Stale tab overwrite after pause',
      draftRevision: 3,
      activeStudySeconds: 500,
      hintTierUsed: 2,
      assistedHelpUsed: true,
      timerState: 'running',
    })).rejects.toThrow('Conflicting draft revision')

    // Partial END SESSION with explicit next draftRevision updates active minutes and preserves draft cleanly.
    vi.setSystemTime(BASE_TIME + 240_000)
    const partial = await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.studySessionId,
      draftRevision: 4,
      activeStudySeconds: 540,
    })
    expect(partial).toMatchObject({
      enabled: true,
      resumable: true,
      workingState: {
        phase: 'paused_partial',
        resumePhase: 'guided_practice',
        draftText: 'Updated matrix explanation with basis vectors.',
        draftRevision: 4,
        activeStudySeconds: 540,
        activeStudyMinutes: 9,
        timerState: 'paused',
        endedPartiallyAt: BASE_TIME + 240_000,
      },
    })

    // Simulated reload reads exact saved working state with zero rubric/answer key leaks.
    const reloaded = await asA.query(api.learnM2DailyLoop.getSessionWorkingState, {
      studySessionId: graph.studySessionId,
    })
    expect(reloaded).toMatchObject({
      enabled: true,
      workingState: {
        phase: 'paused_partial',
        resumePhase: 'guided_practice',
        draftText: 'Updated matrix explanation with basis vectors.',
        activeStudySeconds: 540,
        activeStudyMinutes: 9,
      },
    })
    const serialized = JSON.stringify(reloaded)
    expect(serialized).not.toContain('CANARY_WS_99')
    expect(serialized).not.toContain('RUBRIC_SECRET')
    expect(serialized).not.toContain('assessmentRubricSnapshot')
    expect(serialized).not.toContain('criterionResults')
  })
})

describe('2 & 3. Multi-subject portfolio, weekly budget, conflict-free timetable, energy modes & reflow', () => {
  test('schedules >= 2 active subjects + maintenance conflict-free, previews feasibility, applies daily energy mode & reflows missed sessions', async () => {
    const t = convexTest(schema, modules)
    const subjA = await seedSubjectGraph(t, USER_A, {
      title: 'Linear Algebra',
      sessionStartAt: Date.UTC(2026, 11, 13, 9, 0, 0), // Missed yesterday
      sessionEndAt: Date.UTC(2026, 11, 13, 9, 30, 0),
      sessionStatus: 'missed',
      placementKind: 'retained_review',
    })
    const subjB = await seedSubjectGraph(t, USER_A, {
      title: 'Macroeconomics',
      sessionStartAt: Date.UTC(2026, 11, 14, 9, 0, 0), // Occupied Mon 09:00-09:30
      sessionEndAt: Date.UTC(2026, 11, 14, 9, 30, 0),
      sessionStatus: 'planned',
      placementKind: 'learning',
    })
    const subjC = await seedSubjectGraph(t, USER_A, {
      title: 'SQL Retention',
      sessionStartAt: Date.UTC(2026, 11, 13, 11, 0, 0), // Fixed delayed check: MUST NOT be reflowed
      sessionEndAt: Date.UTC(2026, 11, 13, 11, 30, 0),
      sessionStatus: 'missed',
      schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
    })

    const asA = t.withIdentity(USER_A)

    // Configure learner weekly availability budget.
    const savedBudget = await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 240,
      minRestMinutes: 10,
      dailyWindows: [
        { weekday: 1, start: '09:00', end: '11:00' },
        { weekday: 2, start: '09:00', end: '11:00' },
        { weekday: 3, start: '09:00', end: '11:00' },
        { weekday: 4, start: '09:00', end: '11:00' },
      ],
      preferredEnergyMode: 'standard_25',
    })
    expect(savedBudget).toMatchObject({
      enabled: true,
      profile: {
        timezone: 'UTC',
        weeklyMinutesCap: 240,
        effectiveWeeklyBudgetMinutes: 240,
        revision: 1,
      },
    })

    const loadedBudget = await asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})
    expect(loadedBudget).toMatchObject({ enabled: true, configured: true, profile: { weeklyMinutesCap: 240 } })

    // Configure multi-subject portfolio (set Subject C to maintenance first so A+B+C = 120+90+15 = 225 <= 240).
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: subjC.learningVoidId,
      lifecycle: 'maintenance',
      priority: 'low',
      targetWeeklyMinutes: 15,
    })

    const pA = await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: subjA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
    })
    expect(pA).toMatchObject({ enabled: true, profile: { lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 120 } })

    const pB = await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: subjB.learningVoidId,
      lifecycle: 'active',
      priority: 'low',
      targetWeeklyMinutes: 90,
    })
    expect(pB).toMatchObject({ enabled: true, feasibilityImpact: { status: 'fits_within_budget' } })

    // List portfolio returns all 3 owned subjects ordered by lifecycle & priority.
    const portfolio = await asA.query(api.learnM2DailyLoop.listSubjectPortfolio, { nowUtcMs: BASE_TIME })
    expect(portfolio).toMatchObject({ enabled: true })
    if (!portfolio.enabled) throw new Error('Expected enabled portfolio')
    expect(portfolio.subjects.map(s => s.title)).toEqual(['Linear Algebra', 'Macroeconomics', 'SQL Retention'])
    expect(portfolio.subjects[1]!.nextScheduledSession?.studySessionId).toBe(subjB.studySessionId)

    // Compute conflict-free cross-subject timetable across all active & maintenance subjects.
    const ttRes = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, { nowUtcMs: BASE_TIME })
    if (!ttRes.enabled) throw new Error('Expected enabled timetable')
    expect(ttRes.budgetConfigured).toBe(true)
    expect(ttRes.timetable.hasOverlaps).toBe(false)
    const blocks = ttRes.timetable.blocks
    expect(blocks.length).toBeGreaterThanOrEqual(4)
    for (let i = 1; i < blocks.length; i++) {
      expect(blocks[i]!.startAt).toBeGreaterThanOrEqual(blocks[i - 1]!.endAt)
    }
    const scheduledVoidIds = new Set(blocks.map(b => b.learningVoidId))
    expect(scheduledVoidIds.has(String(subjA.learningVoidId))).toBe(true)
    expect(scheduledVoidIds.has(String(subjB.learningVoidId))).toBe(true)
    expect(scheduledVoidIds.has(String(subjC.learningVoidId))).toBe(true)

    // Preview feasibility for enrolling a 4th high-priority subject requiring rebalance.
    const feasibility = await asA.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
      candidateTitle: 'Rust Systems',
      lifecycle: 'active',
      priority: 'high',
      requestedWeeklyMinutes: 60,
    })
    if (!feasibility.enabled) throw new Error('Expected enabled feasibility')
    expect(feasibility.feasibility.status).toBe('requires_rebalance')
    expect(feasibility.feasibility.deficitMinutes).toBe(45)
    expect(feasibility.feasibility.proposedRebalances[0]).toMatchObject({
      learningVoidId: String(subjB.learningVoidId),
      deltaMinutes: -45,
    })

    // Select 15-min Minimum Day energy mode.
    const energy = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'minimum_15',
      localDate: '2026-12-14',
      nowUtcMs: BASE_TIME,
    })
    if (!energy.enabled) throw new Error('Expected enabled energy plan')
    expect(energy.selection).toMatchObject({ localDate: '2026-12-14', mode: 'minimum_15' })
    expect(energy.dailyPlan.targetMinutes).toBe(15)
    expect(energy.dailyPlan.plannedMinutes).toBeLessThanOrEqual(15)

    // Reflow missed sessions across subjects without colliding with Subject B's 09:00-09:30 session,
    // while leaving fixed delayed-check sessions untouched.
    const reflowRes = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      apply: true,
    })
    if (!reflowRes.enabled) throw new Error('Expected enabled reflow')
    expect(reflowRes.applied).toBe(true)
    expect(reflowRes.result.totalReflowed).toBe(1)
    expect(reflowRes.result.reflowedSessions[0]).toMatchObject({
      studySessionId: String(subjA.studySessionId),
      newStartAt: Date.UTC(2026, 11, 14, 9, 40, 0),
      newEndAt: Date.UTC(2026, 11, 14, 10, 10, 0),
    })

    // Verify DB state updated for Subject A and NOT touched for fixed delayed-check Subject C.
    const [updatedA, untouchedC] = await t.run(async ctx => [
      await ctx.db.get(subjA.studySessionId),
      await ctx.db.get(subjC.studySessionId),
    ])
    expect(updatedA).toMatchObject({
      status: 'planned',
      scheduledStartAt: Date.UTC(2026, 11, 14, 9, 40, 0),
      revision: 2,
      auditReasonCode: 'm2_cross_subject_reflow',
    })
    expect(untouchedC).toMatchObject({
      status: 'missed',
      revision: 1,
    })
  })

  test('preserves future reservations past >256 historical completed sessions and fails closed on truncated active blocking inventory', { timeout: 25_000 }, async () => {
    const t = convexTest(schema, modules)
    const futureStart = Date.UTC(2026, 11, 14, 9, 0, 0)
    const futureEnd = Date.UTC(2026, 11, 14, 9, 30, 0)
    const graph = await seedSubjectGraph(t, USER_A, {
      title: 'Organic Chemistry',
      sessionStartAt: futureStart,
      sessionEndAt: futureEnd,
      sessionStatus: 'planned',
    })
    const asA = t.withIdentity(USER_A)

    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 180,
      minRestMinutes: 10,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
    })

    // Seed 260 historical completed sessions in an earlier month (> 256 limit).
    await t.run(async (ctx) => {
      const oldBase = Date.UTC(2026, 8, 1, 9, 0, 0)
      for (let i = 0; i < 260; i++) {
        const startAt = oldBase + i * 3600_000
        await ctx.db.insert('studySessions', {
          userId: USER_A.tokenIdentifier,
          studyPlanRevisionId: graph.studyPlanRevisionId,
          primaryObjectiveId: graph.objectiveId,
          status: 'completed',
          revision: 1,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 30 * 60_000,
          effectiveDurationMinutes: 30,
        })
      }
    })

    const ttRes = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    if (!ttRes.enabled) throw new Error('Expected enabled timetable')
    expect(ttRes.inventoryTruncated).toBe(false)
    expect(ttRes.timetable.inventoryTruncated).toBe(false)
    expect(ttRes.timetable.hasOverlaps).toBe(false)
    // Future 09:00-09:30 session MUST still be reserved and never double-booked.
    const existingBlock = ttRes.timetable.blocks.find(b => b.existingSessionId === String(graph.studySessionId))
    expect(existingBlock).toBeDefined()
    const newBlocks = ttRes.timetable.blocks.filter(b => !b.existingSessionId)
    expect(newBlocks.length).toBeGreaterThan(0)
    for (const block of newBlocks) {
      expect(block.startAt < futureEnd && futureStart < block.endAt).toBe(false)
      expect(block.startAt).toBeGreaterThanOrEqual(futureEnd + 10 * 60_000)
    }

    // Now seed 260 in-horizon planned blocking sessions + 1 missed session to trigger fail-closed truncation (> 256).
    const missedId = await t.run(async (ctx) => {
      for (let i = 0; i < 260; i++) {
        const startAt = Date.UTC(2026, 11, 15, 9, 0, 0) + i * 60_000
        await ctx.db.insert('studySessions', {
          userId: USER_A.tokenIdentifier,
          studyPlanRevisionId: graph.studyPlanRevisionId,
          primaryObjectiveId: graph.objectiveId,
          status: 'planned',
          revision: 1,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 15 * 60_000,
          effectiveDurationMinutes: 15,
        })
      }
      return await ctx.db.insert('studySessions', {
        userId: USER_A.tokenIdentifier,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        primaryObjectiveId: graph.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 13, 9, 30, 0),
        effectiveDurationMinutes: 30,
      })
    })

    const truncatedTt = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    if (!truncatedTt.enabled) throw new Error('Expected enabled timetable')
    expect(truncatedTt.inventoryTruncated).toBe(true)
    expect(truncatedTt.timetable.inventoryTruncated).toBe(true)
    expect(truncatedTt.timetable.blocks.filter(b => !b.existingSessionId)).toHaveLength(0)

    const truncatedReflow = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    if (!truncatedReflow.enabled) throw new Error('Expected enabled reflow')
    expect(truncatedReflow.inventoryTruncated).toBe(true)
    expect(truncatedReflow.applied).toBe(false)
    expect(truncatedReflow.result.totalReflowed).toBe(0)
    expect(await t.run(ctx => ctx.db.get(missedId))).toMatchObject({ status: 'missed', revision: 1 })
  })

  test('reflowCrossSubjectMissedSessions (apply: true) strictly enforces weekly cap alongside existing commitments', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedSubjectGraph(t, USER_A, {
      title: 'Compiler Design',
      sessionStartAt: Date.UTC(2026, 11, 13, 9, 0, 0), // Missed #1 (30m)
      sessionEndAt: Date.UTC(2026, 11, 13, 9, 30, 0),
      sessionStatus: 'missed',
    })
    const missed2Id = await t.run(ctx => ctx.db.insert('studySessions', {
      userId: USER_A.tokenIdentifier,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      primaryObjectiveId: graph.objectiveId,
      status: 'missed',
      revision: 1,
      scheduledStartAt: Date.UTC(2026, 11, 13, 10, 0, 0), // Missed #2 (30m)
      scheduledEndAt: Date.UTC(2026, 11, 13, 10, 30, 0),
      effectiveDurationMinutes: 30,
    }))
    const asA = t.withIdentity(USER_A)

    // 1. 15-min weekly cap -> neither 30m missed session may be reflowed or persisted.
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 15,
      minRestMinutes: 10,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })
    const cap15Res = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    if (!cap15Res.enabled) throw new Error('Expected enabled reflow')
    expect(cap15Res.result.totalReflowed).toBe(0)
    expect(cap15Res.result.unplacedSessions).toEqual([
      { studySessionId: String(graph.studySessionId), learningVoidId: String(graph.learningVoidId), reason: 'weekly_budget_exhausted' },
      { studySessionId: String(missed2Id), learningVoidId: String(graph.learningVoidId), reason: 'weekly_budget_exhausted' },
    ])
    expect(await t.run(ctx => ctx.db.get(graph.studySessionId))).toMatchObject({ status: 'missed', revision: 1 })
    expect(await t.run(ctx => ctx.db.get(missed2Id))).toMatchObject({ status: 'missed', revision: 1 })

    // 2. 45-min weekly cap with 15m already committed in Week 1 -> places exactly 1 (30m) and leaves 2nd unplaced.
    await t.run(ctx => ctx.db.insert('studySessions', {
      userId: USER_A.tokenIdentifier,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      primaryObjectiveId: graph.objectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      scheduledEndAt: Date.UTC(2026, 11, 14, 9, 15, 0),
      effectiveDurationMinutes: 15,
    }))
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 45,
      minRestMinutes: 10,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })
    const cap45Res = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    if (!cap45Res.enabled) throw new Error('Expected enabled reflow')
    expect(cap45Res.applied).toBe(true)
    expect(cap45Res.result.totalReflowed).toBe(1)
    expect(cap45Res.result.reflowedSessions[0]).toMatchObject({
      studySessionId: String(graph.studySessionId),
      durationMinutes: 30,
    })
    expect(cap45Res.result.unplacedSessions).toEqual([
      { studySessionId: String(missed2Id), learningVoidId: String(graph.learningVoidId), reason: 'weekly_budget_exhausted' },
    ])
    expect(await t.run(ctx => ctx.db.get(graph.studySessionId))).toMatchObject({ status: 'planned', revision: 2 })
    expect(await t.run(ctx => ctx.db.get(missed2Id))).toMatchObject({ status: 'missed', revision: 1 })
  })

  test('260 historical completed compact states do not truncate current planning/reflow, and cross-week Sunday-Monday commitments count toward Monday weekly cap', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedSubjectGraph(t, USER_A, {
      title: 'Operating Systems',
      sessionStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 13, 10, 0, 0),
      sessionStatus: 'missed',
    })
    const asA = t.withIdentity(USER_A)
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 60,
      minRestMinutes: 10,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })

    // Seed 260 historical completed sessions WITH valid compact learnSessionStates rows.
    await t.run(async (ctx) => {
      for (let i = 0; i < 260; i++) {
        const startAt = Date.UTC(2025, 0, 1, 8, 0, 0) + i * 3_600_000
        const sessionId = await ctx.db.insert('studySessions', {
          userId: USER_A.tokenIdentifier,
          studyPlanRevisionId: graph.studyPlanRevisionId,
          primaryObjectiveId: graph.objectiveId,
          status: 'completed',
          revision: 1,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 25 * 60_000,
          effectiveDurationMinutes: 25,
          hasCompactState: true,
        })
        await ctx.db.insert('learnSessionStates', {
          userId: USER_A.tokenIdentifier,
          studyPlanRevisionId: graph.studyPlanRevisionId,
          primaryObjectiveId: graph.objectiveId,
          status: 'completed',
          revision: 1,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 25 * 60_000,
          effectiveDurationMinutes: 25,
          sessionId,
          sessionCreatedAt: startAt,
          fixed: false,
        })
      }
    })

    // Planning must NOT truncate on 260 historical completed compact states.
    const tt = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    if (!tt.enabled) throw new Error('Expected enabled timetable')
    expect(tt.inventoryTruncated).toBe(false)
    expect(tt.timetable.blocks.length).toBeGreaterThan(0)

    // Seed a completed Sunday 23:30 - Monday 00:30 UTC session (30m spills into Monday's week).
    await t.run(ctx => ctx.db.insert('studySessions', {
      userId: USER_A.tokenIdentifier,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      primaryObjectiveId: graph.objectiveId,
      status: 'completed',
      revision: 1,
      scheduledStartAt: Date.UTC(2026, 11, 13, 23, 30, 0),
      scheduledEndAt: Date.UTC(2026, 11, 14, 0, 30, 0),
      effectiveDurationMinutes: 60,
    }))

    // Under a 60m cap, the 60m missed session cannot be placed into Monday's week (30 + 60 = 90 > 60).
    const crossWeekReflow = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    if (!crossWeekReflow.enabled) throw new Error('Expected enabled reflow')
    expect(crossWeekReflow.inventoryTruncated).toBe(false)
    expect(crossWeekReflow.result.totalReflowed).toBe(0)
    expect(crossWeekReflow.result.unplacedSessions).toEqual([
      { studySessionId: String(graph.studySessionId), learningVoidId: String(graph.learningVoidId), reason: 'weekly_budget_exhausted' },
    ])
    expect(await t.run(ctx => ctx.db.get(graph.studySessionId))).toMatchObject({ status: 'missed', revision: 1 })
  })
})

describe('4 & 5. Misconception register (#20 isolation) & weekly review summary', () => {
  test('aggregates misconceptions without leaking held-out rubrics/criterionResultsJson and computes weekly review with load easing', async () => {
    const t = convexTest(schema, modules)
    const canary = 'PRIVATE_CANARY_8821'
    const day1Start = Date.UTC(2026, 11, 10, 10, 0, 0) // Thu completed
    const day2Start = Date.UTC(2026, 11, 12, 10, 0, 0) // Sat missed
    const day3Start = Date.UTC(2026, 11, 13, 10, 0, 0) // Sun missed

    const subj = await seedSubjectGraph(t, USER_A, {
      title: 'Calculus II',
      objectiveTitle: 'Integration by Parts',
      sessionStartAt: day1Start,
      sessionEndAt: day1Start + 30 * 60_000,
      sessionStatus: 'completed',
      secretRubricCanary: canary,
    })

    // Seed additional missed sessions on 2 consecutive days + partial working state + mastery records + adversarial attempts.
    const partialSessionId = await t.run(async (ctx) => {
      await ctx.db.insert('studySessions', {
        userId: USER_A.tokenIdentifier,
        studyPlanRevisionId: subj.studyPlanRevisionId,
        primaryObjectiveId: subj.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: day2Start,
        scheduledEndAt: day2Start + 30 * 60_000,
        effectiveDurationMinutes: 30,
      })
      await ctx.db.insert('studySessions', {
        userId: USER_A.tokenIdentifier,
        studyPlanRevisionId: subj.studyPlanRevisionId,
        primaryObjectiveId: subj.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: day3Start,
        scheduledEndAt: day3Start + 30 * 60_000,
        effectiveDurationMinutes: 30,
      })
      const partialId = await ctx.db.insert('studySessions', {
        userId: USER_A.tokenIdentifier,
        studyPlanRevisionId: subj.studyPlanRevisionId,
        primaryObjectiveId: subj.objectiveId,
        status: 'in_progress',
        revision: 1,
        scheduledStartAt: day1Start + 3 * 60 * 60_000,
        scheduledEndAt: day1Start + 3.5 * 60 * 60_000,
        effectiveDurationMinutes: 30,
      })

      // Mastery records (1 independent this week, 1 retained).
      await ctx.db.insert('masteryRecords', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        state: 'retained',
        firstIndependentPassAt: day1Start,
        updatedAt: day1Start,
      })

      // Adversarial independent_application attempts with rubricSnapshot, criterionResultsJson, scorerModel, response.
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        kind: 'independent_application',
        attemptedAt: day1Start,
        idempotencyKey: 'att-1',
        response: `SECRET_LEARNER_RESPONSE_${canary}`,
        criterionResultsJson: JSON.stringify([{ key: `CRIT_${canary}`, awarded: false, reason: `SECRET_${canary}` }]),
        misconceptionTagsJson: JSON.stringify(['sign_error', 'missing_constant_c']),
        rubricSnapshot: JSON.stringify({ answerKey: `ANSWER_KEY_${canary}` }),
        scorerModel: `secret-model-${canary}`,
        guardResponseId: `resp-${canary}`,
      })
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        kind: 'independent_application',
        attemptedAt: day1Start + 60_000,
        idempotencyKey: 'att-2',
        misconceptionTagsJson: JSON.stringify(['sign_error']),
        criterionResultsJson: JSON.stringify([{ key: `CRIT2_${canary}`, awarded: false }]),
      })
      // Held-out measurement_cold attempt (schema-valid!) whose misconception tags MUST NEVER surface!
      const meas = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const measSubmission = (await ctx.db.get(meas.rows.learnResponses))!
      if (
        !('assessmentPins' in measSubmission)
        || measSubmission.assessmentPins.kind !== 'measurement'
        || !('scoringBinding' in measSubmission)
      ) {
        throw new Error('Expected measurement assessment pins in fixture')
      }
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: meas.scope.blueprintRevisionId,
        objectiveId: meas.scope.objectiveId,
        kind: 'measurement_cold',
        attemptedAt: day1Start + 120_000,
        idempotencyKey: 'att-heldout-cold',
        serverScorePercent: 40,
        misconceptionTagsJson: JSON.stringify(['HELD_OUT_CANARY_TAG']),
        submissionId: meas.rows.learnResponses,
        assessmentOpportunityId: meas.rows.learnAssessmentOpportunities,
        measurementStorage: {
          version: 'learn-v2.measurement-storage.v1',
          scope: meas.scope,
          assessmentOpportunityId: meas.rows.learnAssessmentOpportunities,
          submissionId: meas.rows.learnResponses,
          executionId: meas.rows.learnScoringExecutions,
          itemPins: measSubmission.assessmentPins.itemPins,
          scoringBinding: measSubmission.scoringBinding,
          assistanceSnapshot: measSubmission.assistanceSnapshot,
          validitySnapshot: measSubmission.validitySnapshot,
          acceptedAt: day1Start + 119_000,
          scoreCommittedAt: day1Start + 120_000,
          requestedScorerModel: 'fixture-scorer',
          returnedScorerModel: 'fixture-scorer',
        },
      })
      // Malformed misconceptionTagsJson is safely ignored.
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        kind: 'independent_application',
        attemptedAt: day1Start + 180_000,
        idempotencyKey: 'att-malformed',
        misconceptionTagsJson: '{not-valid-json',
      })
      return partialId
    })

    const asA = t.withIdentity(USER_A)
    // Persist 12 active minutes on the partial session on Thursday (day1Start).
    vi.setSystemTime(day1Start + 3.2 * 60 * 60_000)
    await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: partialSessionId,
      draftText: 'Partial integration draft',
      activeStudySeconds: 720, // 12 min
    })

    // Query misconception register on Monday morning (BASE_TIME).
    vi.setSystemTime(BASE_TIME)
    const reg = await asA.query(api.learnM2DailyLoop.getMisconceptionRegister, {})
    if (!reg.enabled) throw new Error('Expected enabled misconception register')
    expect(reg.totalCount).toBe(2)
    expect(reg.activeCount).toBe(2)
    expect(reg.items[0]).toMatchObject({
      tag: 'sign_error',
      recurrenceCount: 2,
      objectiveId: subj.objectiveId,
      objectiveTitle: 'Integration by Parts',
      learningVoidId: subj.learningVoidId,
      subjectTitle: 'Calculus II',
      status: 'active',
    })
    expect(reg.items[1]).toMatchObject({ tag: 'missing_constant_c', recurrenceCount: 1 })

    // Strict #20 allowlist assertion on serialized misconception register.
    const regJson = JSON.stringify(reg)
    expect(regJson).not.toContain(canary)
    expect(regJson).not.toContain('HELD_OUT_CANARY_TAG')
    expect(regJson).not.toContain('criterionResults')
    expect(regJson).not.toContain('rubricSnapshot')
    expect(regJson).not.toContain('assessmentContract')
    expect(regJson).not.toContain('scorerModel')
    const expectedItemKeys = [
      'conceptKey', 'firstSeenAt', 'lastSeenAt', 'learnerNote', 'learningVoidId',
      'objectiveId', 'objectiveTitle', 'recurrenceCount', 'resolutionKey',
      'resolvedAt', 'status', 'subjectTitle', 'tag',
    ]
    expect(Object.keys(reg.items[0]!).sort()).toEqual(expectedItemKeys)

    // Resolve `missing_constant_c` and confirm status tracking + timestamp.
    const resolved = await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'missing_constant_c',
      objectiveId: subj.objectiveId,
      status: 'resolved',
      learnerNote: 'Added constant-of-integration checklist item.',
    })
    if (!resolved.enabled) throw new Error('Expected enabled resolution')
    expect(resolved.resolution).toMatchObject({
      tag: 'missing_constant_c',
      status: 'resolved',
      resolvedAt: BASE_TIME,
      learnerNote: 'Added constant-of-integration checklist item.',
    })

    const activeOnly = await asA.query(api.learnM2DailyLoop.getMisconceptionRegister, { statusFilter: 'active' })
    if (!activeOnly.enabled) throw new Error('Expected enabled register')
    expect(activeOnly.items.map(i => i.tag)).toEqual(['sign_error'])
    expect(activeOnly.resolvedCount).toBe(1)

    // Weekly review summary: completed (30m) + partial (12m) = 42m; 2 consecutive missed days (Sat + Sun) -> suggest easing!
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 240,
      dailyWindows: [
        { weekday: 1, start: '09:00', end: '11:00' },
        { weekday: 2, start: '09:00', end: '11:00' },
      ],
    })
    const review = await asA.query(api.learnM2DailyLoop.getWeeklyReviewSummary, { nowUtcMs: BASE_TIME })
    if (!review.enabled) throw new Error('Expected enabled review')
    expect(review.summary).toMatchObject({
      actualActiveStudyMinutes: 42,
      completedSessionsCount: 1,
      partialSessionsCount: 1,
      completedCapabilitiesCount: 1,
      weeklyCompletedCapabilitiesCount: 1,
      retainedCapabilitiesCount: 1,
      consecutiveMissedDays: 2,
      shouldSuggestEasing: true,
      suggestedWeeklyTargetMinutes: 180,
      easingReason: 'consecutive_missed_days',
    })
    expect(review.summary.topRecurringMisconceptions.map(m => m.tag)).toEqual(['sign_error'])
    const reviewJson = JSON.stringify(review)
    expect(reviewJson).not.toContain(canary)
    expect(reviewJson).not.toContain('HELD_OUT_CANARY_TAG')
    expect(reviewJson).not.toContain('criterionResults')
  })
})

describe('Cross-user isolation, auth & tombstone denial', () => {
  test('denies unauthenticated callers, tombstoned accounts, and User B accessing User A M2 records', async () => {
    const t = convexTest(schema, modules)
    const graphA = await seedSubjectGraph(t, USER_A, { title: 'Alice Quantum' })
    await seedSubjectGraph(t, USER_B, { title: 'Bob Biology' })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    // Unauthenticated denied via Learn V2 access gate.
    await expect(t.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})).rejects.toThrow('Learn V2 access denied')
    await expect(t.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'minimum_15' })).rejects.toThrow('Learn V2 access denied')

    // Seed User A records.
    await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graphA.studySessionId,
      phase: 'orient',
      draftText: 'Alice private draft',
      draftRevision: 1,
      activeStudySeconds: 180,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 90,
    })
    await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'alice_private_tag',
      objectiveId: graphA.objectiveId,
      status: 'active',
      learnerNote: 'Alice private note',
    })

    // User B denied on every User A ID.
    await expect(asB.query(api.learnM2DailyLoop.getSessionWorkingState, { studySessionId: graphA.studySessionId })).rejects.toThrow('Study session not found')
    await expect(asB.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graphA.studySessionId,
      phase: 'orient',
      draftText: 'Hijack',
      draftRevision: 2,
      activeStudySeconds: 200,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })).rejects.toThrow('Study session not found')
    await expect(asB.mutation(api.learnM2DailyLoop.endSessionPartially, { studySessionId: graphA.studySessionId })).rejects.toThrow('Study session not found')
    await expect(asB.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'paused',
      priority: 'low',
    })).rejects.toThrow('Learning Void not found')
    await expect(asB.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      requestedWeeklyMinutes: 60,
    })).rejects.toThrow('Learning Void not found')
    await expect(asB.query(api.learnM2DailyLoop.getMisconceptionRegister, { learningVoidId: graphA.learningVoidId })).rejects.toThrow('Learning Void not found')
    await expect(asB.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'alice_private_tag',
      objectiveId: graphA.objectiveId,
      status: 'resolved',
    })).rejects.toThrow('Objective not found')

    // User B's list/summary views contain zero User A data.
    const regB = await asB.query(api.learnM2DailyLoop.getMisconceptionRegister, {})
    const portB = await asB.query(api.learnM2DailyLoop.listSubjectPortfolio, {})
    const revB = await asB.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {})
    expect(JSON.stringify({ regB, portB, revB })).not.toContain('Alice')
    expect(JSON.stringify({ regB, portB, revB })).not.toContain('alice_private_tag')

    // Account deletion tombstone immediately denies User A.
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_A.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })
    await expect(asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})).rejects.toThrow('Learn V2 access denied')
  })
})

describe('Data export & account deletion coverage (including rollback survival)', () => {
  test('exports all 4 M2 tables with rollback survival + open-assessment redaction, and account deletion drains User A without touching User B', { timeout: 25_000 }, async () => {
    const t = convexTest(schema, modules)
    const graphA = await seedSubjectGraph(t, USER_A, { title: 'Alice Export Subject' })
    const graphB = await seedSubjectGraph(t, USER_B, { title: 'Bob Retained Subject' })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    // Populate all 4 M2 tables for User A and User B.
    for (const [client, graph, label] of [[asA, graphA, 'Alice'], [asB, graphB, 'Bob']] as const) {
      await client.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
        studySessionId: graph.studySessionId,
        phase: 'guided_practice',
        draftText: `${label} working draft`,
        draftRevision: 1,
        activeStudySeconds: 240,
        hintTierUsed: 1,
        assistedHelpUsed: true,
        timerState: 'running',
      })
      await client.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
        learningVoidId: graph.learningVoidId,
        lifecycle: 'active',
        priority: 'high',
        targetWeeklyMinutes: 120,
      })
      await client.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
        timezone: 'UTC',
        weeklyMinutesCap: 180,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '11:00' }],
      })
      await client.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
        tag: `${label.toLowerCase()}_tag`,
        objectiveId: graph.objectiveId,
        status: 'improving',
        learnerNote: `${label} study note`,
      })
    }

    // Rollback M2 flag to false — export & deletion MUST still work!
    m2Flags.enabled = false

    const metaA = await asA.query(api.dataExport.getExportMetadata, {})
    expect(metaA).toMatchObject({
      m2DailyLoopCollections: expect.arrayContaining([
        'learnSessionWorkingState',
        'learnSubjectPortfolioProfiles',
        'learnWeeklyAvailabilityProfiles',
        'learnMisconceptionResolutions',
      ]),
    })

    // Ordinary user without M2 records has zero m2DailyLoopCollections metadata.
    const ORDINARY = { tokenIdentifier: 'https://auth.example.com|m2_ordinary', name: 'Ordinary' }
    await seedOwnerUser(t, ORDINARY)
    const metaOrd = await t.withIdentity(ORDINARY).query(api.dataExport.getExportMetadata, {})
    expect(metaOrd).not.toHaveProperty('m2DailyLoopCollections')

    // Export all 4 M2 collections for User A: owned only, zero User B rows.
    const authId = await authorizeExport(asA)
    for (const collection of [
      'learnSessionWorkingState',
      'learnSubjectPortfolioProfiles',
      'learnWeeklyAvailabilityProfiles',
      'learnMisconceptionResolutions',
    ] as const) {
      const page = await asA.query(api.dataExport.getUserDataPage, {
        authorizationId: authId,
        collection,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page).toHaveLength(1)
      expect(JSON.stringify(page.page)).not.toContain('Bob')
      expect(JSON.stringify(page.page)).not.toContain('storageVersion')
    }

    // Open assessment opportunity redacts draftText and learnerNote in owner export (#20).
    await t.run(async (ctx) => {
      const meas = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      await ctx.db.patch(meas.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        openAt: BASE_TIME - 1_000,
        closeAt: BASE_TIME + 60_000,
        submissionId: undefined,
      })
    })
    const redactedAuthId = await authorizeExport(asA)
    const redactedWsPage = await asA.query(api.dataExport.getUserDataPage, {
      authorizationId: redactedAuthId,
      collection: 'learnSessionWorkingState',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(redactedWsPage.page[0]).toMatchObject({ draftRedactedForAssessment: true })
    expect(redactedWsPage.page[0]).not.toHaveProperty('draftText')

    const redactedMiscPage = await asA.query(api.dataExport.getUserDataPage, {
      authorizationId: redactedAuthId,
      collection: 'learnMisconceptionResolutions',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(redactedMiscPage.page[0]).toMatchObject({ noteRedactedForAssessment: true })
    expect(redactedMiscPage.page[0]).not.toHaveProperty('learnerNote')

    // Account deletion drains all 4 M2 tables for User A while keeping User B intact.
    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: USER_A.tokenIdentifier })
    await drainAccountDeletion(t, USER_A.tokenIdentifier)

    const remaining = await t.run(async ctx => ({
      aWs: await ctx.db.query('learnSessionWorkingState').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      aPort: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      aBud: await ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      aMisc: await ctx.db.query('learnMisconceptionResolutions').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      bWs: await ctx.db.query('learnSessionWorkingState').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).collect(),
      bPort: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).collect(),
      bBud: await ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).collect(),
      bMisc: await ctx.db.query('learnMisconceptionResolutions').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).collect(),
    }))
    expect(remaining.aWs).toEqual([])
    expect(remaining.aPort).toEqual([])
    expect(remaining.aBud).toEqual([])
    expect(remaining.aMisc).toEqual([])
    expect(remaining.bWs).toHaveLength(1)
    expect(remaining.bPort).toHaveLength(1)
    expect(remaining.bBud).toHaveLength(1)
    expect(remaining.bMisc).toHaveLength(1)
  })
})

describe('Stage B security, lineage & per-week cap regressions', () => {
  test('enforces Learn V2 access gate across all 14 endpoints when entitlement is revoked or LEARN_V2_ENABLED is false while keeping export & deletion rollback-accessible', { timeout: 25_000 }, async () => {
    const t = convexTest(schema, modules)
    const graphA = await seedSubjectGraph(t, USER_A, { title: 'Learn V2 Gate Subject' })
    const asA = t.withIdentity(USER_A)

    // Seed one row in every M2 table while entitled so export/deletion rollback access is also verified.
    await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graphA.studySessionId,
      phase: 'orient',
      draftText: 'Authorized draft',
      draftRevision: 1,
      activeStudySeconds: 90,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 90,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 180,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '11:00' }],
    })
    await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'gate_test_tag',
      objectiveId: graphA.objectiveId,
      status: 'active',
      learnerNote: 'Initial note',
    })

    const all14Invocations: Array<() => Promise<unknown>> = [
      () => asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
        studySessionId: graphA.studySessionId,
        phase: 'orient',
        draftText: 'Blocked draft',
        draftRevision: 2,
        activeStudySeconds: 120,
        hintTierUsed: 0,
        assistedHelpUsed: false,
        timerState: 'running',
      }),
      () => asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
        studySessionId: graphA.studySessionId,
      }),
      () => asA.query(api.learnM2DailyLoop.getSessionWorkingState, {
        studySessionId: graphA.studySessionId,
      }),
      () => asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
        learningVoidId: graphA.learningVoidId,
        lifecycle: 'maintenance',
        priority: 'medium',
      }),
      () => asA.query(api.learnM2DailyLoop.listSubjectPortfolio, {}),
      () => asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {}),
      () => asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
        timezone: 'UTC',
        weeklyMinutesCap: 120,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '11:00' }],
      }),
      () => asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {}),
      () => asA.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
        learningVoidId: graphA.learningVoidId,
        lifecycle: 'active',
        priority: 'high',
        requestedWeeklyMinutes: 60,
      }),
      () => asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
        mode: 'standard_25',
      }),
      () => asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
        apply: false,
      }),
      () => asA.query(api.learnM2DailyLoop.getMisconceptionRegister, {}),
      () => asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
        tag: 'gate_test_tag',
        objectiveId: graphA.objectiveId,
        status: 'resolved',
      }),
      () => asA.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {}),
    ]

    // 1. Revoke cohort entitlement -> all 14 endpoints MUST reject with Learn V2 access denied.
    await t.run(async (ctx) => {
      const user = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique()
      await ctx.db.patch(user!._id, {
        learnV2Entitlement: { enabled: false, updatedAt: BASE_TIME + 1_000 },
      })
    })
    expect(all14Invocations).toHaveLength(14)
    for (const invoke of all14Invocations) {
      await expect(invoke()).rejects.toThrow('Learn V2 access denied')
    }

    // 2. Restore entitlement but disable global LEARN_V2_ENABLED -> all 14 endpoints MUST reject.
    await t.run(async (ctx) => {
      const user = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique()
      await ctx.db.patch(user!._id, {
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME + 2_000 },
      })
    })
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    for (const invoke of all14Invocations) {
      await expect(invoke()).rejects.toThrow('Learn V2 access denied')
    }

    // 3. Data export & account deletion MUST remain accessible even with entitlement revoked and LEARN_V2_ENABLED=false.
    await t.run(async (ctx) => {
      const user = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique()
      await ctx.db.patch(user!._id, {
        learnV2Entitlement: { enabled: false, updatedAt: BASE_TIME + 3_000 },
      })
    })
    const exportMeta = await asA.query(api.dataExport.getExportMetadata, {})
    expect(exportMeta).toMatchObject({
      m2DailyLoopCollections: expect.arrayContaining([
        'learnSessionWorkingState',
        'learnSubjectPortfolioProfiles',
        'learnWeeklyAvailabilityProfiles',
        'learnMisconceptionResolutions',
      ]),
    })
    const authId = await authorizeExport(asA)
    const exportedBudget = await asA.query(api.dataExport.getUserDataPage, {
      authorizationId: authId,
      collection: 'learnWeeklyAvailabilityProfiles',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedBudget.page).toHaveLength(1)

    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: USER_A.tokenIdentifier })
    await drainAccountDeletion(t, USER_A.tokenIdentifier)
    const remainingBudget = await t.run(ctx =>
      ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
    )
    expect(remainingBudget).toEqual([])
  })

  test('fails closed on M2 writes without an owner users row and atomically stamps hasM2DailyLoopRecords on every M2 write', { timeout: 25_000 }, async () => {
    const t = convexTest(schema, modules)
    const MISSING_OWNER = {
      tokenIdentifier: 'https://auth.example.com|m2_missing_owner',
      name: 'No User Row',
      email: 'missing@example.com',
    }
    const asMissing = t.withIdentity(MISSING_OWNER)

    // 1. Direct helper guard throws LearnAccessError when owner users row is absent.
    await expect(
      t.run(async (ctx) => {
        await markOwnerHasM2DailyLoopRecords(ctx, MISSING_OWNER.tokenIdentifier)
      }),
    ).rejects.toThrow(LearnAccessError)

    // 2. Registered M2 write mutations reject when authenticated caller has NO users row and persist 0 rows.
    await expect(
      asMissing.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
        timezone: 'UTC',
        weeklyMinutesCap: 180,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '11:00' }],
      }),
    ).rejects.toThrow('Learn V2 access denied')
    await expect(
      asMissing.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'standard_25' }),
    ).rejects.toThrow('Learn V2 access denied')

    const persistedForMissing = await t.run(async ctx => ({
      ws: await ctx.db.query('learnSessionWorkingState').withIndex('by_userId', q => q.eq('userId', MISSING_OWNER.tokenIdentifier)).collect(),
      port: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', MISSING_OWNER.tokenIdentifier)).collect(),
      bud: await ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', MISSING_OWNER.tokenIdentifier)).collect(),
      misc: await ctx.db.query('learnMisconceptionResolutions').withIndex('by_userId', q => q.eq('userId', MISSING_OWNER.tokenIdentifier)).collect(),
    }))
    expect(persistedForMissing).toEqual({ ws: [], port: [], bud: [], misc: [] })

    // 3. Every M2 write stamps users.hasM2DailyLoopRecords === true atomically, enabling rollback export & deletion drain.
    const graphA = await seedSubjectGraph(t, USER_A, { title: 'Atomic Stamp Subject' })
    const asA = t.withIdentity(USER_A)

    const clearFlag = async () => {
      await t.run(async (ctx) => {
        const user = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
          .unique()
        await ctx.db.patch(user!._id, { hasM2DailyLoopRecords: undefined })
      })
    }
    const readFlag = async () => await t.run(async (ctx) => {
      const user = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .unique()
      return user?.hasM2DailyLoopRecords
    })

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graphA.studySessionId,
      phase: 'orient',
      draftText: 'Atomic check',
      draftRevision: 1,
      activeStudySeconds: 60,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })
    expect(await readFlag()).toBe(true)

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graphA.studySessionId,
    })
    expect(await readFlag()).toBe(true)

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graphA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 60,
    })
    expect(await readFlag()).toBe(true)

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 120,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '11:00' }],
    })
    expect(await readFlag()).toBe(true)

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'minimum_15' })
    expect(await readFlag()).toBe(true)

    await clearFlag()
    await asA.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'atomic_stamp_tag',
      objectiveId: graphA.objectiveId,
      status: 'active',
    })
    expect(await readFlag()).toBe(true)

    // Roll back M2 capability -> export & account deletion still drain 100% of rows to 0.
    m2Flags.enabled = false
    const authId = await authorizeExport(asA)
    for (const collection of [
      'learnSessionWorkingState',
      'learnSubjectPortfolioProfiles',
      'learnWeeklyAvailabilityProfiles',
      'learnMisconceptionResolutions',
    ] as const) {
      const page = await asA.query(api.dataExport.getUserDataPage, {
        authorizationId: authId,
        collection,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page).toHaveLength(1)
    }

    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: USER_A.tokenIdentifier })
    await drainAccountDeletion(t, USER_A.tokenIdentifier)
    const afterDrain = await t.run(async ctx => ({
      ws: await ctx.db.query('learnSessionWorkingState').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      port: await ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      bud: await ctx.db.query('learnWeeklyAvailabilityProfiles').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      misc: await ctx.db.query('learnMisconceptionResolutions').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
    }))
    expect(afterDrain).toEqual({ ws: [], port: [], bud: [], misc: [] })
  })

  test('never republishes superseded-plan sessions or paused/archived-subject sessions in timetable or reflow', async () => {
    const t = convexTest(schema, modules)
    const activeGraph = await seedSubjectGraph(t, USER_A, {
      title: 'Active Calculus',
      sessionStartAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 9, 30, 0),
      sessionStatus: 'planned',
    })
    const pausedByVoid = await seedSubjectGraph(t, USER_A, {
      title: 'Paused Void History',
      sessionStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 13, 9, 30, 0),
      sessionStatus: 'missed',
    })
    const pausedByPortfolio = await seedSubjectGraph(t, USER_A, {
      title: 'Paused Portfolio Chemistry',
      sessionStartAt: Date.UTC(2026, 11, 13, 10, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 13, 10, 30, 0),
      sessionStatus: 'missed',
    })
    const archivedGraph = await seedSubjectGraph(t, USER_A, {
      title: 'Archived Latin',
      sessionStartAt: Date.UTC(2026, 11, 13, 11, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 13, 11, 30, 0),
      sessionStatus: 'missed',
    })

    // Supersede activeGraph's rev 1 with rev 2, add current-plan planned & missed sessions on rev 2,
    // and add a superseded missed session on rev 1. Also pause/archive the other subjects.
    const ids = await t.run(async (ctx) => {
      const userId = USER_A.tokenIdentifier
      await ctx.db.patch(activeGraph.studyPlanRevisionId, { status: 'superseded' })
      const supersededMissedId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: activeGraph.studyPlanRevisionId,
        primaryObjectiveId: activeGraph.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 13, 8, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 13, 8, 30, 0),
        timezone: 'UTC',
        offsetMinutes: 0,
        placementKind: 'learning',
        effectiveDurationMinutes: 30,
      })

      const rev2Id = await ctx.db.insert('studyPlanRevisions', {
        userId,
        studyPlanId: activeGraph.studyPlanId,
        learningVoidId: activeGraph.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'active',
        parentRevisionId: activeGraph.studyPlanRevisionId,
        blueprintRevisionId: activeGraph.blueprintRevisionId,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
      await ctx.db.patch(activeGraph.studyPlanId, { activeRevisionId: rev2Id, revision: 2 })

      const currentPlannedId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: rev2Id,
        primaryObjectiveId: activeGraph.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 14, 10, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 14, 10, 30, 0),
        timezone: 'UTC',
        offsetMinutes: 0,
        placementKind: 'learning',
        effectiveDurationMinutes: 30,
      })
      const currentMissedId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: rev2Id,
        primaryObjectiveId: activeGraph.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 13, 14, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 13, 14, 30, 0),
        timezone: 'UTC',
        offsetMinutes: 0,
        placementKind: 'learning',
        effectiveDurationMinutes: 30,
      })

      await ctx.db.patch(pausedByVoid.learningVoidId, { status: 'paused' })
      await ctx.db.patch(archivedGraph.learningVoidId, { status: 'archived' })
      return { supersededMissedId, currentPlannedId, currentMissedId }
    })

    const asA = t.withIdentity(USER_A)
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: pausedByPortfolio.learningVoidId,
      lifecycle: 'paused',
      priority: 'low',
    })
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 300,
      dailyWindows: [
        { weekday: 1, start: '09:00', end: '12:00' },
        { weekday: 2, start: '09:00', end: '12:00' },
      ],
    })

    // 1. Timetable MUST exclude the superseded rev-1 planned session (09:00–09:30) and keep rev-2 (10:00–10:30).
    const tt = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    expect(tt.enabled).toBe(true)
    if (!tt.enabled) return
    const existingIds = tt.timetable.blocks.map(b => b.existingSessionId).filter(Boolean)
    expect(existingIds).not.toContain(String(activeGraph.studySessionId))
    expect(existingIds).toContain(String(ids.currentPlannedId))
    expect(tt.timetable.blocks.some(b => b.learningVoidId === String(pausedByVoid.learningVoidId))).toBe(false)
    expect(tt.timetable.blocks.some(b => b.learningVoidId === String(pausedByPortfolio.learningVoidId))).toBe(false)
    expect(tt.timetable.blocks.some(b => b.learningVoidId === String(archivedGraph.learningVoidId))).toBe(false)

    // 2. Portfolio nextScheduledSession MUST point to current rev-2 planned session, not superseded rev-1.
    const portfolio = await asA.query(api.learnM2DailyLoop.listSubjectPortfolio, { nowUtcMs: BASE_TIME })
    expect(portfolio.enabled).toBe(true)
    if (!portfolio.enabled) return
    const activeItem = portfolio.subjects.find(s => s.learningVoidId === activeGraph.learningVoidId)
    expect(activeItem?.nextScheduledSession?.studySessionId).toBe(ids.currentPlannedId)

    // 3. Reflow with apply: true MUST reflow ONLY activeGraph's current rev-2 missed session,
    //    leaving superseded rev-1, pausedByVoid, pausedByPortfolio, and archivedGraph untouched.
    const reflow = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    expect(reflow.enabled).toBe(true)
    if (!reflow.enabled) return
    expect(reflow.applied).toBe(true)
    expect(reflow.result.reflowedSessions.map(s => s.studySessionId)).toEqual([String(ids.currentMissedId)])

    const persisted = await t.run(async ctx => ({
      currentMissed: await ctx.db.get(ids.currentMissedId),
      supersededMissed: await ctx.db.get(ids.supersededMissedId),
      pausedVoidMissed: await ctx.db.get(pausedByVoid.studySessionId),
      pausedPortMissed: await ctx.db.get(pausedByPortfolio.studySessionId),
      archivedMissed: await ctx.db.get(archivedGraph.studySessionId),
    }))
    expect(persisted.currentMissed?.status).toBe('planned')
    expect(persisted.currentMissed?.revision).toBe(2)
    expect(persisted.supersededMissed?.status).toBe('missed')
    expect(persisted.supersededMissed?.revision).toBe(1)
    expect(persisted.pausedVoidMissed?.status).toBe('missed')
    expect(persisted.pausedVoidMissed?.revision).toBe(1)
    expect(persisted.pausedPortMissed?.status).toBe('missed')
    expect(persisted.pausedPortMissed?.revision).toBe(1)
    expect(persisted.archivedMissed?.status).toBe('missed')
    expect(persisted.archivedMissed?.revision).toBe(1)
  })

  test('enforces per-week committed caps in registered computeCrossSubjectTimetable for 14-day horizons and Tuesday 1-day previews after Monday completion', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedSubjectGraph(t, USER_A, {
      title: 'Per-Week Cap Physics',
      sessionStartAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 10, 0, 0),
      sessionStatus: 'completed',
    })
    const asA = t.withIdentity(USER_A)
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 60,
      dailyWindows: [
        { weekday: 1, start: '09:00', end: '12:00' },
        { weekday: 2, start: '09:00', end: '12:00' },
        { weekday: 3, start: '09:00', end: '12:00' },
      ],
    })

    // 1. 1-day Tuesday preview after 60m already completed on Monday MUST propose 0 new minutes.
    const tuesdayNow = Date.UTC(2026, 11, 15, 8, 0, 0)
    const tuesdayPreview = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: tuesdayNow,
      startLocalDate: '2026-12-15',
      horizonDays: 1,
    })
    expect(tuesdayPreview.enabled).toBe(true)
    if (!tuesdayPreview.enabled) return
    expect(tuesdayPreview.timetable.blocks.filter(b => !b.existingSessionId)).toHaveLength(0)
    expect(tuesdayPreview.timetable.remainingCapacityMinutes).toBe(0)

    const tuesdayEnergy = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'full_45',
      localDate: '2026-12-15',
      nowUtcMs: tuesdayNow,
    })
    expect(tuesdayEnergy.enabled).toBe(true)
    if (!tuesdayEnergy.enabled) return
    expect(tuesdayEnergy.dailyPlan.selectedItems).toHaveLength(0)
    expect(tuesdayEnergy.dailyPlan.plannedMinutes).toBe(0)

    // 2. 14-day preview starting Monday Dec 14 with 60m already completed in Week 1 and 0m in Week 2:
    //    schedules 0 new minutes in Week 1 (60m total in Week 1) and <= 60m in Week 2 (NEVER > 60m in either week!).
    const fourteenDayWithMonDone = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 14,
    })
    expect(fourteenDayWithMonDone.enabled).toBe(true)
    if (!fourteenDayWithMonDone.enabled) return
    const w1New = fourteenDayWithMonDone.timetable.blocks
      .filter(b => !b.existingSessionId && b.localDate >= '2026-12-14' && b.localDate <= '2026-12-20')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    const w2New = fourteenDayWithMonDone.timetable.blocks
      .filter(b => !b.existingSessionId && b.localDate >= '2026-12-21' && b.localDate <= '2026-12-27')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    expect(w1New).toBe(0)
    expect(w2New).toBeLessThanOrEqual(60)
    expect(w2New).toBe(60)

    // 3. Clean 14-day preview with 0 prior sessions under 60m cap: <= 60m in Week 1 AND <= 60m in Week 2.
    await t.run(async (ctx) => {
      await ctx.db.delete(graph.studySessionId)
    })
    const fourteenDayClean = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 14,
    })
    expect(fourteenDayClean.enabled).toBe(true)
    if (!fourteenDayClean.enabled) return
    const cleanW1 = fourteenDayClean.timetable.blocks
      .filter(b => b.localDate >= '2026-12-14' && b.localDate <= '2026-12-20')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    const cleanW2 = fourteenDayClean.timetable.blocks
      .filter(b => b.localDate >= '2026-12-21' && b.localDate <= '2026-12-27')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    expect(cleanW1).toBe(60)
    expect(cleanW2).toBe(60)
  })

  test('enforces canonical hasLearnSessionReflowAuthority on carried sessions and keeps completed subjects non-schedulable while preserving completed weekly minutes', async () => {
    const t = convexTest(schema, modules)
    // 1. Superseded missed session carrying a stale `carriedPlanRevisionId` pointer without canonical reflow authority.
    const carriedGraph = await seedSubjectGraph(t, USER_A, {
      title: 'Carried Authority Subject',
      sessionStartAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 9, 30, 0),
      sessionStatus: 'planned',
    })
    // 2. Completed subject with an active stored portfolio profile (120m), a historical completed Monday session (30m),
    //    and a stray future planned session -> must remain non-schedulable with 0 new allocation & null nextSession,
    //    while its 30m completed session STILL counts against the weekly budget!
    const completedGraph = await seedSubjectGraph(t, USER_A, {
      title: 'Completed Calculus',
      sessionStartAt: Date.UTC(2026, 11, 14, 8, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 8, 30, 0),
      sessionStatus: 'completed',
    })

    const ids = await t.run(async (ctx) => {
      const userId = USER_A.tokenIdentifier
      // Create a new active plan revision (rev 2) for carriedGraph and supersede rev 1.
      await ctx.db.patch(carriedGraph.studyPlanRevisionId, { status: 'superseded' })
      const rev2Id = await ctx.db.insert('studyPlanRevisions', {
        userId,
        learningVoidId: carriedGraph.learningVoidId,
        blueprintRevisionId: carriedGraph.blueprintRevisionId,
        studyPlanId: carriedGraph.studyPlanId,
        revision: 2,
        status: 'active',
        createdAt: BASE_TIME,
      })
      await ctx.db.patch(carriedGraph.studyPlanId, { activeRevisionId: rev2Id })
      // Superseded missed session with matching `carriedPlanRevisionId: rev2Id` (no canonical authority).
      const invalidCarriedMissedId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: carriedGraph.studyPlanRevisionId,
        carriedPlanRevisionId: rev2Id,
        primaryObjectiveId: carriedGraph.objectiveId,
        status: 'missed',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 13, 9, 30, 0),
        timezone: 'UTC',
        effectiveDurationMinutes: 30,
      })

      // Mark completedGraph as completed + give it a stray future planned session + an active 120m profile.
      await ctx.db.patch(completedGraph.learningVoidId, { status: 'completed' })
      const strayFutureId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: completedGraph.studyPlanRevisionId,
        primaryObjectiveId: completedGraph.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: Date.UTC(2026, 11, 14, 11, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 14, 11, 30, 0),
        timezone: 'UTC',
        effectiveDurationMinutes: 30,
      })
      return { invalidCarriedMissedId, strayFutureId }
    })

    const asA = t.withIdentity(USER_A)
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: completedGraph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: carriedGraph.learningVoidId,
      lifecycle: 'active',
      priority: 'medium',
      targetWeeklyMinutes: 60,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 60,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })

    // Reflow must NOT republish the carried-pointer missed session lacking canonical authority.
    const reflow = await asA.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    expect(reflow.enabled).toBe(true)
    if (!reflow.enabled) return
    expect(reflow.result.totalReflowed).toBe(0)
    expect(await t.run(ctx => ctx.db.get(ids.invalidCarriedMissedId))).toMatchObject({ status: 'missed', revision: 1 })

    // Timetable must exclude the completed subject's stray future session AND allocate 0 new minutes to it,
    // while preserving the completed subject's 30m completed session so carriedGraph gets only 30m (60 - 30 = 30).
    const tt = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    expect(tt.enabled).toBe(true)
    if (!tt.enabled) return
    const completedNewBlocks = tt.timetable.blocks.filter(
      b => b.learningVoidId === String(completedGraph.learningVoidId) && !b.existingSessionId,
    )
    expect(completedNewBlocks).toHaveLength(0)
    expect(tt.timetable.blocks.some(b => b.existingSessionId === String(ids.strayFutureId))).toBe(false)
    const carriedAllocated = tt.timetable.blocks
      .filter(b => b.learningVoidId === String(carriedGraph.learningVoidId) && !b.existingSessionId)
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    expect(carriedAllocated).toBe(30)

    // Portfolio must show null nextScheduledSession, 0 unallocated minutes, and only the 30m historical completed session (0 new minutes).
    const portfolio = await asA.query(api.learnM2DailyLoop.listSubjectPortfolio, { nowUtcMs: BASE_TIME })
    expect(portfolio.enabled).toBe(true)
    if (!portfolio.enabled) return
    const completedItem = portfolio.subjects.find(s => s.learningVoidId === completedGraph.learningVoidId)!
    expect(completedItem.nextScheduledSession).toBeNull()
    expect(completedItem.weeklyAllocatedMinutes).toBe(30)
    expect(completedItem.weeklyUnallocatedMinutes).toBe(0)
  })

  test('M2 Exit Blocker 5: aggregates explicitly released ordinary post-seal opportunity-linked misconceptions while strictly excluding measurement, held-out, calibration, pilot, and unreleased/purged attempts', async () => {
    const t = convexTest(schema, modules)
    const subj = await seedSubjectGraph(t, USER_A, {
      title: 'Thermodynamics',
      objectiveTitle: 'Apply the First Law of Thermodynamics',
    })
    const DAY_MS = 24 * 60 * 60 * 1000
    const dayStart = BASE_TIME - 2 * DAY_MS

    await t.run(async (ctx) => {
      const meas = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const baseOpp = (await ctx.db.get(meas.rows.learnAssessmentOpportunities))!
      const baseResp = (await ctx.db.get(meas.rows.learnResponses))!
      if (!('assessmentPins' in baseResp) || baseResp.assessmentPins.kind !== 'measurement' || !('scoringBinding' in baseResp)) {
        throw new Error('Expected measurement fixture rows')
      }

      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId: USER_A.tokenIdentifier,
        studySessionId: subj.studySessionId,
        studyPlanRevisionId: subj.studyPlanRevisionId,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        revision: 1,
        status: 'published',
        inputDigest: 'sha256:thermo-input',
        generatorVersion: 'learn-v2.session-content.v2',
        createdAt: dayStart,
        publishedAt: dayStart,
      })

      const sessionContextPins = {
        kind: 'session' as const,
        studyPlanId: subj.studyPlanId,
        studyPlanRevisionId: subj.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId: subj.studySessionId,
        sessionRevision: 1,
        sessionContentId,
        contentRevision: 1,
        contentInputDigest: 'sha256:thermo-input',
        generatorVersion: 'learn-v2.session-content.v2',
      }
      const sessionAppPins = {
        kind: 'session_application' as const,
        caseId: baseResp.assessmentPins.itemPins.caseId,
        promptDigest: 'sha256:thermo-prompt',
        rubricVersion: 'learn-v2.assessment.v2',
        rubricDigest: 'sha256:thermo-rubric',
        supportManifestDigest: 'sha256:thermo-support',
      }

      const seedSessionOpportunityAttempt = async (opts: {
        tag: string
        key: string
        purposeKind: 'independent_application' | 'retained_transfer' | 'calibration'
        phase: 'scored_fail' | 'scored_pass' | 'submitted_sealed'
        postSealState: 'available' | 'pending' | 'purged' | 'missing'
        pilotScoped?: true
      }) => {
        const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
          userId: USER_A.tokenIdentifier,
          storageVersion: baseOpp.storageVersion,
          createdAt: dayStart,
          evidenceStatus: 'available',
          scopeKind: 'v2',
          learningVoidId: subj.learningVoidId,
          blueprintRevisionId: subj.blueprintRevisionId,
          objectiveId: subj.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: baseOpp.assessmentContractVersion,
          assessmentContractDigest: baseOpp.assessmentContractDigest,
          depth: 'working',
          delayedCheckId: `delayed-check-${opts.key}`,
          contextPins: sessionContextPins,
          purpose: opts.purposeKind === 'independent_application'
            ? { kind: 'independent_application' }
            : opts.purposeKind === 'calibration'
              ? { kind: 'calibration' }
              : {
                  kind: 'retained_transfer',
                  basisAttemptId: await ctx.db.insert('masteryAttempts', {
                    userId: USER_A.tokenIdentifier,
                    blueprintRevisionId: subj.blueprintRevisionId,
                    objectiveId: subj.objectiveId,
                    kind: 'independent_application',
                    attemptedAt: dayStart - DAY_MS,
                    idempotencyKey: `basis-${opts.key}`,
                  }),
                  clock: {
                    protocolVersion: 'learn-v2.delayed-check.v1',
                    schedulingPolicyVersion: 'learn-v2.delayed-check.v1',
                    anchorKind: 'independent_pass',
                    anchorEventId: `anchor-${opts.key}`,
                    anchorAt: dayStart - DAY_MS,
                    timezone: 'UTC',
                    dueLocalDate: '2026-12-12',
                    horizonDays: 7 as const,
                    dueAt: dayStart,
                    openAt: dayStart,
                    closeAt: dayStart + DAY_MS,
                  },
                },
          assessmentPins: opts.purposeKind === 'independent_application'
            ? sessionAppPins
            : opts.purposeKind === 'calibration'
              ? {
                  kind: 'calibration' as const,
                  caseId: sessionAppPins.caseId,
                  promptDigest: sessionAppPins.promptDigest,
                  assessmentContractVersion: baseOpp.assessmentContractVersion,
                  assessmentContractDigest: baseOpp.assessmentContractDigest,
                  supportManifestDigest: sessionAppPins.supportManifestDigest,
                }
              : baseResp.assessmentPins,
          scoringBinding: baseOpp.scoringBinding,
          phase: opts.phase,
          revision: 2,
          eligibilityPolicyVersion: baseOpp.eligibilityPolicyVersion,
          operationalEligibility: 'eligible',
          openAt: dayStart,
          closeAt: dayStart + DAY_MS,
          checkSequence: 0,
          originalSlot: true,
          ...(opts.pilotScoped ? { pilotScoped: true } : {}),
        })

        const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
          userId: USER_A.tokenIdentifier,
          storageVersion: baseOpp.storageVersion,
          createdAt: dayStart,
          learningVoidId: subj.learningVoidId,
          idempotencyKeyHash: `sha256:receipt-${opts.key}`,
          requestDigest: `sha256:req-${opts.key}`,
          commandVersion: baseResp.responseContractVersion,
          target: { assessmentOpportunityId: oppId },
          result: { kind: 'rejected', reasonCode: 'unavailable' },
          expiresAt: dayStart + DAY_MS,
          ...(opts.pilotScoped ? { pilotScoped: true } : {}),
        })

        const submissionId = await ctx.db.insert('learnResponses', {
          userId: USER_A.tokenIdentifier,
          storageVersion: baseResp.storageVersion,
          createdAt: dayStart + 10_000,
          evidenceStatus: 'available',
          acceptedAt: dayStart + 10_000,
          payloadDigest: `sha256:payload-${opts.key}`,
          assistanceSnapshot: baseResp.assistanceSnapshot,
          validitySnapshot: {
            ...baseResp.validitySnapshot,
            status: 'valid',
            masteryEligible: true,
            exclusionReasons: [],
          },
          bodyAvailability: 'available',
          currentEligibility: 'eligible',
          responseContractVersion: baseResp.responseContractVersion,
          disclosurePolicyVersion: baseResp.disclosurePolicyVersion,
          receiptId,
          scopeKind: 'v2',
          learningVoidId: subj.learningVoidId,
          blueprintRevisionId: subj.blueprintRevisionId,
          objectiveId: subj.objectiveId,
          blueprintRecordRevision: 1,
          assessmentContractVersion: baseOpp.assessmentContractVersion,
          assessmentContractDigest: baseOpp.assessmentContractDigest,
          depth: 'working',
          contextPins: sessionContextPins,
          assessmentOpportunityId: oppId,
          deliveryGrantId: meas.rows.learnAssessmentExposures,
          assessmentPins: opts.purposeKind === 'independent_application'
            ? sessionAppPins
            : opts.purposeKind === 'calibration'
              ? {
                  kind: 'calibration' as const,
                  caseId: sessionAppPins.caseId,
                  promptDigest: sessionAppPins.promptDigest,
                  assessmentContractVersion: baseOpp.assessmentContractVersion,
                  assessmentContractDigest: baseOpp.assessmentContractDigest,
                  supportManifestDigest: sessionAppPins.supportManifestDigest,
                }
              : baseResp.assessmentPins,
          scoringBinding: baseResp.scoringBinding,
          baselineEpoch: 'test-epoch.v1',
          flow: 'v2_today',
          ...(opts.pilotScoped ? { pilotScoped: true } : {}),
        })

        const attemptId = await ctx.db.insert('masteryAttempts', {
          userId: USER_A.tokenIdentifier,
          blueprintRevisionId: subj.blueprintRevisionId,
          objectiveId: subj.objectiveId,
          kind: opts.purposeKind,
          attemptedAt: dayStart + 15_000,
          idempotencyKey: `attempt-${opts.key}`,
          serverScorePercent: 60,
          submissionId,
          assessmentOpportunityId: oppId,
          misconceptionTagsJson: JSON.stringify([opts.tag]),
          criterionResultsJson: JSON.stringify([{ key: 'SECRET_CRIT', awarded: false }]),
          ...(opts.pilotScoped ? { pilotScoped: true } : {}),
        })

        await ctx.db.patch(oppId, {
          submissionId,
          authoritativeAttemptId: attemptId,
        })

        if (opts.postSealState === 'available') {
          await ctx.db.insert('learnPostSealTeachingSources', {
            userId: USER_A.tokenIdentifier,
            storageVersion: baseOpp.storageVersion,
            createdAt: dayStart + 16_000,
            postSealStorageVersion: 'learn-v2.post-seal.v1',
            learningVoidId: subj.learningVoidId,
            assessmentOpportunityId: oppId,
            submissionId,
            attemptId,
            sourceDependencyCount: 1,
            evidenceStatus: 'available',
            content: {
              status: 'available',
              payload: {
                feedback: { tier: 'T0', text: 'Check the sign convention for work done by the gas.', citations: [] },
                lesson: null,
              },
              publication: {
                policyVersion: 'learn-v2.post-seal.v1',
                payloadDigest: `sha256:ps-${opts.key}`,
                sourceManifestDigest: 'sha256:thermo-support',
                validationDigest: `sha256:val-${opts.key}`,
                publishedAt: dayStart + 16_000,
              },
            },
            ...(opts.pilotScoped ? { pilotScoped: true } : {}),
          })
        }
        else if (opts.postSealState === 'pending') {
          await ctx.db.insert('learnPostSealTeachingSources', {
            userId: USER_A.tokenIdentifier,
            storageVersion: baseOpp.storageVersion,
            createdAt: dayStart + 16_000,
            postSealStorageVersion: 'learn-v2.post-seal.v1',
            learningVoidId: subj.learningVoidId,
            assessmentOpportunityId: oppId,
            submissionId,
            attemptId,
            sourceDependencyCount: 0,
            evidenceStatus: 'available',
            content: { status: 'pending' },
            ...(opts.pilotScoped ? { pilotScoped: true } : {}),
          })
        }
        else if (opts.postSealState === 'purged') {
          await ctx.db.insert('learnPostSealTeachingSources', {
            userId: USER_A.tokenIdentifier,
            storageVersion: baseOpp.storageVersion,
            createdAt: dayStart + 16_000,
            postSealStorageVersion: 'learn-v2.post-seal.v1',
            learningVoidId: subj.learningVoidId,
            assessmentOpportunityId: oppId,
            submissionId,
            attemptId,
            sourceDependencyCount: 1,
            evidenceStatus: 'evidence_unavailable',
            invalidatedAt: dayStart + 17_000,
            content: {
              status: 'purged',
              reasonCode: 'evidence_unavailable',
              purgedAt: dayStart + 17_000,
            },
            ...(opts.pilotScoped ? { pilotScoped: true } : {}),
          })
        }
      }

      // (a) Explicitly released ordinary post-seal independent_application attempt -> MUST BE AGGREGATED!
      await seedSessionOpportunityAttempt({
        tag: 'work_sign_convention_flip',
        key: 'released-ordinary',
        purposeKind: 'independent_application',
        phase: 'scored_fail',
        postSealState: 'available',
      })

      // (b) Unreleased / pending post-seal -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'UNRELEASED_PENDING_TAG',
        key: 'pending-post-seal',
        purposeKind: 'independent_application',
        phase: 'scored_fail',
        postSealState: 'pending',
      })

      // (c) Still sealed / unscored phase -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'STILL_SEALED_TAG',
        key: 'sealed-unscored',
        purposeKind: 'independent_application',
        phase: 'submitted_sealed',
        postSealState: 'available',
      })

      // (d) Purged post-seal -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'PURGED_POST_SEAL_TAG',
        key: 'purged-post-seal',
        purposeKind: 'independent_application',
        phase: 'scored_fail',
        postSealState: 'purged',
      })

      // (e) Missing post-seal release row -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'MISSING_POST_SEAL_TAG',
        key: 'missing-post-seal',
        purposeKind: 'independent_application',
        phase: 'scored_fail',
        postSealState: 'missing',
      })

      // (f) Held-out retained_transfer -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'HELD_OUT_RETAINED_TRANSFER_TAG',
        key: 'held-out-retained',
        purposeKind: 'retained_transfer',
        phase: 'scored_fail',
        postSealState: 'available',
      })

      // (g) Calibration opportunity -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'CALIBRATION_OPP_TAG',
        key: 'calibration-opp',
        purposeKind: 'calibration',
        phase: 'scored_fail',
        postSealState: 'available',
      })

      // (h) Pilot-scoped opportunity -> MUST STAY EXCLUDED!
      await seedSessionOpportunityAttempt({
        tag: 'PILOT_OPP_TAG',
        key: 'pilot-opp',
        purposeKind: 'independent_application',
        phase: 'scored_fail',
        postSealState: 'available',
        pilotScoped: true,
      })

      // (i) Measurement cold & delayed attempts -> MUST STAY EXCLUDED!
      const measurementBase = {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: meas.scope.blueprintRevisionId,
        objectiveId: meas.scope.objectiveId,
        attemptedAt: dayStart + 20_000,
        serverScorePercent: 50,
        submissionId: meas.rows.learnResponses,
        assessmentOpportunityId: meas.rows.learnAssessmentOpportunities,
        measurementStorage: {
          version: 'learn-v2.measurement-storage.v1' as const,
          scope: meas.scope,
          assessmentOpportunityId: meas.rows.learnAssessmentOpportunities,
          submissionId: meas.rows.learnResponses,
          executionId: meas.rows.learnScoringExecutions,
          itemPins: baseResp.assessmentPins.itemPins,
          scoringBinding: baseResp.scoringBinding,
          assistanceSnapshot: baseResp.assistanceSnapshot,
          validitySnapshot: baseResp.validitySnapshot,
          acceptedAt: dayStart + 19_000,
          scoreCommittedAt: dayStart + 20_000,
          requestedScorerModel: 'fixture-scorer',
          returnedScorerModel: 'fixture-scorer',
        },
      }
      await ctx.db.insert('masteryAttempts', {
        ...measurementBase,
        kind: 'measurement_cold',
        idempotencyKey: 'attempt-measurement_cold',
        misconceptionTagsJson: JSON.stringify(['MEASUREMENT_COLD_CANARY_TAG']),
      })
      await ctx.db.insert('masteryAttempts', {
        ...measurementBase,
        kind: 'measurement_delayed',
        horizonDays: 7,
        idempotencyKey: 'attempt-measurement_delayed',
        misconceptionTagsJson: JSON.stringify(['MEASUREMENT_DELAYED_CANARY_TAG']),
      })

      // (j) Unlinked (no assessmentOpportunityId / submissionId) legacy retained_transfer and calibration attempts
      //     carrying misconception tags MUST be excluded BEFORE branching on assessmentOpportunityId!
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        kind: 'retained_transfer',
        attemptedAt: dayStart + 25_000,
        idempotencyKey: 'attempt-unlinked-retained-transfer',
        serverScorePercent: 55,
        misconceptionTagsJson: JSON.stringify(['UNLINKED_RETAINED_TRANSFER_CANARY_TAG']),
      })
      await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: subj.blueprintRevisionId,
        objectiveId: subj.objectiveId,
        kind: 'calibration',
        attemptedAt: dayStart + 30_000,
        idempotencyKey: 'attempt-unlinked-calibration',
        serverScorePercent: 45,
        misconceptionTagsJson: JSON.stringify(['UNLINKED_CALIBRATION_CANARY_TAG']),
      })
    })

    const asA = t.withIdentity(USER_A)
    const reg = await asA.query(api.learnM2DailyLoop.getMisconceptionRegister, {})
    expect(reg.enabled).toBe(true)
    if (!reg.enabled) return
    expect(reg.items.map(i => i.tag)).toEqual(['work_sign_convention_flip'])
    expect(reg.items[0]).toMatchObject({
      tag: 'work_sign_convention_flip',
      recurrenceCount: 1,
      objectiveId: subj.objectiveId,
      learningVoidId: subj.learningVoidId,
      status: 'active',
    })

    const review = await asA.query(api.learnM2DailyLoop.getWeeklyReviewSummary, { nowUtcMs: BASE_TIME })
    expect(review.enabled).toBe(true)
    if (!review.enabled) return
    expect(review.summary.topRecurringMisconceptions.map(m => m.tag)).toEqual(['work_sign_convention_flip'])

    const combined = JSON.stringify({ reg, review })
    for (const forbidden of [
      'UNRELEASED_PENDING_TAG',
      'STILL_SEALED_TAG',
      'PURGED_POST_SEAL_TAG',
      'MISSING_POST_SEAL_TAG',
      'HELD_OUT_RETAINED_TRANSFER_TAG',
      'CALIBRATION_OPP_TAG',
      'PILOT_OPP_TAG',
      'MEASUREMENT_COLD_CANARY_TAG',
      'MEASUREMENT_DELAYED_CANARY_TAG',
      'UNLINKED_RETAINED_TRANSFER_CANARY_TAG',
      'UNLINKED_CALIBRATION_CANARY_TAG',
      'SECRET_CRIT',
    ]) {
      expect(combined).not.toContain(forbidden)
    }
  })

  test('PR #909 Fix 2: completed sessions stay in weekly capacity accounting while registered computeCrossSubjectTimetable marks completion and selectDailyEnergyMode excludes them from actionable selection', async () => {
    const t = convexTest(schema, modules)
    const asA = t.withIdentity(USER_A)
    const subjA = await seedSubjectGraph(t, USER_A, {
      title: 'Applied Probability',
      objectiveTitle: 'Bayes posterior updating',
      sessionStatus: 'completed',
      sessionStartAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 9, 30, 0),
      placementKind: 'retained_review',
    })
    const subjB = await seedSubjectGraph(t, USER_A, {
      title: 'Distributed Systems',
      objectiveTitle: 'Raft log replication',
      sessionStatus: 'ready',
      sessionStartAt: Date.UTC(2026, 11, 14, 10, 0, 0),
      sessionEndAt: Date.UTC(2026, 11, 14, 10, 25, 0),
      placementKind: 'learning',
    })

    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: subjA.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 30,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: subjB.learningVoidId,
      lifecycle: 'active',
      priority: 'medium',
      targetWeeklyMinutes: 25,
    })
    await asA.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 60,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })

    const tt = await asA.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: Date.UTC(2026, 11, 14, 8, 30, 0),
      startLocalDate: '2026-12-14',
      horizonDays: 7,
    })
    expect(tt.enabled).toBe(true)
    if (!tt.enabled) return

    const doneBlock = tt.timetable.blocks.find(b => b.existingSessionId === String(subjA.studySessionId))
    const openBlock = tt.timetable.blocks.find(b => b.existingSessionId === String(subjB.studySessionId))
    expect(doneBlock).toMatchObject({
      existingSessionId: String(subjA.studySessionId),
      existingSessionStatus: 'completed',
      isCompleted: true,
      durationMinutes: 30,
    })
    expect(openBlock).toMatchObject({
      existingSessionId: String(subjB.studySessionId),
      existingSessionStatus: 'ready',
      durationMinutes: 25,
    })
    expect(openBlock?.isCompleted).toBeUndefined()
    // Weekly capacity still accounts for the 30m completed session + 25m open session (55m / 60m cap -> 5m remaining, 0 new blocks).
    expect(tt.timetable.allocatedMinutes).toBe(55)
    expect(tt.timetable.remainingCapacityMinutes).toBe(5)
    expect(tt.timetable.blocks.filter(b => !b.existingSessionId)).toHaveLength(0)

    // Registered selectDailyEnergyMode excludes completed Subject A and selects open Subject B!
    const energy = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'standard_25',
      localDate: '2026-12-14',
      nowUtcMs: Date.UTC(2026, 11, 14, 8, 30, 0),
    })
    expect(energy.enabled).toBe(true)
    if (!energy.enabled) return
    expect(energy.dailyPlan.selectedItems.map(i => i.existingSessionId)).toEqual([String(subjB.studySessionId)])
    expect(energy.dailyPlan.selectedItems.map(i => i.existingSessionId)).not.toContain(String(subjA.studySessionId))
    expect(energy.dailyPlan.deferredItems.map(i => i.id)).not.toContain(`existing:${String(subjA.studySessionId)}`)

    // Completing Subject B too leaves 0 actionable items and 0 deferred items in selectDailyEnergyMode.
    await t.run(async (ctx) => {
      await ctx.db.patch(subjB.studySessionId, { status: 'completed' })
    })
    const allDoneEnergy = await asA.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'standard_25',
      localDate: '2026-12-14',
      nowUtcMs: Date.UTC(2026, 11, 14, 10, 30, 0),
    })
    expect(allDoneEnergy.enabled).toBe(true)
    if (!allDoneEnergy.enabled) return
    expect(allDoneEnergy.dailyPlan.selectedItems).toEqual([])
    expect(allDoneEnergy.dailyPlan.deferredItems).toEqual([])
    expect(allDoneEnergy.dailyPlan.plannedMinutes).toBe(0)
  })
})
