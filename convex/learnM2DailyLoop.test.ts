/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_M2_DAILY_LOOP_POLICY_VERSION } from '../shared/learn-m2-capabilities'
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
        kind: 'calibration',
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

    // Unauthenticated denied.
    await expect(t.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})).rejects.toThrow('Unauthenticated')
    await expect(t.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, { mode: 'minimum_15' })).rejects.toThrow('Unauthenticated')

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
    await expect(asA.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})).rejects.toThrow('Account deletion is in progress')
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
