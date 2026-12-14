import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { getFunctionName } from 'convex/server'
import { LEARN_M2_DAILY_LOOP_POLICY_VERSION, LEARN_M2_EXPANDING_MAPS_POLICY_VERSION } from '~~/shared/learn-m2-capabilities'
import { LEARN_M2_ICS_EXPORT_VERSION, LEARN_M2_ICS_MIME_TYPE, buildStudyScheduleIcs } from '~~/shared/learn-m2-ics-export'
import { buildVerifiedAcademicTranscript } from '~~/shared/learn-m2-transcript-export'
import DailyLoopEntry from '~/components/learn/daily-loop/DailyLoopEntry.vue'
import type { LearnDailyLoopClient } from '~/composables/useLearnDailyLoop'

const accessAllowedRef = ref(true)
const accessCheckingRef = ref(false)
const accessHookSpy = vi.fn(() => ({
  allowed: computed(() => accessAllowedRef.value),
  checkingAccess: computed(() => accessCheckingRef.value),
}))

mockNuxtImport('useLearnV2Access', () => () => accessHookSpy())
mockNuxtImport('useConvex', () => () => ({
  query: vi.fn(),
  mutation: vi.fn(),
}))

const FIXED_NOW_UTC_MS = Date.UTC(2026, 11, 14, 15, 0) // Monday Dec 14, 2026 15:00 UTC

function makeBaseResponses() {
  const icsContent = buildStudyScheduleIcs([
    {
      id: 'sess_prob_1',
      subjectTitle: 'Applied Probability & Bayes',
      scheduledStartAt: Date.UTC(2026, 11, 14, 18, 30),
      scheduledEndAt: Date.UTC(2026, 11, 14, 18, 55),
      purposeLabel: 'Study session',
    },
  ], { generatedAtUtcMs: FIXED_NOW_UTC_MS })

  const transcript = buildVerifiedAcademicTranscript({
    generatedAtUtcMs: FIXED_NOW_UTC_MS,
    subjects: [
      {
        learningVoidId: 'void_prob',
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
            independentVerifiedAtUtcMs: Date.UTC(2026, 11, 1, 12, 0),
            retainedVerifiedAtUtcMs: Date.UTC(2026, 11, 10, 12, 0),
            independentPassCount: 1,
            retainedPassCount: 1,
          },
        ],
      },
    ],
  })

  return {
    listSubjectPortfolio: {
      enabled: true,
      subjects: [
        {
          learningVoidId: 'void_prob',
          title: 'Applied Probability & Bayes',
          lifecycle: 'active',
          priority: 'high',
          targetWeeklyMinutes: 120,
          weeklyAllocatedMinutes: 120,
          weeklyUnallocatedMinutes: 0,
          nextScheduledSession: {
            studySessionId: 'sess_prob_1',
            scheduledStartAt: Date.UTC(2026, 11, 14, 18, 30),
            scheduledEndAt: Date.UTC(2026, 11, 14, 18, 55),
            status: 'ready',
            placementKind: 'learning',
          },
          profileRevision: 2,
        },
        {
          learningVoidId: 'void_ds',
          title: 'Distributed Systems',
          lifecycle: 'active',
          priority: 'medium',
          targetWeeklyMinutes: 105,
          weeklyAllocatedMinutes: 105,
          weeklyUnallocatedMinutes: 0,
          nextScheduledSession: {
            studySessionId: 'sess_ds_1',
            scheduledStartAt: Date.UTC(2026, 11, 15, 18, 30),
            scheduledEndAt: Date.UTC(2026, 11, 15, 19, 10),
            status: 'planned',
            placementKind: 'learning',
          },
          profileRevision: 1,
        },
        {
          learningVoidId: 'void_es',
          title: 'Spanish Reading',
          lifecycle: 'maintenance',
          priority: 'low',
          targetWeeklyMinutes: 45,
          weeklyAllocatedMinutes: 45,
          weeklyUnallocatedMinutes: 0,
          nextScheduledSession: null,
          profileRevision: 1,
        },
        {
          learningVoidId: 'void_macro',
          title: 'Macroeconomics',
          lifecycle: 'paused',
          priority: 'medium',
          targetWeeklyMinutes: 75,
          weeklyAllocatedMinutes: 0,
          weeklyUnallocatedMinutes: 0,
          nextScheduledSession: null,
          profileRevision: 1,
        },
      ],
      weeklyBudgetSummary: {
        configured: true,
        timezone: 'UTC',
        effectiveWeeklyBudgetMinutes: 300,
        allocatedMinutes: 270,
        remainingCapacityMinutes: 30,
        inventoryTruncated: false,
      },
    },
    getLearnerWeeklyBudget: {
      enabled: true,
      configured: true,
      profile: {
        timezone: 'UTC',
        weeklyMinutesCap: 300,
        totalWindowMinutesPerWeek: 300,
        effectiveWeeklyBudgetMinutes: 300,
        minRestMinutes: 10,
        dailyWindows: [
          { weekday: 1, start: '18:00', end: '19:00' },
          { weekday: 2, start: '18:00', end: '19:00' },
          { weekday: 3, start: '18:00', end: '19:00' },
          { weekday: 4, start: '18:00', end: '19:00' },
          { weekday: 5, start: '18:00', end: '19:00' },
        ],
        preferredEnergyMode: 'standard_25',
        dailyEnergySelection: null,
        revision: 1,
        updatedAt: FIXED_NOW_UTC_MS,
      },
    },
    computeCrossSubjectTimetable: {
      enabled: true,
      budgetConfigured: true,
      inventoryTruncated: false,
      timetable: {
        version: 'learn-v2.m2-timetable.v1',
        timezone: 'UTC',
        windowStartLocalDate: '2026-12-14',
        windowEndLocalDate: '2026-12-20',
        effectiveWeeklyBudgetMinutes: 300,
        allocatedMinutes: 270,
        unallocatedMinutes: 0,
        remainingCapacityMinutes: 30,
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
            blockId: 'existing:sess_prob_1',
            learningVoidId: 'void_prob',
            subjectTitle: 'Applied Probability & Bayes',
            priority: 'high',
            kind: 'learning',
            isRetentionCritical: false,
            startAt: Date.UTC(2026, 11, 14, 18, 30),
            endAt: Date.UTC(2026, 11, 14, 18, 55),
            durationMinutes: 25,
            localDate: '2026-12-14',
            offsetMinutes: 0,
            existingSessionId: 'sess_prob_1',
          },
          {
            blockId: 'planned:void_ds:1',
            learningVoidId: 'void_ds',
            subjectTitle: 'Distributed Systems',
            priority: 'medium',
            kind: 'learning',
            isRetentionCritical: false,
            startAt: Date.UTC(2026, 11, 14, 19, 10),
            endAt: Date.UTC(2026, 11, 14, 19, 30),
            durationMinutes: 20,
            localDate: '2026-12-14',
            offsetMinutes: 0,
          },
          {
            blockId: 'planned:void_ds:2',
            learningVoidId: 'void_ds',
            subjectTitle: 'Distributed Systems',
            priority: 'medium',
            kind: 'learning',
            isRetentionCritical: false,
            startAt: Date.UTC(2026, 11, 15, 18, 30),
            endAt: Date.UTC(2026, 11, 15, 19, 10),
            durationMinutes: 40,
            localDate: '2026-12-15',
            offsetMinutes: 0,
          },
        ],
      },
    },
    getWeeklyReviewSummary: {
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
        completedSessionsCount: 5,
        partialSessionsCount: 1,
        completedCapabilitiesCount: 2,
        weeklyCompletedCapabilitiesCount: 2,
        retainedCapabilitiesCount: 1,
        topRecurringMisconceptions: [],
        consecutiveMissedDays: 2,
        shouldSuggestEasing: true,
        suggestedWeeklyTargetMinutes: 210,
        easingReason: 'consecutive_missed_days',
        inventoryTruncated: false,
      },
    },
    getMisconceptionRegister: {
      enabled: true,
      totalCount: 3,
      activeCount: 1,
      improvingCount: 1,
      resolvedCount: 1,
      items: [
        {
          resolutionKey: 'base_rate_neglect|obj_bayes|',
          tag: 'base_rate_neglect',
          objectiveId: 'obj_bayes',
          objectiveTitle: 'Conditional probability and Bayes updating',
          learningVoidId: 'void_prob',
          subjectTitle: 'Applied Probability & Bayes',
          conceptKey: 'bayes.posterior',
          recurrenceCount: 3,
          firstSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 5,
          lastSeenAt: FIXED_NOW_UTC_MS - 86_400_000,
          status: 'active',
          resolvedAt: null,
          learnerNote: null,
        },
        {
          resolutionKey: 'raft_uncommitted_log|obj_raft|',
          tag: 'raft_uncommitted_log',
          objectiveId: 'obj_raft',
          objectiveTitle: 'Consensus and log replication',
          learningVoidId: 'void_ds',
          subjectTitle: 'Distributed Systems',
          conceptKey: null,
          recurrenceCount: 2,
          firstSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 4,
          lastSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 2,
          status: 'improving',
          resolvedAt: null,
          learnerNote: 'Passed 1 unseen check',
        },
        {
          resolutionKey: 'tcp_cwnd_off_by_one|obj_tcp|',
          tag: 'tcp_cwnd_off_by_one',
          objectiveId: 'obj_tcp',
          objectiveTitle: 'TCP congestion control',
          learningVoidId: 'void_ds',
          subjectTitle: 'Distributed Systems',
          conceptKey: null,
          recurrenceCount: 1,
          firstSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 10,
          lastSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 6,
          status: 'resolved',
          resolvedAt: FIXED_NOW_UTC_MS - 86_400_000 * 3,
          learnerNote: null,
        },
      ],
    },
    previewSubjectFeasibility: {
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
    },
    exportStudyScheduleIcs: {
      version: LEARN_M2_ICS_EXPORT_VERSION,
      filename: 'budds-study-schedule.ics',
      mimeType: LEARN_M2_ICS_MIME_TYPE,
      eventCount: 1,
      icsContent,
    },
    exportVerifiedAcademicTranscript: transcript,
    getMissionProgressionProposal: {
      enabled: true,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      learningVoidId: 'void_prob',
      subjectTitle: 'Applied Probability & Bayes',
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
        excludedNonExactCount: 0,
        completionRatio: 1,
      },
      verifiedCapabilities: [],
      carriedPrerequisites: [
        {
          conceptId: 'concept_1',
          conceptKey: 'bayes.posterior',
          conceptLabel: 'Posterior updating',
          capabilityId: 'cap_1',
          capabilityKey: 'compute_posterior',
          capabilityOperation: 'Update posterior under shifting base rates',
          proofTier: 'retained',
          sourceObjectiveId: 'obj_1',
          sourceMappingId: 'map_1',
        },
      ],
      nextLevelProposal: {
        policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
        parentLearningVoidId: 'void_prob',
        nextLevel: 2,
        levelTag: 'Level 2',
        baseSubjectTitle: 'Applied Probability & Bayes',
        proposedTitle: 'Applied Probability & Bayes — Level 2',
        currentDepth: 'working',
        targetDepth: 'advanced',
        targetDepthTag: 'advanced',
        blueprintDesiredDepth: 'deep',
        recommendedWeeklyMinutes: 120,
        carriedConceptIds: ['concept_1'],
        inheritedPrerequisiteKeys: ['bayes.posterior'],
        carriedPrerequisites: [
          {
            conceptId: 'concept_1',
            conceptKey: 'bayes.posterior',
            conceptLabel: 'Posterior updating',
            capabilityId: 'cap_1',
            capabilityKey: 'compute_posterior',
            capabilityOperation: 'Update posterior under shifting base rates',
            proofTier: 'retained',
            sourceObjectiveId: 'obj_1',
            sourceMappingId: 'map_1',
          },
        ],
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
          nextRecallDueAtUtcMs: FIXED_NOW_UTC_MS + 86_400_000 * 5,
          averageStabilityDays: 14,
          lowestRetrievability: 0.91,
        },
      },
    },
  }
}

function createMockClient(
  overrides: {
    queryHandlers?: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>
    mutationHandlers?: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>
  } = {},
) {
  const base = makeBaseResponses()
  const queryCalls: Array<{ name: string, args: Record<string, unknown> }> = []
  const mutationCalls: Array<{ name: string, args: Record<string, unknown> }> = []

  const query = vi.fn(async (ref: unknown, args: Record<string, unknown>) => {
    const fnName = getFunctionName(ref as never)
    const shortName = fnName.split(':').pop() ?? fnName
    queryCalls.push({ name: fnName, args })
    if (overrides.queryHandlers?.[fnName]) {
      return await overrides.queryHandlers[fnName]!(args)
    }
    if (overrides.queryHandlers?.[shortName]) {
      return await overrides.queryHandlers[shortName]!(args)
    }
    if (shortName in base) {
      return structuredClone(base[shortName as keyof typeof base])
    }
    throw new Error(`Unexpected query: ${fnName}`)
  })

  const mutation = vi.fn(async (ref: unknown, args: Record<string, unknown>) => {
    const fnName = getFunctionName(ref as never)
    const shortName = fnName.split(':').pop() ?? fnName
    mutationCalls.push({ name: fnName, args })
    if (overrides.mutationHandlers?.[fnName]) {
      return await overrides.mutationHandlers[fnName]!(args)
    }
    if (overrides.mutationHandlers?.[shortName]) {
      return await overrides.mutationHandlers[shortName]!(args)
    }
    if (shortName === 'selectDailyEnergyMode') {
      const mode = args.mode as 'full_45' | 'standard_25' | 'minimum_15'
      const mins = mode === 'full_45' ? 45 : mode === 'minimum_15' ? 15 : 25
      return {
        enabled: true,
        selection: { localDate: '2026-12-14', mode, selectedAt: FIXED_NOW_UTC_MS },
        inventoryTruncated: false,
        dailyPlan: {
          version: 'learn-v2.m2-timetable.v1',
          localDate: '2026-12-14',
          mode,
          targetMinutes: mins,
          plannedMinutes: mins,
          preservedRetentionCount: 0,
          selectedItems: [
            {
              id: 'existing:sess_prob_1',
              learningVoidId: 'void_prob',
              subjectTitle: 'Applied Probability & Bayes',
              priority: 'high',
              kind: 'learning',
              isRetentionCritical: false,
              startAt: Date.UTC(2026, 11, 14, 18, 30),
              endAt: Date.UTC(2026, 11, 14, 18, 30) + mins * 60_000,
              plannedMinutes: mins,
              originalDurationMinutes: 25,
              compacted: mode === 'minimum_15',
              existingSessionId: 'sess_prob_1',
            },
          ],
          deferredItems: mode === 'minimum_15'
            ? [{ id: 'planned:void_ds:1', learningVoidId: 'void_ds', subjectTitle: 'Distributed Systems', priority: 'medium', kind: 'learning', isRetentionCritical: false, originalDurationMinutes: 20, deferredReason: 'energy_budget_trim' }]
            : [],
          guiltFreeMessage: mode === 'minimum_15'
            ? 'Showing your focused 15-minute minimum day. Retention comes first, and deferred blocks stay safely queued.'
            : 'Plan updated cleanly with zero penalty.',
        },
      }
    }
    if (shortName === 'reflowCrossSubjectMissedSessions') {
      return {
        enabled: true,
        applied: args.apply !== false,
        inventoryTruncated: false,
        result: {
          version: 'learn-v2.m2-timetable.v1',
          timezone: 'UTC',
          reflowedSessions: [
            {
              studySessionId: 'sess_missed_1',
              learningVoidId: 'void_ds',
              subjectTitle: 'Distributed Systems',
              previousStartAt: Date.UTC(2026, 11, 13, 18, 0),
              newStartAt: Date.UTC(2026, 11, 17, 19, 15),
              newEndAt: Date.UTC(2026, 11, 17, 19, 40),
              localDate: '2026-12-17',
              offsetMinutes: 0,
              durationMinutes: 25,
            },
          ],
          unplacedSessions: [],
          totalReflowed: 1,
          totalUnplaced: 0,
          hasOverlaps: false,
          inventoryTruncated: false,
        },
      }
    }
    if (shortName === 'upsertSubjectPortfolioSettings') {
      return {
        enabled: true,
        profile: {
          learningVoidId: args.learningVoidId,
          lifecycle: args.lifecycle,
          priority: args.priority,
          targetWeeklyMinutes: args.targetWeeklyMinutes ?? null,
          revision: 3,
          updatedAt: FIXED_NOW_UTC_MS,
        },
        feasibilityImpact: base.previewSubjectFeasibility.feasibility,
      }
    }
    if (shortName === 'upsertLearnerWeeklyBudget') {
      return {
        enabled: true,
        profile: {
          timezone: args.timezone,
          weeklyMinutesCap: args.weeklyMinutesCap,
          totalWindowMinutesPerWeek: args.weeklyMinutesCap,
          effectiveWeeklyBudgetMinutes: args.weeklyMinutesCap,
          minRestMinutes: args.minRestMinutes ?? 10,
          dailyWindows: args.dailyWindows,
          preferredEnergyMode: args.preferredEnergyMode ?? 'standard_25',
          dailyEnergySelection: null,
          revision: 2,
          updatedAt: FIXED_NOW_UTC_MS,
        },
      }
    }
    if (shortName === 'updateMisconceptionStatus') {
      return {
        enabled: true,
        resolution: {
          resolutionKey: `${String(args.tag).toLowerCase()}|${args.objectiveId ?? ''}|`,
          tag: args.tag,
          objectiveId: args.objectiveId ?? null,
          learningVoidId: 'void_prob',
          conceptKey: args.conceptKey ?? null,
          status: args.status,
          resolvedAt: args.status === 'resolved' ? FIXED_NOW_UTC_MS : null,
          learnerNote: args.learnerNote ?? null,
          revision: 2,
          updatedAt: FIXED_NOW_UTC_MS,
        },
      }
    }
    if (shortName === 'moveMissionToMaintenance') {
      return {
        enabled: true,
        policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
        learningVoidId: args.learningVoidId,
        profile: {
          learningVoidId: args.learningVoidId,
          lifecycle: 'maintenance',
          priority: 'high',
          targetWeeklyMinutes: args.targetWeeklyMinutes ?? 30,
          progressionLevel: 1,
          progressionStatus: 'maintenance',
          parentLearningVoidId: null,
          advancedToLearningVoidId: null,
          maintenanceCadenceDays: args.maintenanceCadenceDays ?? 14,
          targetDepth: 'working',
          carriedConceptKeys: [],
          revision: 3,
          updatedAt: FIXED_NOW_UTC_MS,
        },
        maintenanceSchedule: base.getMissionProgressionProposal.maintenanceProposal,
      }
    }
    if (shortName === 'advanceMissionToNextLevel') {
      return {
        enabled: true,
        policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
        replayed: false,
        parentLearningVoidId: args.learningVoidId,
        childLearningVoidId: 'void_prob_l2',
        childBlueprintRevisionId: 'bp_l2',
        parentProfile: {
          learningVoidId: args.learningVoidId,
          lifecycle: args.parentLifecycleAfterAdvance,
          priority: 'high',
          targetWeeklyMinutes: 30,
          progressionLevel: 1,
          progressionStatus: 'advanced',
          parentLearningVoidId: null,
          advancedToLearningVoidId: 'void_prob_l2',
          maintenanceCadenceDays: 14,
          targetDepth: 'working',
          carriedConceptKeys: [],
          revision: 3,
          updatedAt: FIXED_NOW_UTC_MS,
        },
        childProfile: {
          learningVoidId: 'void_prob_l2',
          lifecycle: 'active',
          priority: 'high',
          targetWeeklyMinutes: 120,
          progressionLevel: 2,
          progressionStatus: 'in_progress',
          parentLearningVoidId: args.learningVoidId,
          advancedToLearningVoidId: null,
          maintenanceCadenceDays: null,
          targetDepth: 'advanced',
          carriedConceptKeys: ['bayes.posterior'],
          revision: 1,
          updatedAt: FIXED_NOW_UTC_MS,
        },
        nextLevelSpec: base.getMissionProgressionProposal.nextLevelProposal,
        inheritedConceptMappings: [],
        skippedCapabilitiesCount: { withdrawn: 0, disputed: 0, nonExactOrUnmapped: 0 },
      }
    }
    throw new Error(`Unexpected mutation: ${fnName}`)
  })

  return {
    client: { query, mutation } as LearnDailyLoopClient,
    query,
    mutation,
    queryCalls,
    mutationCalls,
  }
}

describe('M2-B Personal University Split-Horizon Desk UI', () => {
  beforeEach(() => {
    accessAllowedRef.value = true
    accessCheckingRef.value = false
    accessHookSpy.mockClear()
  })

  it('renders nothing and fires 0 Convex queries/mutations in default off-mode and explicit enabled:false', async () => {
    const mockDefault = createMockClient()
    const wrapperDefault = await mountSuspended(DailyLoopEntry, {
      props: { client: mockDefault.client },
    })
    await flushPromises()
    expect(wrapperDefault.find('[data-testid="daily-loop-split-horizon"]').exists()).toBe(false)
    expect(wrapperDefault.html().replace(/<!--[\s\S]*?-->/g, '').trim()).toBe('')
    expect(mockDefault.query).not.toHaveBeenCalled()
    expect(mockDefault.mutation).not.toHaveBeenCalled()
    expect(accessHookSpy).not.toHaveBeenCalled()
    wrapperDefault.unmount()

    const mockExplicitOff = createMockClient()
    const wrapperOff = await mountSuspended(DailyLoopEntry, {
      props: { enabled: false, client: mockExplicitOff.client },
    })
    await flushPromises()
    expect(wrapperOff.find('[data-testid="daily-loop-split-horizon"]').exists()).toBe(false)
    expect(mockExplicitOff.query).not.toHaveBeenCalled()
    expect(mockExplicitOff.mutation).not.toHaveBeenCalled()
    expect(accessHookSpy).not.toHaveBeenCalled()
    wrapperOff.unmount()
  })

  it('preserves omitted optional boolean prop semantics (G-08) by delegating to useLearnV2Access when allowed/checkingAccess are omitted', async () => {
    const mock = createMockClient()
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(accessHookSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="daily-loop-split-horizon"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="daily-loop-today-title"]').text()).toContain('Applied Probability & Bayes')
    wrapper.unmount()
  })

  it('disables all gated CTAs and fires 0 daily-loop queries while checkingAccess is pending (G-06, G-08)', async () => {
    const mock = createMockClient()
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: false,
        checkingAccess: true,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="daily-loop-access-pending"]').text()).toContain('Checking access')
    expect(mock.query).not.toHaveBeenCalled()
    expect(mock.mutation).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="daily-loop-export-ics"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="daily-loop-empty-resume-cta"]').attributes('disabled')).toBeDefined()

    // Even when allowed is already true during a background re-check, checkingAccess MUST keep CTAs disabled
    await wrapper.setProps({ allowed: true, checkingAccess: true })
    await flushPromises()
    expect(mock.query).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="daily-loop-export-ics"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="daily-loop-empty-resume-cta"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('supports Today briefing, 1-tap energy mode switch, missed-session reflow, keep-for-later, and RFC 5545 .ics export', async () => {
    const mock = createMockClient()
    const downloads: Array<{ filename: string, content: string, mimeType: string }> = []
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        todaySessionTitle: 'Posterior updating with shifting base rates',
        downloadHandler: (filename, content, mimeType) => {
          downloads.push({ filename, content, mimeType })
          return true
        },
      },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="daily-loop-index-budget"]').text()).toContain('4h 30m / 5h 00m weekly budget · 0 overlaps')
    expect(wrapper.get('[data-testid="daily-loop-today-title"]').text()).toBe('Posterior updating with shifting base rates')
    expect(wrapper.findAll('[data-testid^="daily-loop-ribbon-day-"]')).toHaveLength(7)

    // 1-tap energy switch to 15m Minimum Day
    await wrapper.get('[data-testid="daily-loop-energy-minimum_15"]').trigger('click')
    await flushPromises()
    expect(mock.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:selectDailyEnergyMode',
      args: { mode: 'minimum_15', localDate: '2026-12-14', nowUtcMs: FIXED_NOW_UTC_MS },
    })
    expect(wrapper.get('[data-testid="daily-loop-start-cta"]').text()).toContain('Start 15m Minimum Day')
    expect(wrapper.get('[data-testid="daily-loop-energy-minimum_15"]').attributes('aria-pressed')).toBe('true')

    // Start session CTA emits start-session cleanly
    await wrapper.get('[data-testid="daily-loop-start-cta"]').trigger('click')
    expect(wrapper.emitted('start-session')?.[0]).toEqual([
      { learningVoidId: 'void_prob', studySessionId: 'sess_prob_1', plannedMinutes: 15 },
    ])

    // Missed-session reflow strip accept
    expect(wrapper.find('[data-testid="daily-loop-reflow-strip"]').exists()).toBe(true)
    await wrapper.get('[data-testid="daily-loop-reflow-accept"]').trigger('click')
    await flushPromises()
    expect(mock.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:reflowCrossSubjectMissedSessions',
      args: { nowUtcMs: FIXED_NOW_UTC_MS, horizonDays: 14, apply: true },
    })
    expect(wrapper.get('[data-testid="daily-loop-reflow-heading"]').text()).toContain('Moved Distributed Systems')

    // .ics export trigger verifies non-empty RFC 5545 output & safe Blob download
    await wrapper.get('[data-testid="daily-loop-export-ics"]').trigger('click')
    await flushPromises()
    expect(downloads).toHaveLength(1)
    expect(downloads[0]!.filename).toBe('budds-study-schedule.ics')
    expect(downloads[0]!.mimeType).toBe(LEARN_M2_ICS_MIME_TYPE)
    expect(downloads[0]!.content).toContain('BEGIN:VCALENDAR')
    expect(downloads[0]!.content).toContain('END:VCALENDAR')
    expect(wrapper.get('[data-testid="daily-loop-ics-status"]').text()).toContain('budds-study-schedule.ics')
    wrapper.unmount()
  })

  it('supports Keep for later deferral and truthful unplaced reflow states', async () => {
    const mock = createMockClient({
      mutationHandlers: {
        reflowCrossSubjectMissedSessions: () => ({
          enabled: true,
          applied: true,
          inventoryTruncated: false,
          result: {
            version: 'learn-v2.m2-timetable.v1',
            timezone: 'UTC',
            reflowedSessions: [],
            unplacedSessions: [
              { studySessionId: 'sess_m1', learningVoidId: 'void_ds', reason: 'weekly_budget_exhausted' },
            ],
            totalReflowed: 0,
            totalUnplaced: 1,
            hasOverlaps: false,
            inventoryTruncated: false,
          },
        }),
      },
    })
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapper.get('[data-testid="daily-loop-reflow-defer"]').trigger('click')
    expect(wrapper.get('[data-testid="daily-loop-reflow-heading"]').text()).toContain('Kept open sessions in backlog')
    expect(wrapper.find('[data-testid="daily-loop-reflow-accept"]').exists()).toBe(false)
    wrapper.unmount()

    const wrapperUnplaced = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperUnplaced.get('[data-testid="daily-loop-reflow-accept"]').trigger('click')
    await flushPromises()
    expect(wrapperUnplaced.get('[data-testid="daily-loop-reflow-body"]').text()).toContain('weekly study budget is full')
    wrapperUnplaced.unmount()
  })

  it('renders honest 0 active subjects empty state preserving prior misconception tag', async () => {
    const base = makeBaseResponses()
    const mock = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => ({
          ...base.listSubjectPortfolio,
          subjects: [
            {
              ...base.listSubjectPortfolio.subjects[3]!,
              lifecycle: 'paused',
            },
          ],
          weeklyBudgetSummary: {
            ...base.listSubjectPortfolio.weeklyBudgetSummary,
            allocatedMinutes: 0,
            remainingCapacityMinutes: 300,
          },
        }),
        computeCrossSubjectTimetable: () => ({
          ...base.computeCrossSubjectTimetable,
          timetable: {
            ...base.computeCrossSubjectTimetable.timetable,
            allocatedMinutes: 0,
            blocks: [],
          },
        }),
      },
    })
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="daily-loop-empty-card"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="daily-loop-energy-group"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="daily-loop-week-empty"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="daily-loop-preserved-misconception"]').text()).toContain('base_rate_neglect')

    await wrapper.get('[data-testid="daily-loop-empty-resume-cta"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="daily-loop-pane-portfolio"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('handles Portfolio feasibility overrun tradeoffs, budget save, and Expanding Maps Level N+1 / Maintenance with idempotent retry & graceful disabled gating', async () => {
    let failFirstAdvance = true
    const seenAdvanceKeys: string[] = []
    const mock = createMockClient({
      mutationHandlers: {
        advanceMissionToNextLevel: (args) => {
          seenAdvanceKeys.push(String(args.idempotencyKey))
          if (failFirstAdvance) {
            failFirstAdvance = false
            throw new Error('Temporary network timeout')
          }
          return {
            enabled: true,
            policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
            replayed: false,
            parentLearningVoidId: args.learningVoidId,
            childLearningVoidId: 'void_prob_l2',
            childBlueprintRevisionId: 'bp_l2',
            parentProfile: {
              learningVoidId: args.learningVoidId,
              lifecycle: args.parentLifecycleAfterAdvance,
              priority: 'high',
              targetWeeklyMinutes: 30,
              progressionLevel: 1,
              progressionStatus: 'advanced',
              parentLearningVoidId: null,
              advancedToLearningVoidId: 'void_prob_l2',
              maintenanceCadenceDays: 14,
              targetDepth: 'working',
              carriedConceptKeys: [],
              revision: 3,
              updatedAt: FIXED_NOW_UTC_MS,
            },
            childProfile: {
              learningVoidId: 'void_prob_l2',
              lifecycle: 'active',
              priority: 'high',
              targetWeeklyMinutes: 120,
              progressionLevel: 2,
              progressionStatus: 'in_progress',
              parentLearningVoidId: args.learningVoidId,
              advancedToLearningVoidId: null,
              maintenanceCadenceDays: null,
              targetDepth: 'advanced',
              carriedConceptKeys: ['bayes.posterior'],
              revision: 1,
              updatedAt: FIXED_NOW_UTC_MS,
            },
            nextLevelSpec: makeBaseResponses().getMissionProgressionProposal.nextLevelProposal,
            inheritedConceptMappings: [],
            skippedCapabilitiesCount: { withdrawn: 0, disputed: 0, nonExactOrUnmapped: 0 },
          }
        },
      },
    })

    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()

    // Click paused subject Macroeconomics in left index -> previews feasibility tradeoff
    await wrapper.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="daily-loop-tradeoff-strip"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="daily-loop-portfolio-badge"]').text()).toContain('+45m over')

    // Select raise weekly budget tradeoff and confirm
    await wrapper.get('[data-testid="daily-loop-tradeoff-option-raise_cap"]').trigger('click')
    await wrapper.get('[data-testid="daily-loop-confirm-tradeoff"]').trigger('click')
    await flushPromises()

    expect(mock.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertLearnerWeeklyBudget' && c.args.weeklyMinutesCap === 345)).toBe(true)
    expect(mock.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertSubjectPortfolioSettings' && c.args.learningVoidId === 'void_macro' && c.args.lifecycle === 'active')).toBe(true)

    // Load Expanding Maps progression proposal for Applied Probability
    await wrapper.get('[data-testid="daily-loop-check-progression-void_prob"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="daily-loop-progression-void_prob"]').text()).toContain('4 of 4 verified')
    // Zero numeric mastery percentage
    expect(wrapper.get('[data-testid="daily-loop-progression-void_prob"]').text()).not.toContain('%')

    // Move to maintenance action
    await wrapper.get('[data-testid="daily-loop-move-maintenance-void_prob"]').trigger('click')
    await flushPromises()
    expect(mock.mutationCalls.some(c => c.name === 'learnM2ExpandingMaps:moveMissionToMaintenance' && c.args.learningVoidId === 'void_prob')).toBe(true)

    // Advance to Level 2 with transient failure -> deterministic idempotencyKey reused on retry
    await wrapper.get('[data-testid="daily-loop-advance-toggle-void_prob"]').trigger('click')
    await wrapper.get('[data-testid="daily-loop-advance-confirm-btn-void_prob"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Temporary network timeout')

    // Retry with same parameters -> MUST send identical idempotencyKey
    await wrapper.get('[data-testid="daily-loop-advance-confirm-btn-void_prob"]').trigger('click')
    await flushPromises()
    expect(seenAdvanceKeys).toHaveLength(2)
    expect(seenAdvanceKeys[0]).toBe(seenAdvanceKeys[1])
    expect(wrapper.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Level 2')
    wrapper.unmount()

    // Graceful hiding when Expanding Maps returns { enabled: false }
    const disabledMapsMock = createMockClient({
      queryHandlers: {
        getMissionProgressionProposal: () => ({
          enabled: false,
          policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
          reason: 'm2_expanding_maps_disabled',
        }),
      },
    })
    const wrapperDisabledMaps = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: disabledMapsMock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        initialPane: 'portfolio',
      },
    })
    await flushPromises()
    await wrapperDisabledMaps.get('[data-testid="daily-loop-check-progression-void_prob"]').trigger('click')
    await flushPromises()
    expect(wrapperDisabledMaps.find('[data-testid="daily-loop-progression-void_prob"]').exists()).toBe(false)
    expect(wrapperDisabledMaps.find('[data-testid="daily-loop-check-progression-void_prob"]').exists()).toBe(false)
    expect(wrapperDisabledMaps.find('[data-testid="daily-loop-action-feedback"]').exists()).toBe(false)
    wrapperDisabledMaps.unmount()
  })

  it('locks affected Expanding Maps actions fail-closed when withdrawn source lineage is detected (G-01)', async () => {
    const base = makeBaseResponses()
    const mock = createMockClient({
      queryHandlers: {
        getMissionProgressionProposal: () => ({
          ...base.getMissionProgressionProposal,
          readiness: {
            ...base.getMissionProgressionProposal.readiness,
            eligibleForProgression: false,
            canAdvanceToNextLevel: false,
            canMoveToMaintenance: false,
            blockingReason: 'no_verified_capabilities',
            verifiedCapabilityCount: 0,
            excludedWithdrawnCount: 2,
          },
        }),
      },
    })

    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        initialPane: 'portfolio',
      },
    })
    await flushPromises()
    await wrapper.get('[data-testid="daily-loop-check-progression-void_prob"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="daily-loop-progression-withdrawn-void_prob"]').text()).toContain('2 verified capability excluded due to withdrawn source lineage')
    expect(wrapper.find('[data-testid="daily-loop-advance-toggle-void_prob"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="daily-loop-move-maintenance-void_prob"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('supports Weekly Review load-easing, Misconception Register transitions & practice queue, and Verified Academic Transcript export (zero #20 leakage)', async () => {
    const mock = createMockClient()
    const downloads: Array<{ filename: string, content: string, mimeType: string }> = []
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        downloadHandler: (filename, content, mimeType) => {
          downloads.push({ filename, content, mimeType })
          return true
        },
      },
    })
    await flushPromises()

    // Navigate to Pane 3 (Weekly Review & Misconception Register)
    await wrapper.get('[data-testid="daily-loop-nav-review"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="daily-loop-fact-minutes"]').text()).toBe('195 min / 270 min')
    expect(wrapper.get('[data-testid="daily-loop-fact-capabilities"]').text()).toBe('1 Retained · 1 Independent')
    expect(wrapper.get('[data-testid="daily-loop-fact-blocker"]').text()).toContain('2 consecutive missed days')
    // Zero streak guilt or percentages
    expect(wrapper.text().toLowerCase()).not.toContain('streak')
    expect(wrapper.text()).not.toContain('%')

    // Opt-in load easing
    await wrapper.get('[data-testid="daily-loop-ease-accept"]').trigger('click')
    await flushPromises()
    expect(mock.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertLearnerWeeklyBudget' && c.args.weeklyMinutesCap === 210)).toBe(true)
    expect(wrapper.get('[data-testid="daily-loop-easing-message"]').text()).toContain('3h 30m')

    // Misconception status transition via select
    const statusSelect = wrapper.get('[data-testid="daily-loop-misc-status-base_rate_neglect|obj_bayes|"]')
    await statusSelect.setValue('resolved')
    await flushPromises()
    expect(mock.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:updateMisconceptionStatus',
      args: {
        tag: 'base_rate_neglect',
        objectiveId: 'obj_bayes',
        conceptKey: 'bayes.posterior',
        status: 'resolved',
      },
    })

    // Inline Practise unseen case consequence confirmation
    await wrapper.get('[data-testid="daily-loop-misc-practice-toggle-base_rate_neglect|obj_bayes|"]').trigger('click')
    expect(wrapper.find('[data-testid="daily-loop-misc-consequence-base_rate_neglect|obj_bayes|"]').exists()).toBe(true)
    await wrapper.get('[data-testid="daily-loop-misc-practice-confirm-base_rate_neglect|obj_bayes|"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="daily-loop-misc-practice-confirm-base_rate_neglect|obj_bayes|"]').text()).toBe('Queued for next session')

    // Filter misconceptions by status
    await wrapper.get('[data-testid="daily-loop-misc-filter-resolved"]').trigger('click')
    expect(wrapper.findAll('[data-testid^="daily-loop-misc-row-"]')).toHaveLength(1)

    // Verified Academic Transcript Markdown + JSON export
    await wrapper.get('[data-testid="daily-loop-export-transcript-md"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="daily-loop-export-transcript-json"]').trigger('click')
    await flushPromises()

    expect(downloads).toHaveLength(2)
    expect(downloads[0]!.filename).toBe('budds-verified-transcript.md')
    expect(downloads[0]!.content).toContain('# Verified Academic Transcript')
    expect(downloads[0]!.content).toContain('grading rubrics are excluded by design')
    expect(downloads[0]!.content).not.toContain('criterionResults')
    expect(downloads[0]!.content).not.toContain('answerKey')
    expect(downloads[1]!.filename).toBe('budds-verified-transcript.json')
    const parsedJson = JSON.parse(downloads[1]!.content)
    expect(Object.keys(parsedJson).sort()).toEqual(['generatedAt', 'generatedAtUtcMs', 'subjects', 'summary', 'transcriptVersion'])
    expect(parsedJson.summary.totalVerifiedCapabilities).toBe(1)
    expect(parsedJson.subjects[0].capabilities[0].proofTier).toBe('retained')
    wrapper.unmount()
  })

  it('supports direct lifecycle/priority updates, weekly budget cap save, keep pace, and fail-closed rejection of tampered exports', async () => {
    const downloads: Array<{ filename: string, content: string, mimeType: string }> = []
    const base = makeBaseResponses()
    const mock = createMockClient({
      queryHandlers: {
        exportVerifiedAcademicTranscript: () => ({
          ...base.exportVerifiedAcademicTranscript,
          transcript: {
            ...base.exportVerifiedAcademicTranscript.transcript,
            leakedRubric: 'FORBIDDEN',
          },
        }),
      },
    })
    const wrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        initialPane: 'portfolio',
        downloadHandler: (filename, content, mimeType) => {
          downloads.push({ filename, content, mimeType })
          return true
        },
      },
    })
    await flushPromises()

    // Direct lifecycle change (active -> maintenance)
    await wrapper.get('[data-testid="daily-loop-lifecycle-void_ds"]').setValue('maintenance')
    await flushPromises()
    expect(mock.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:upsertSubjectPortfolioSettings',
      args: {
        learningVoidId: 'void_ds',
        lifecycle: 'maintenance',
        priority: 'medium',
        targetWeeklyMinutes: 105,
      },
    })

    // Direct priority change (high -> low)
    await wrapper.get('[data-testid="daily-loop-priority-void_prob"]').setValue('low')
    await flushPromises()
    expect(mock.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:upsertSubjectPortfolioSettings',
      args: {
        learningVoidId: 'void_prob',
        lifecycle: 'active',
        priority: 'low',
        targetWeeklyMinutes: 120,
      },
    })

    // Direct weekly budget cap save
    await wrapper.get('[data-testid="daily-loop-weekly-cap-select"]').setValue('360')
    await wrapper.get('[data-testid="daily-loop-save-weekly-budget"]').trigger('click')
    await flushPromises()
    expect(mock.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertLearnerWeeklyBudget' && c.args.weeklyMinutesCap === 360)).toBe(true)

    // Switch to Review pane: test Keep pace and fail-closed tampered transcript rejection
    await wrapper.get('[data-testid="daily-loop-nav-review"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="daily-loop-ease-keep"]').trigger('click')
    expect(wrapper.get('[data-testid="daily-loop-easing-message"]').text()).toContain('Kept current 5h 00m weekly pace')

    await wrapper.get('[data-testid="daily-loop-export-transcript-md"]').trigger('click')
    await flushPromises()
    expect(downloads).toHaveLength(0)
    expect(wrapper.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Could not validate the verified academic transcript')
    wrapper.unmount()
  })

  it('recovers from offline sync error, wipes state immediately on { enabled: false } or 403, and rejects stale async completions (G-01, G-08)', async () => {
    let failFirstLoad = true
    const mockOffline = createMockClient({
      queryHandlers: {
        computeCrossSubjectTimetable: () => {
          if (failFirstLoad) {
            failFirstLoad = false
            throw new Error('Network offline')
          }
          return makeBaseResponses().computeCrossSubjectTimetable
        },
      },
    })
    const wrapperOffline = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockOffline.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()

    expect(wrapperOffline.get('[data-testid="daily-loop-sync-error"]').text()).toContain('Network offline')
    await wrapperOffline.get('[data-testid="daily-loop-retry-sync"]').trigger('click')
    await flushPromises()
    expect(wrapperOffline.find('[data-testid="daily-loop-sync-error"]').exists()).toBe(false)
    expect(wrapperOffline.get('[data-testid="daily-loop-index-budget"]').text()).toContain('4h 30m / 5h 00m')
    wrapperOffline.unmount()

    // Immediate state wipe on { enabled: false }
    let returnDisabledOnEnergy = false
    const mockDisable = createMockClient({
      mutationHandlers: {
        selectDailyEnergyMode: () => {
          if (returnDisabledOnEnergy) {
            return { enabled: false, policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION, reason: 'm2_daily_loop_disabled' }
          }
          throw new Error('unexpected')
        },
      },
    })
    const wrapperDisable = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockDisable.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(wrapperDisable.text()).toContain('Applied Probability & Bayes')

    returnDisabledOnEnergy = true
    await wrapperDisable.get('[data-testid="daily-loop-energy-minimum_15"]').trigger('click')
    await flushPromises()
    expect(wrapperDisable.find('[data-testid="daily-loop-unavailable"]').exists()).toBe(true)
    expect(wrapperDisable.text()).not.toContain('Applied Probability & Bayes')
    expect(wrapperDisable.vm.dailyLoop.portfolio.value).toBeNull()
    expect(wrapperDisable.vm.dailyLoop.weeklyBudget.value).toBeNull()
    expect(wrapperDisable.vm.dailyLoop.timetableState.value).toBeNull()
    expect(wrapperDisable.vm.dailyLoop.weeklyReview.value).toBeNull()
    expect(wrapperDisable.vm.dailyLoop.misconceptionRegister.value).toBeNull()
    wrapperDisable.unmount()

    // Immediate state wipe on 403 / LearnAccessError
    const mock403 = createMockClient({
      mutationHandlers: {
        selectDailyEnergyMode: () => {
          const err = new Error('403 Forbidden: LearnAccessError')
          err.name = 'LearnAccessError'
          throw err
        },
      },
    })
    const wrapper403 = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock403.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapper403.get('[data-testid="daily-loop-energy-full_45"]').trigger('click')
    await flushPromises()
    expect(wrapper403.find('[data-testid="daily-loop-unavailable"]').exists()).toBe(true)
    expect(wrapper403.text()).not.toContain('Applied Probability & Bayes')
    expect(wrapper403.vm.dailyLoop.portfolio.value).toBeNull()
    expect(wrapper403.vm.dailyLoop.weeklyBudget.value).toBeNull()
    expect(wrapper403.vm.dailyLoop.misconceptionRegister.value).toBeNull()
    wrapper403.unmount()

    // Monotonic generation token rejects stale async response after flag flip
    let resolveStalePortfolio!: (value: unknown) => void
    const mockStale = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => new Promise((resolve) => {
          resolveStalePortfolio = resolve
        }),
      },
    })
    const wrapperStale = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockStale.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await wrapperStale.setProps({ enabled: false })
    resolveStalePortfolio(makeBaseResponses().listSubjectPortfolio)
    await flushPromises()
    expect(wrapperStale.find('[data-testid="daily-loop-split-horizon"]').exists()).toBe(false)
    expect(wrapperStale.vm.dailyLoop.portfolio.value).toBeNull()
    wrapperStale.unmount()
  })

  it('retains keyboard focus on active pane heading across pane switches and toggles mobile Browse index disclosure (G-08)', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const mock = createMockClient()
    const wrapper = await mountSuspended(DailyLoopEntry, {
      attachTo: host,
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()

    const mobileToggle = wrapper.get('[data-testid="daily-loop-mobile-index-toggle"]')
    expect(mobileToggle.attributes('aria-expanded')).toBe('false')
    await mobileToggle.trigger('click')
    expect(mobileToggle.attributes('aria-expanded')).toBe('true')

    await wrapper.get('[data-testid="daily-loop-nav-review"]').trigger('click')
    await flushPromises()
    expect(mobileToggle.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="daily-loop-review-title"]').element)

    await wrapper.get('[data-testid="daily-loop-nav-today"]').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="daily-loop-today-title"]').element)

    wrapper.unmount()
    host.remove()
  })
})
