import { describe, expect, it } from 'vitest'
import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_POLICY_VERSION,
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
} from '~~/shared/learn-m2-capabilities'
import {
  M2_DEFAULT_MIN_REST_MINUTES,
  M2_MAX_WEEKLY_MINUTES_CAP,
  evaluateSubjectFeasibility,
  validateWeeklyAvailabilityBudget,
} from '~~/shared/learn-m2-timetable'
import {
  LEARN_M2_ICS_EXPORT_VERSION,
  LEARN_M2_ICS_MIME_TYPE,
  buildStudyScheduleIcs,
} from '~~/shared/learn-m2-ics-export'
import { buildVerifiedAcademicTranscript } from '~~/shared/learn-m2-transcript-export'
import {
  LEARN_M2_DAILY_LOOP_ENTRY_ENABLED,
  LearnM2DailyLoopEntry,
} from '~/lib/learn-m2-daily-loop-entry'
import {
  buildAdvanceIdempotencyKey,
  buildFeasibilityTradeoffOptions,
  buildSevenDayRibbon,
  expandDailyWindowsForTargetCap,
  isAccessRefusalError,
  isDisabledEnvelope,
  isLearnM2DailyLoopEnabled,
  isWithdrawnSourceError,
  sanitizeFeasibilityResponse,
  sanitizeIcsExportResponse,
  sanitizeMisconceptionRegisterResponse,
  sanitizePortfolioResponse,
  sanitizeProgressionProposalResponse,
  sanitizeTimetableResponse,
  sanitizeTranscriptExportResponse,
  sanitizeWeeklyBudgetResponse,
  sanitizeWeeklyReviewResponse,
  validateAdvanceNextLevelPayload,
  validateMisconceptionUpdatePayload,
  validateMoveToMaintenancePayload,
  validatePortfolioSettingsPayload,
} from '~/utils/learn-daily-loop'

describe('M2-B daily loop compile-time off-mode gate & contracts', () => {
  it('locks LEARN_M2_DAILY_LOOP_ENTRY_ENABLED to HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop', () => {
    const expected = HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop
    expect(expected).toBe(false)
    expect(LEARN_M2_DAILY_LOOP_ENTRY_ENABLED).toBe(expected)
    expect(isLearnM2DailyLoopEnabled()).toBe(expected)
    expect(LearnM2DailyLoopEntry).toBeNull()
  })

  it('enforces strict allowlist DTO sanitization and strips #20/provider fields (G-03)', () => {
    const forbiddenFields = {
      rubric: 'SECRET RUBRIC',
      answerKey: 'SECRET KEY',
      criterionResults: [{ met: true }],
      gradingWeights: { accuracy: 0.7 },
      assessmentContract: { prompt: 'HELD OUT' },
      generatorVersion: 'provider-v99',
      providerModel: 'gpt-hidden',
    }

    const portfolio = sanitizePortfolioResponse({
      enabled: true,
      ...forbiddenFields,
      subjects: [
        {
          learningVoidId: 'void_1',
          title: 'Applied Probability & Bayes',
          lifecycle: 'active',
          priority: 'high',
          targetWeeklyMinutes: 120,
          weeklyAllocatedMinutes: 120,
          weeklyUnallocatedMinutes: 0,
          nextScheduledSession: null,
          profileRevision: 2,
          ...forbiddenFields,
        },
      ],
      weeklyBudgetSummary: {
        configured: true,
        timezone: 'America/Toronto',
        effectiveWeeklyBudgetMinutes: 300,
        allocatedMinutes: 270,
        remainingCapacityMinutes: 30,
        inventoryTruncated: false,
        ...forbiddenFields,
      },
    })
    expect(portfolio).not.toBeNull()
    const serializedPortfolio = JSON.stringify(portfolio)
    for (const secret of ['SECRET RUBRIC', 'SECRET KEY', 'criterionResults', 'gradingWeights', 'assessmentContract', 'generatorVersion', 'providerModel']) {
      expect(serializedPortfolio).not.toContain(secret)
    }

    const misconceptions = sanitizeMisconceptionRegisterResponse({
      enabled: true,
      totalCount: 1,
      activeCount: 1,
      improvingCount: 0,
      resolvedCount: 0,
      items: [
        {
          resolutionKey: 'base_rate_neglect|obj_1|',
          tag: 'base_rate_neglect',
          objectiveId: 'obj_1',
          objectiveTitle: 'Bayes theorem',
          learningVoidId: 'void_1',
          subjectTitle: 'Applied Probability',
          conceptKey: 'bayes.posterior',
          recurrenceCount: 3,
          firstSeenAt: 1000,
          lastSeenAt: 2000,
          status: 'active',
          resolvedAt: null,
          learnerNote: null,
          ...forbiddenFields,
        },
      ],
      ...forbiddenFields,
    })
    expect(misconceptions?.items).toHaveLength(1)
    expect(JSON.stringify(misconceptions)).not.toContain('SECRET RUBRIC')
    expect(JSON.stringify(misconceptions)).not.toContain('assessmentContract')

    const review = sanitizeWeeklyReviewResponse({
      enabled: true,
      summary: {
        policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
        timezone: 'UTC',
        windowStartLocalDate: '2026-12-08',
        windowEndLocalDate: '2026-12-14',
        plannedMinutes: 270,
        plannedSessionMinutes: 270,
        weeklyBudgetCapMinutes: 300,
        actualActiveStudyMinutes: 195,
        completedSessionsCount: 6,
        partialSessionsCount: 1,
        completedCapabilitiesCount: 2,
        weeklyCompletedCapabilitiesCount: 2,
        retainedCapabilitiesCount: 1,
        consecutiveMissedDays: 2,
        shouldSuggestEasing: true,
        suggestedWeeklyTargetMinutes: 210,
        easingReason: 'consecutive_missed_days',
        inventoryTruncated: false,
        ...forbiddenFields,
      },
    })
    expect(review?.actualActiveStudyMinutes).toBe(195)
    expect(JSON.stringify(review)).not.toContain('SECRET KEY')

    const budget = sanitizeWeeklyBudgetResponse({
      enabled: true,
      configured: true,
      profile: {
        timezone: 'UTC',
        weeklyMinutesCap: 300,
        totalWindowMinutesPerWeek: 300,
        effectiveWeeklyBudgetMinutes: 300,
        minRestMinutes: 10,
        dailyWindows: [{ weekday: 1, start: '18:00', end: '19:00' }],
        preferredEnergyMode: 'standard_25',
        dailyEnergySelection: null,
        revision: 1,
        updatedAt: 1000,
        ...forbiddenFields,
      },
    })
    expect(budget?.weeklyMinutesCap).toBe(300)
    expect(JSON.stringify(budget)).not.toContain('providerModel')

    const timetable = sanitizeTimetableResponse({
      enabled: true,
      budgetConfigured: true,
      inventoryTruncated: false,
      timetable: {
        version: 'learn-v2.m2-timetable.v1',
        timezone: 'UTC',
        windowStartLocalDate: '2026-12-14',
        windowEndLocalDate: '2026-12-20',
        effectiveWeeklyBudgetMinutes: 300,
        allocatedMinutes: 120,
        unallocatedMinutes: 0,
        remainingCapacityMinutes: 180,
        hasOverlaps: false,
        hasNewOverlaps: false,
        hasPersistedConflicts: false,
        persistedConflictCount: 0,
        persistedConflictSessionIds: [],
        detectedExistingConflicts: 0,
        inventoryTruncated: false,
        subjectAllocations: [],
        blocks: [],
        ...forbiddenFields,
      },
    })
    expect(timetable?.timetable.hasOverlaps).toBe(false)
    expect(JSON.stringify(timetable)).not.toContain('rubric')

    const proposal = sanitizeProgressionProposalResponse({
      enabled: true,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      learningVoidId: 'void_1',
      subjectTitle: 'Applied Probability',
      voidStatus: 'completed',
      currentLifecycle: 'active',
      currentLevel: 1,
      currentDepth: 'working',
      progressionStatus: 'ready_for_progression',
      profileRevision: 2,
      parentLearningVoidId: null,
      advancedToLearningVoidId: null,
      readiness: {
        eligibleForProgression: true,
        canAdvanceToNextLevel: true,
        canMoveToMaintenance: true,
        recommendedAction: 'advance_level_n_plus_1',
        blockingReason: null,
        totalObjectiveCount: 4,
        verifiedCapabilityCount: 4,
        independentCount: 2,
        retainedCount: 2,
        carriedConceptCount: 3,
        excludedWithdrawnCount: 0,
        excludedDisputedCount: 0,
        excludedNonExactCount: 1,
        completionRatio: 1,
        ...forbiddenFields,
      },
      verifiedCapabilities: [],
      carriedPrerequisites: [],
      nextLevelProposal: {
        policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
        parentLearningVoidId: 'void_1',
        nextLevel: 2,
        levelTag: 'Level 2',
        baseSubjectTitle: 'Applied Probability',
        proposedTitle: 'Applied Probability — Level 2',
        currentDepth: 'working',
        targetDepth: 'advanced',
        targetDepthTag: 'advanced',
        blueprintDesiredDepth: 'deep',
        recommendedWeeklyMinutes: 120,
        carriedConceptIds: [],
        inheritedPrerequisiteKeys: [],
        carriedPrerequisites: [],
      },
      maintenanceProposal: {
        policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
        fsrsPolicyVersion: 'learn.review-clock.fsrs7.v1',
        scheduleSource: 'fsrs7_clocks',
        recommendedCadenceDays: 14,
        recommendedWeeklyMaintenanceMinutes: 30,
        dueRecallSummary: {
          totalTrackedCapabilities: 4,
          fsrsClockCount: 4,
          dueNowCount: 0,
          dueWithin7DaysCount: 1,
          dueWithin30DaysCount: 3,
          nextRecallDueAtUtcMs: 1_800_000_000_000,
          averageStabilityDays: 14,
          lowestRetrievability: 0.88,
        },
      },
      ...forbiddenFields,
    })
    expect(proposal?.readiness.verifiedCapabilityCount).toBe(4)
    expect('completionRatio' in (proposal!.readiness as unknown as Record<string, unknown>)).toBe(false)
    expect(JSON.stringify(proposal)).not.toContain('SECRET RUBRIC')
  })

  it('validates client-to-server payloads against real Convex/shared limits pre-DB (G-02)', () => {
    expect(() => validatePortfolioSettingsPayload({
      learningVoidId: 'void_1',
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 10,
    })).toThrow(/15 and 2400/)

    expect(() => validatePortfolioSettingsPayload({
      learningVoidId: 'void_1',
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 2500,
    })).toThrow(/15 and 2400/)

    expect(validatePortfolioSettingsPayload({
      learningVoidId: 'void_1',
      lifecycle: 'maintenance',
      priority: 'low',
      targetWeeklyMinutes: 45,
    })).toEqual({
      learningVoidId: 'void_1',
      lifecycle: 'maintenance',
      priority: 'low',
      targetWeeklyMinutes: 45,
    })

    // Misconception tag regex matches convex/learnM2DailyLoop.ts SAFE_MISCONCEPTION_TAG_RE verbatim.
    expect(() => validateMisconceptionUpdatePayload({
      tag: 'Confusing P(A|B) with P(B|A)',
      status: 'active',
    })).toThrow(/safe identifier/)

    expect(() => validateMisconceptionUpdatePayload({
      tag: 'base_rate_neglect',
      status: 'improving',
      learnerNote: 'x'.repeat(1_001),
    })).toThrow(/1000/)

    expect(validateMisconceptionUpdatePayload({
      tag: '  base-rate/neglect:posterior  ',
      status: 'improving',
      learnerNote: 'Practise unseen case next',
    })).toEqual({
      tag: 'base-rate/neglect:posterior',
      status: 'improving',
      learnerNote: 'Practise unseen case next',
    })

    // Expanding Maps validators match shared/learn-m2-expanding-maps.ts limits.
    expect(() => validateMoveToMaintenancePayload({
      learningVoidId: 'void_1',
      maintenanceCadenceDays: 2,
    })).toThrow(/3 and 90/)

    expect(() => validateMoveToMaintenancePayload({
      learningVoidId: 'void_1',
      targetWeeklyMinutes: 300,
    })).toThrow(/15 and 240/)

    expect(() => validateAdvanceNextLevelPayload({
      learningVoidId: 'void_1',
      idempotencyKey: '   ',
      parentLifecycleAfterAdvance: 'maintenance',
    })).toThrow(/idempotencyKey/)

    const key = buildAdvanceIdempotencyKey('void_1', 'maintenance', 'Probability Level 2', 120, 14)
    expect(validateAdvanceNextLevelPayload({
      learningVoidId: 'void_1',
      idempotencyKey: key,
      parentLifecycleAfterAdvance: 'maintenance',
      nextTitle: 'Probability Level 2',
      targetWeeklyMinutes: 120,
      maintenanceCadenceDays: 14,
      expectedProfileRevision: 2,
    }).idempotencyKey).toBe(key)
  })

  it('expands dailyWindows cleanly so raised weekly budget caps always pass validateWeeklyAvailabilityBudget', () => {
    const baseWindows = [
      { weekday: 1, start: '18:00', end: '19:00' },
      { weekday: 2, start: '18:00', end: '19:00' },
      { weekday: 3, start: '18:00', end: '19:00' },
      { weekday: 4, start: '18:00', end: '19:00' },
      { weekday: 5, start: '18:00', end: '19:00' },
    ]
    const expanded = expandDailyWindowsForTargetCap(baseWindows, 345, 'America/Toronto', M2_DEFAULT_MIN_REST_MINUTES)
    const validated = validateWeeklyAvailabilityBudget({
      timezone: 'America/Toronto',
      weeklyMinutesCap: 345,
      dailyWindows: expanded,
      minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
    })
    expect(validated.effectiveWeeklyBudgetMinutes).toBe(345)
    expect(validated.totalWindowMinutesPerWeek).toBeGreaterThanOrEqual(345)
  })

  it('validates RFC 5545 .ics export and Verified Academic Transcript export strictly', () => {
    const validIcs = buildStudyScheduleIcs([
      {
        id: 'sess_1',
        subjectTitle: 'Applied Probability',
        scheduledStartAt: Date.UTC(2026, 11, 14, 18, 30),
        scheduledEndAt: Date.UTC(2026, 11, 14, 18, 55),
        purposeLabel: 'Study session',
      },
    ], { generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0) })

    expect(sanitizeIcsExportResponse({
      version: LEARN_M2_ICS_EXPORT_VERSION,
      filename: 'budds-study-schedule.ics',
      mimeType: LEARN_M2_ICS_MIME_TYPE,
      eventCount: 1,
      icsContent: validIcs,
    })?.eventCount).toBe(1)

    expect(sanitizeIcsExportResponse({
      version: LEARN_M2_ICS_EXPORT_VERSION,
      filename: 'bad.txt',
      mimeType: LEARN_M2_ICS_MIME_TYPE,
      eventCount: 1,
      icsContent: 'not an ics file',
    })).toBeNull()

    const transcript = buildVerifiedAcademicTranscript({
      generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0),
      subjects: [
        {
          learningVoidId: 'void_1',
          subjectTitle: 'Applied Probability & Bayes',
          subjectStatus: 'active',
          capabilities: [
            {
              conceptKey: 'bayes.posterior',
              conceptTitle: 'Posterior updating',
              capabilityKey: 'compute_posterior',
              capabilityTitle: 'Update posterior under shifting base rates',
              proofTier: 'retained',
              verificationSource: 'mastery_ladder_v2',
              independentVerifiedAtUtcMs: Date.UTC(2026, 11, 1, 10, 0),
              retainedVerifiedAtUtcMs: Date.UTC(2026, 11, 10, 10, 0),
              independentPassCount: 1,
              retainedPassCount: 1,
            },
          ],
        },
      ],
    })
    expect(sanitizeTranscriptExportResponse(transcript)?.transcript.summary.totalVerifiedCapabilities).toBe(1)
    // Reject any transcript payload containing extra unallowed #20 keys!
    expect(sanitizeTranscriptExportResponse({
      ...transcript,
      transcript: {
        ...transcript.transcript,
        rubricLeak: 'FORBIDDEN',
      },
    })).toBeNull()
  })

  it('builds deterministic 7-day ribbons, tradeoff options, and error classifications', () => {
    const nowUtcMs = Date.UTC(2026, 11, 14, 14, 0) // Mon Dec 14, 2026
    const ribbon = buildSevenDayRibbon(null, nowUtcMs, 'UTC')
    expect(ribbon).toHaveLength(7)
    expect(ribbon[0]!.localDate).toBe('2026-12-14')
    expect(ribbon[0]!.isToday).toBe(true)

    const feasibility = sanitizeFeasibilityResponse({
      enabled: true,
      feasibility: {
        version: 'learn-v2.m2-timetable.v1',
        status: 'over_capacity',
        effectiveWeeklyBudgetMinutes: 300,
        existingCommittedMinutes: 270,
        candidateRequestedMinutes: 75,
        totalRequestedMinutes: 345,
        remainingMinutesAfterCandidate: 0,
        deficitMinutes: 45,
        additionalWeeklyMinutesNeeded: 45,
        proposedRebalances: [
          {
            learningVoidId: 'void_ds',
            title: 'Distributed Systems',
            priority: 'medium',
            currentWeeklyMinutes: 105,
            proposedWeeklyMinutes: 60,
            deltaMinutes: -45,
          },
        ],
        suggestedLifecycleChanges: [
          {
            learningVoidId: 'void_es',
            title: 'Spanish Reading',
            currentLifecycle: 'maintenance',
            suggestedLifecycle: 'paused',
            minutesFreed: 45,
          },
        ],
      },
    })
    const options = buildFeasibilityTradeoffOptions(feasibility)
    expect(options.map(o => o.kind)).toEqual(['rebalance', 'lifecycle', 'raise_cap'])
    const lifecycleOpt = options.find(o => o.kind === 'lifecycle')
    expect(lifecycleOpt && lifecycleOpt.kind === 'lifecycle' ? lifecycleOpt.changes : []).toHaveLength(1)

    expect(isDisabledEnvelope({ enabled: false, reason: 'm2_daily_loop_disabled' })).toBe(true)
    expect(isAccessRefusalError(new Error('403 Forbidden: LearnAccessError'))).toBe(true)
    expect(isWithdrawnSourceError(new Error('source_lineage_withdrawn'))).toBe(true)
  })

  it('Blocker 1: rejects partial single-subject reductions, builds grouped cumulative lifecycle options only when full deficit is covered, and bounds raise_cap to M2_MAX_WEEKLY_MINUTES_CAP', () => {
    const budget = {
      timezone: 'UTC',
      weeklyMinutesCap: 300,
      minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
      dailyWindows: [
        { weekday: 1, start: '18:00', end: '19:00' },
        { weekday: 2, start: '18:00', end: '19:00' },
        { weekday: 3, start: '18:00', end: '19:00' },
        { weekday: 4, start: '18:00', end: '19:00' },
        { weekday: 5, start: '18:00', end: '19:00' },
      ],
    }
    const existingSubjects = [
      { learningVoidId: 'void_prob', title: 'Applied Probability & Bayes', lifecycle: 'active' as const, priority: 'high' as const, targetWeeklyMinutes: 120 },
      { learningVoidId: 'void_ds', title: 'Distributed Systems', lifecycle: 'active' as const, priority: 'medium' as const, targetWeeklyMinutes: 105 },
      { learningVoidId: 'void_es', title: 'Spanish Reading', lifecycle: 'maintenance' as const, priority: 'low' as const, targetWeeklyMinutes: 45 },
    ]

    // Exact Sol 6.1 @ high over-capacity scenario: 300m budget, 270m committed, 400m paused candidate -> 370m deficit.
    const severeFeasibility = evaluateSubjectFeasibility({
      budget,
      existingSubjects,
      candidate: {
        learningVoidId: 'void_macro',
        title: 'Macroeconomics',
        lifecycle: 'active',
        priority: 'medium',
        requestedWeeklyMinutes: 400,
      },
    })
    expect(severeFeasibility.status).toBe('over_capacity')
    expect(severeFeasibility.deficitMinutes).toBe(370)
    expect(severeFeasibility.proposedRebalances).toHaveLength(1)
    expect(severeFeasibility.proposedRebalances[0]!.deltaMinutes).toBe(-90)

    const severeOptions = buildFeasibilityTradeoffOptions(severeFeasibility)
    // Partial single-subject reduction (105m -> 15m, only 90m freed < 370m deficit) MUST NOT be offered.
    expect(severeOptions.some(o => o.kind === 'rebalance')).toBe(false)
    // Cumulative lifecycle changes only free 270m < 370m deficit -> MUST NOT be offered.
    expect(severeOptions.some(o => o.kind === 'lifecycle')).toBe(false)
    // Raising weekly budget to 670m <= M2_MAX_WEEKLY_MINUTES_CAP covers the full 670m request.
    expect(severeOptions).toHaveLength(1)
    expect(severeOptions[0]).toMatchObject({
      kind: 'raise_cap',
      nextWeeklyMinutesCap: 670,
    })

    // Cumulative lifecycle coverage scenario: 300m budget, 270m committed, 180m candidate -> 150m deficit.
    // Rebalance frees only 90m (< 150m), no single lifecycle change covers 150m (45m, 105m),
    // but grouped cumulative [Spanish Reading (45m) + Distributed Systems (105m)] frees 150m >= 150m.
    const cumulativeFeasibility = evaluateSubjectFeasibility({
      budget,
      existingSubjects,
      candidate: {
        learningVoidId: 'void_macro',
        title: 'Macroeconomics',
        lifecycle: 'active',
        priority: 'medium',
        requestedWeeklyMinutes: 180,
      },
    })
    expect(cumulativeFeasibility.status).toBe('over_capacity')
    expect(cumulativeFeasibility.deficitMinutes).toBe(150)

    const cumulativeOptions = buildFeasibilityTradeoffOptions(cumulativeFeasibility)
    expect(cumulativeOptions.some(o => o.kind === 'rebalance')).toBe(false)
    const groupedLifecycle = cumulativeOptions.find(o => o.kind === 'lifecycle')
    expect(groupedLifecycle).toBeDefined()
    expect(groupedLifecycle?.kind).toBe('lifecycle')
    if (groupedLifecycle?.kind === 'lifecycle') {
      expect(groupedLifecycle.changes.map(c => c.learningVoidId)).toEqual(['void_es', 'void_ds'])
      expect(groupedLifecycle.label).toContain('Spanish Reading')
      expect(groupedLifecycle.label).toContain('Distributed Systems')
      expect(groupedLifecycle.impactLabel).toContain('5h 00m / 5h 00m · 0 overlaps')
    }
    expect(cumulativeOptions.find(o => o.kind === 'raise_cap')).toMatchObject({
      kind: 'raise_cap',
      nextWeeklyMinutesCap: 450,
    })

    // Unresolvable overrun above M2_MAX_WEEKLY_MINUTES_CAP: no option covers deficit -> returns [].
    const impossibleFeasibility = sanitizeFeasibilityResponse({
      enabled: true,
      feasibility: {
        version: 'learn-v2.m2-timetable.v1',
        status: 'over_capacity',
        effectiveWeeklyBudgetMinutes: 300,
        existingCommittedMinutes: 2100,
        candidateRequestedMinutes: 400,
        totalRequestedMinutes: M2_MAX_WEEKLY_MINUTES_CAP + 100,
        remainingMinutesAfterCandidate: 0,
        deficitMinutes: 2200,
        additionalWeeklyMinutesNeeded: 2110,
        proposedRebalances: [
          {
            learningVoidId: 'void_ds',
            title: 'Distributed Systems',
            priority: 'medium',
            currentWeeklyMinutes: 105,
            proposedWeeklyMinutes: 15,
            deltaMinutes: -90,
          },
        ],
        suggestedLifecycleChanges: [
          {
            learningVoidId: 'void_es',
            title: 'Spanish Reading',
            currentLifecycle: 'maintenance',
            suggestedLifecycle: 'paused',
            minutesFreed: 45,
          },
          {
            learningVoidId: 'void_ds',
            title: 'Distributed Systems',
            currentLifecycle: 'active',
            suggestedLifecycle: 'paused',
            minutesFreed: 105,
          },
        ],
      },
    })
    expect(buildFeasibilityTradeoffOptions(impossibleFeasibility)).toEqual([])
  })

  it('preserves existingSessionStatus and isCompleted in sanitizeTimetableResponse', () => {
    const sanitized = sanitizeTimetableResponse({
      enabled: true,
      budgetConfigured: true,
      inventoryTruncated: false,
      timetable: {
        version: 'learn-v2.m2-timetable.v1',
        timezone: 'UTC',
        windowStartLocalDate: '2026-12-14',
        windowEndLocalDate: '2026-12-20',
        effectiveWeeklyBudgetMinutes: 180,
        allocatedMinutes: 55,
        unallocatedMinutes: 0,
        remainingCapacityMinutes: 125,
        hasOverlaps: false,
        hasNewOverlaps: false,
        hasPersistedConflicts: false,
        persistedConflictCount: 0,
        persistedConflictSessionIds: [],
        detectedExistingConflicts: 0,
        inventoryTruncated: false,
        subjectAllocations: [],
        blocks: [
          {
            blockId: 'existing:sess_done',
            learningVoidId: 'void_prob',
            subjectTitle: 'Probability',
            priority: 'high',
            kind: 'retention_review',
            isRetentionCritical: true,
            startAt: Date.UTC(2026, 11, 14, 9, 0),
            endAt: Date.UTC(2026, 11, 14, 9, 30),
            durationMinutes: 30,
            localDate: '2026-12-14',
            offsetMinutes: 0,
            existingSessionId: 'sess_done',
            existingSessionStatus: 'completed',
            isCompleted: true,
          },
          {
            blockId: 'existing:sess_ready',
            learningVoidId: 'void_ds',
            subjectTitle: 'Distributed Systems',
            priority: 'medium',
            kind: 'learning',
            isRetentionCritical: false,
            startAt: Date.UTC(2026, 11, 14, 10, 0),
            endAt: Date.UTC(2026, 11, 14, 10, 25),
            durationMinutes: 25,
            localDate: '2026-12-14',
            offsetMinutes: 0,
            existingSessionId: 'sess_ready',
            existingSessionStatus: 'ready',
          },
        ],
      },
    })
    expect(sanitized?.timetable.blocks[0]).toMatchObject({
      existingSessionId: 'sess_done',
      existingSessionStatus: 'completed',
      isCompleted: true,
    })
    expect(sanitized?.timetable.blocks[1]).toMatchObject({
      existingSessionId: 'sess_ready',
      existingSessionStatus: 'ready',
    })
    expect(sanitized?.timetable.blocks[1]?.isCompleted).toBeUndefined()
  })
})
