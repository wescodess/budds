import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { getFunctionName } from 'convex/server'
import { LEARN_M2_DAILY_LOOP_POLICY_VERSION, LEARN_M2_EXPANDING_MAPS_POLICY_VERSION } from '~~/shared/learn-m2-capabilities'
import { evaluateSubjectFeasibility, type M2DailyWindow, type M2SubjectLifecycle, type M2SubjectPriority } from '~~/shared/learn-m2-timetable'
import { LEARN_M2_ICS_EXPORT_VERSION, LEARN_M2_ICS_MIME_TYPE, buildStudyScheduleIcs } from '~~/shared/learn-m2-ics-export'
import { buildVerifiedAcademicTranscript } from '~~/shared/learn-m2-transcript-export'
import DailyLoopEntry from '~/components/learn/daily-loop/DailyLoopEntry.vue'
import type { LearnDailyLoopClient } from '~/composables/useLearnDailyLoop'

const todayRouteHarness = vi.hoisted(() => ({
  stubProps: null as Record<string, unknown> | null,
  triggerStartSession: null as ((payload: { learningVoidId?: string, studySessionId?: string, plannedMinutes: number }) => void) | null,
  triggerOpenSubjectPractice: null as ((learningVoidId: string) => void) | null,
}))

vi.mock('~/lib/learn-m2-daily-loop-entry', async () => {
  const { defineComponent: defineComp, h: createVNode } = await import('vue')
  const DailyLoopEntryRouteStub = defineComp({
    name: 'DailyLoopEntryRouteStub',
    props: {
      enabled: { type: Boolean, default: false },
      allowed: { type: Boolean, default: false },
      checkingAccess: { type: Boolean, default: false },
      todaySessionTitle: { type: String, default: null },
      todaySessionLearningVoidId: { type: String, default: null },
      todaySessionId: { type: String, default: null },
    },
    emits: ['start-session', 'open-subject-practice'],
    setup(props, { emit }) {
      todayRouteHarness.stubProps = props as unknown as Record<string, unknown>
      todayRouteHarness.triggerStartSession = (payload) => {
        emit('start-session', payload)
      }
      todayRouteHarness.triggerOpenSubjectPractice = (learningVoidId) => {
        emit('open-subject-practice', learningVoidId)
      }
      return () => createVNode('div', { 'data-testid': 'daily-loop-route-stub' }, props.todaySessionTitle ?? '')
    },
  })
  return {
    LEARN_M2_DAILY_LOOP_ENTRY_ENABLED: true,
    LearnM2DailyLoopEntry: DailyLoopEntryRouteStub,
  }
})

const todayQueryDataRef = ref<Record<string, unknown> | null>(null)
const navigateToSpy = vi.fn()
const retryGenerationMutateSpy = vi.fn(async () => ({}))

const accessAllowedRef = ref(true)
const accessCheckingRef = ref(false)
const accessHookSpy = vi.fn(() => ({
  allowed: computed(() => accessAllowedRef.value),
  checkingAccess: computed(() => accessCheckingRef.value),
  treatmentContract: ref(null),
}))

mockNuxtImport('useLearnV2Access', () => () => accessHookSpy())
mockNuxtImport('useConvex', () => () => ({
  query: vi.fn(),
  mutation: vi.fn(),
  onUpdate: vi.fn(() => () => {}),
}))
mockNuxtImport('useConvexQuery', () => () => ({
  data: todayQueryDataRef,
  pending: ref(false),
}))
mockNuxtImport('useConvexMutation', () => (refFn: unknown) => {
  const name = getFunctionName(refFn as never) ?? ''
  if (name.includes('retrySessionContentGeneration')) {
    return { mutate: retryGenerationMutateSpy }
  }
  return { mutate: vi.fn(async () => ({})) }
})
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn(async () => ({})) }))
mockNuxtImport('navigateTo', () => (...args: unknown[]) => navigateToSpy(...args))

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
  let portfolioStateMutated = false
  let trackedBudget = {
    timezone: base.getLearnerWeeklyBudget.profile.timezone,
    weeklyMinutesCap: base.getLearnerWeeklyBudget.profile.weeklyMinutesCap,
    minRestMinutes: base.getLearnerWeeklyBudget.profile.minRestMinutes,
    dailyWindows: structuredClone(base.getLearnerWeeklyBudget.profile.dailyWindows) as M2DailyWindow[],
  }
  const trackedSubjects = base.listSubjectPortfolio.subjects.map(s => ({
    learningVoidId: s.learningVoidId,
    title: s.title,
    lifecycle: s.lifecycle as M2SubjectLifecycle,
    priority: s.priority as M2SubjectPriority,
    targetWeeklyMinutes: s.targetWeeklyMinutes ?? undefined,
  }))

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
    if (shortName === 'previewSubjectFeasibility' && portfolioStateMutated) {
      return {
        enabled: true,
        feasibility: evaluateSubjectFeasibility({
          budget: trackedBudget,
          existingSubjects: trackedSubjects,
          candidate: {
            learningVoidId: typeof args.learningVoidId === 'string' ? args.learningVoidId : undefined,
            title: typeof args.candidateTitle === 'string' ? args.candidateTitle : 'Candidate',
            lifecycle: (args.lifecycle as M2SubjectLifecycle) ?? 'active',
            priority: (args.priority as M2SubjectPriority) ?? 'medium',
            requestedWeeklyMinutes: Number(args.requestedWeeklyMinutes ?? 60),
          },
        }),
      }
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
      portfolioStateMutated = true
      const existing = trackedSubjects.find(s => s.learningVoidId === args.learningVoidId)
      if (existing) {
        existing.lifecycle = args.lifecycle as M2SubjectLifecycle
        existing.priority = args.priority as M2SubjectPriority
        if (typeof args.targetWeeklyMinutes === 'number') {
          existing.targetWeeklyMinutes = args.targetWeeklyMinutes
        }
      }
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
      portfolioStateMutated = true
      trackedBudget = {
        timezone: String(args.timezone ?? 'UTC'),
        weeklyMinutesCap: Number(args.weeklyMinutesCap ?? 300),
        minRestMinutes: Number(args.minRestMinutes ?? 10),
        dailyWindows: (args.dailyWindows as M2DailyWindow[]) ?? trackedBudget.dailyWindows,
      }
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
    todayQueryDataRef.value = null
    navigateToSpy.mockReset()
    todayRouteHarness.stubProps = null
    todayRouteHarness.triggerStartSession = null
    todayRouteHarness.triggerOpenSubjectPractice = null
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

    expect(wrapper.get('[data-testid="daily-loop-progression-withdrawn-void_prob"]').text()).toContain('2 verified capabilities excluded due to withdrawn source lineage')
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

    // Inline Practise unseen case consequence confirmation (truthful status + real subject workspace link, never "Queued for next session")
    await wrapper.get('[data-testid="daily-loop-misc-practice-toggle-base_rate_neglect|obj_bayes|"]').trigger('click')
    const consequenceEl = wrapper.get('[data-testid="daily-loop-misc-consequence-base_rate_neglect|obj_bayes|"]')
    expect(consequenceEl.text()).toContain('Marks this misconception Improving in your register')
    expect(consequenceEl.text()).not.toContain('Queued for next session')
    await wrapper.get('[data-testid="daily-loop-misc-practice-confirm-base_rate_neglect|obj_bayes|"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="daily-loop-misc-practice-confirm-base_rate_neglect|obj_bayes|"]').text()).toContain('Marked improving')
    expect(wrapper.text()).not.toContain('Queued for next session')
    await wrapper.get('[data-testid="daily-loop-misc-open-subject-base_rate_neglect|obj_bayes|"]').trigger('click')
    expect(wrapper.emitted('open-subject-practice')?.[0]).toEqual(['void_prob'])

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

  it('Finding 1: keeps Practise unseen case unconfirmed on rejected mutation, shows Saving… while in-flight, and wipes on disable (G-06)', async () => {
    let rejectFirst!: (reason: Error) => void
    let callCount = 0
    const mock = createMockClient({
      mutationHandlers: {
        updateMisconceptionStatus: (args) => {
          callCount += 1
          if (callCount === 1) {
            return new Promise((_resolve, reject) => {
              rejectFirst = reject
            })
          }
          return {
            enabled: true,
            resolution: {
              resolutionKey: `${String(args.tag).toLowerCase()}|${args.objectiveId ?? ''}|`,
              tag: args.tag,
              objectiveId: args.objectiveId ?? null,
              learningVoidId: 'void_prob',
              conceptKey: args.conceptKey ?? null,
              status: args.status,
              resolvedAt: null,
              learnerNote: args.learnerNote ?? null,
              revision: 2,
              updatedAt: FIXED_NOW_UTC_MS,
            },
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
        initialPane: 'review',
      },
    })
    await flushPromises()

    const key = 'base_rate_neglect|obj_bayes|'
    await wrapper.get(`[data-testid="daily-loop-misc-practice-toggle-${key}"]`).trigger('click')
    const confirmBtn = wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${key}"]`)
    expect(confirmBtn.text()).toBe('Mark improving')
    expect(confirmBtn.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find(`[data-testid="daily-loop-misc-open-subject-${key}"]`).exists()).toBe(false)

    await confirmBtn.trigger('click')
    await wrapper.vm.$nextTick()
    expect(confirmBtn.text()).toBe('Saving…')
    expect(confirmBtn.attributes('aria-pressed')).toBe('false')
    expect(confirmBtn.attributes('disabled')).toBeDefined()

    // Server rejects: button MUST revert to Mark improving, never showing Marked improving or Open subject to practise.
    rejectFirst(new Error('Database write timed out'))
    await flushPromises()
    expect(confirmBtn.text()).toBe('Mark improving')
    expect(confirmBtn.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find(`[data-testid="daily-loop-misc-open-subject-${key}"]`).exists()).toBe(false)
    expect(wrapper.vm.dailyLoop.confirmedPracticeKeys.value[key]).toBeUndefined()
    expect(wrapper.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Database write timed out')

    // Subsequent confirmed retry marks it improving ONLY after server confirmation and exposes Open subject to practise.
    await confirmBtn.trigger('click')
    await flushPromises()
    expect(confirmBtn.text()).toContain('Marked improving')
    expect(confirmBtn.attributes('aria-pressed')).toBe('true')
    expect(wrapper.find(`[data-testid="daily-loop-misc-open-subject-${key}"]`).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Queued for next session')
    expect(wrapper.vm.dailyLoop.confirmedPracticeKeys.value[key]).toBe(true)

    // Disable wipes confirmedPracticeKeys immediately.
    await wrapper.setProps({ enabled: false })
    await flushPromises()
    expect(wrapper.vm.dailyLoop.confirmedPracticeKeys.value).toEqual({})
    wrapper.unmount()
  })

  it('Finding 2: guards withdrawn-source locks against delayed proposal/refresh races, clears cached exports/previews, and keeps lock banner visible without proposal (G-01, G-08)', async () => {
    const base = makeBaseResponses()
    let proposalCallCount = 0
    let resolveDelayedProposal!: (value: unknown) => void
    const mock = createMockClient({
      queryHandlers: {
        getMissionProgressionProposal: () => {
          proposalCallCount += 1
          if (proposalCallCount === 1) {
            return structuredClone(base.getMissionProgressionProposal)
          }
          return new Promise((resolve) => {
            resolveDelayedProposal = resolve
          })
        },
      },
      mutationHandlers: {
        advanceMissionToNextLevel: () => {
          throw new Error('source_lineage_withdrawn')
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
        initialPane: 'portfolio',
        downloadHandler: () => true,
      },
    })
    await flushPromises()

    // Populate cached exports & load progression proposal + open advance confirmation panel.
    await wrapper.vm.dailyLoop.exportIcsSchedule()
    await wrapper.vm.dailyLoop.exportAcademicTranscript('markdown')
    expect(wrapper.vm.dailyLoop.lastIcsExport.value).not.toBeNull()
    expect(wrapper.vm.dailyLoop.lastTranscriptExportAt.value).not.toBeNull()

    await wrapper.get('[data-testid="daily-loop-check-progression-void_prob"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="daily-loop-advance-toggle-void_prob"]').trigger('click')
    expect(wrapper.find('[data-testid="daily-loop-advance-panel-void_prob"]').exists()).toBe(true)

    // Start a delayed loadProgressionProposal (simulating an in-flight pre-withdrawal query).
    const delayedProposalPromise = wrapper.vm.dailyLoop.loadProgressionProposal('void_prob')

    // Trigger advance mutation that fails with withdrawn source error.
    await wrapper.get('[data-testid="daily-loop-advance-confirm-btn-void_prob"]').trigger('click')
    await flushPromises()

    // Cached exports & proposal cleared immediately; lock notice visible even without progressionProposals['void_prob'];
    // Level N+1 button and advance panel hidden.
    expect(wrapper.vm.dailyLoop.withdrawnLockedSubjectIds.value).toContain('void_prob')
    expect(wrapper.vm.dailyLoop.progressionProposals.value.void_prob).toBeUndefined()
    expect(wrapper.vm.dailyLoop.lastIcsExport.value).toBeNull()
    expect(wrapper.vm.dailyLoop.lastTranscriptExportAt.value).toBeNull()
    expect(wrapper.find('[data-testid="daily-loop-progression-withdrawn-void_prob"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="daily-loop-check-progression-void_prob"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="daily-loop-advance-panel-void_prob"]').exists()).toBe(false)

    // Delayed pre-withdrawal proposal resolves with eligibleForProgression:true -> MUST NOT unlock or repopulate!
    resolveDelayedProposal(structuredClone(base.getMissionProgressionProposal))
    await delayedProposalPromise
    await flushPromises()
    expect(wrapper.vm.dailyLoop.withdrawnLockedSubjectIds.value).toContain('void_prob')
    expect(wrapper.vm.dailyLoop.progressionProposals.value.void_prob).toBeUndefined()
    expect(wrapper.find('[data-testid="daily-loop-progression-withdrawn-void_prob"]').exists()).toBe(true)
    wrapper.unmount()

    // Global withdrawal lock clears hydrated caches immediately and invalidates older in-flight refreshAll().
    let portfolioCall = 0
    let resolveStaleRefresh!: (value: unknown) => void
    let resolvePostWithdrawalRefresh!: (value: unknown) => void
    const mockGlobal = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => {
          portfolioCall += 1
          if (portfolioCall === 1) return structuredClone(base.listSubjectPortfolio)
          if (portfolioCall === 2) {
            return new Promise((resolve) => {
              resolveStaleRefresh = resolve
            })
          }
          return new Promise((resolve) => {
            resolvePostWithdrawalRefresh = resolve
          })
        },
      },
      mutationHandlers: {
        selectDailyEnergyMode: () => {
          throw new Error('source_lineage_withdrawn')
        },
      },
    })

    const wrapperGlobal = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockGlobal.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        downloadHandler: () => true,
      },
    })
    await flushPromises()

    await wrapperGlobal.vm.dailyLoop.exportIcsSchedule()
    await wrapperGlobal.vm.dailyLoop.exportAcademicTranscript('json')
    await wrapperGlobal.vm.dailyLoop.previewSubjectActivation(base.listSubjectPortfolio.subjects[3]!)
    expect(wrapperGlobal.vm.dailyLoop.feasibilityPreview.value).not.toBeNull()

    // Start an older refreshAll (call 2), then trigger global withdrawal via selectEnergyMode.
    const olderRefresh = wrapperGlobal.vm.dailyLoop.refreshAll()
    await wrapperGlobal.vm.dailyLoop.selectEnergyMode('minimum_15')

    // All hydrated refs cleared immediately before post-withdrawal refresh finishes.
    expect(wrapperGlobal.vm.dailyLoop.portfolio.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.timetableState.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.weeklyReview.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.misconceptionRegister.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.feasibilityPreview.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.progressionProposals.value).toEqual({})
    expect(wrapperGlobal.vm.dailyLoop.lastIcsExport.value).toBeNull()
    expect(wrapperGlobal.vm.dailyLoop.lastTranscriptExportAt.value).toBeNull()

    // Resolving the older pre-withdrawal refresh MUST NOT repopulate stale data.
    resolveStaleRefresh(structuredClone(base.listSubjectPortfolio))
    await olderRefresh
    await flushPromises()
    expect(wrapperGlobal.vm.dailyLoop.portfolio.value).toBeNull()

    // Resolving the post-withdrawal refresh hydrates cleanly with fresh server data.
    const refreshedPortfolio = structuredClone(base.listSubjectPortfolio)
    refreshedPortfolio.subjects = [refreshedPortfolio.subjects[1]!]
    resolvePostWithdrawalRefresh(refreshedPortfolio)
    await flushPromises()
    expect(wrapperGlobal.vm.dailyLoop.portfolio.value?.subjects.map(s => s.learningVoidId)).toEqual(['void_ds'])
    wrapperGlobal.unmount()
  })

  it('Finding 3: prevents cross-subject session launch and title bleed in today.vue and TodayBriefingPane', async () => {
    // Part A: TodayBriefingPane does NOT bleed todaySessionTitle across mismatched subject/session IDs.
    const mock = createMockClient()
    const wrapperBriefing = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        todaySessionTitle: 'Explain Subject A gravity',
        todaySessionLearningVoidId: 'void_other',
        todaySessionId: 'sess_other',
      },
    })
    await flushPromises()
    expect(wrapperBriefing.get('[data-testid="daily-loop-today-title"]').text()).toBe('Applied Probability & Bayes')
    expect(wrapperBriefing.get('[data-testid="daily-loop-today-title"]').text()).not.toContain('Explain Subject A gravity')

    await wrapperBriefing.setProps({
      todaySessionLearningVoidId: 'void_prob',
      todaySessionId: 'sess_prob_999',
    })
    await flushPromises()
    expect(wrapperBriefing.get('[data-testid="daily-loop-today-title"]').text()).toBe('Applied Probability & Bayes')

    await wrapperBriefing.setProps({
      todaySessionLearningVoidId: 'void_prob',
      todaySessionId: 'sess_prob_1',
    })
    await flushPromises()
    expect(wrapperBriefing.get('[data-testid="daily-loop-today-title"]').text()).toBe('Explain Subject A gravity')
    wrapperBriefing.unmount()

    // Part B: today.vue handleDailyLoopStartSession never launches Subject A candidate for Subject B,
    // routes directly to /app/learn/:voidId/sessions/:sessionId when both IDs exist, and passes candidate IDs down.
    todayQueryDataRef.value = {
      status: 'ready',
      learningVoidId: 'void_A',
      sessionId: 'sess_A',
      sessionRevision: 1,
      content: { revision: 2 },
      plan: { recordRevision: 3, blueprintRecordRevision: 4 },
      objective: { title: 'Subject A Objective', estimatedMinutes: 25 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
    }
    const TodayPage = await import('~/pages/app/learn/today.vue')
    const wrapperPage = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['candidate'],
            template: '<section data-testid="today-session-launched">{{ candidate.learningVoidId }}:{{ candidate.studySessionId }}</section>',
          },
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()

    expect(wrapperPage.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(true)
    expect(todayRouteHarness.stubProps?.todaySessionTitle).toBe('Subject A Objective')
    expect(todayRouteHarness.stubProps?.todaySessionLearningVoidId).toBe('void_A')
    expect(todayRouteHarness.stubProps?.todaySessionId).toBe('sess_A')

    // Subject B with both voidId + sessionId -> navigates directly to session route, never launches Subject A.
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_B', studySessionId: 'sess_B', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapperPage.find('[data-testid="today-session-launched"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_B/sessions/sess_B')

    // Subject B without studySessionId -> navigates to Subject B overview, NEVER launches Subject A candidate!
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_B', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapperPage.find('[data-testid="today-session-launched"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_B')

    // Subject A with different sessionId -> navigates directly to that session route.
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_A', studySessionId: 'sess_A2', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapperPage.find('[data-testid="today-session-launched"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_A/sessions/sess_A2')

    // Exact match for Subject A + sess_A -> launches inline TodaySession.
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_A', studySessionId: 'sess_A', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapperPage.get('[data-testid="today-session-launched"]').text()).toBe('void_A:sess_A')
    wrapperPage.unmount()
  })

  it('Finding 4: resets native <select> DOM values back to confirmed props when subject or misconception mutations reject', async () => {
    const mock = createMockClient({
      mutationHandlers: {
        upsertSubjectPortfolioSettings: () => {
          throw new Error('Portfolio save rejected')
        },
        updateMisconceptionStatus: () => {
          throw new Error('Misconception save rejected')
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
        initialPane: 'portfolio',
      },
    })
    await flushPromises()

    const lifecycleSelect = wrapper.get('[data-testid="daily-loop-lifecycle-void_ds"]')
    await lifecycleSelect.setValue('paused')
    await flushPromises()
    expect((lifecycleSelect.element as HTMLSelectElement).value).toBe('active')

    const prioritySelect = wrapper.get('[data-testid="daily-loop-priority-void_prob"]')
    await prioritySelect.setValue('low')
    await flushPromises()
    expect((prioritySelect.element as HTMLSelectElement).value).toBe('high')

    await wrapper.get('[data-testid="daily-loop-nav-review"]').trigger('click')
    await flushPromises()
    const statusSelect = wrapper.get('[data-testid="daily-loop-misc-status-base_rate_neglect|obj_bayes|"]')
    await statusSelect.setValue('resolved')
    await flushPromises()
    expect((statusSelect.element as HTMLSelectElement).value).toBe('active')
    wrapper.unmount()
  })

  it('Finding 5: moves keyboard focus to PortfolioTradeoffPane heading after async pane swap from clicking a paused subject (G-08)', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    let resolveFeasibility!: (value: unknown) => void
    const mock = createMockClient({
      queryHandlers: {
        previewSubjectFeasibility: () => new Promise((resolve) => {
          resolveFeasibility = resolve
        }),
      },
    })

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

    await wrapper.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await wrapper.vm.$nextTick()
    // Still on Today while async feasibility preview is pending.
    expect(wrapper.find('[data-testid="daily-loop-pane-today"]').exists()).toBe(true)

    resolveFeasibility(makeBaseResponses().previewSubjectFeasibility)
    await flushPromises()
    expect(wrapper.find('[data-testid="daily-loop-pane-portfolio"]').exists()).toBe(true)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="daily-loop-portfolio-title"]').element)

    wrapper.unmount()
    host.remove()
  })

  it('Finding 6: preserves confirmed accepted lighter-week target after refreshAll returns a recomputed lower suggestion', async () => {
    const base = makeBaseResponses()
    let reviewCalls = 0
    const mock = createMockClient({
      queryHandlers: {
        getWeeklyReviewSummary: () => {
          reviewCalls += 1
          if (reviewCalls === 1) {
            return structuredClone(base.getWeeklyReviewSummary)
          }
          const recomputed = structuredClone(base.getWeeklyReviewSummary)
          recomputed.summary.weeklyBudgetCapMinutes = 210
          recomputed.summary.suggestedWeeklyTargetMinutes = 165 // 2h 45m recomputed lower suggestion
          recomputed.summary.shouldSuggestEasing = true
          return recomputed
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
        initialPane: 'review',
      },
    })
    await flushPromises()

    await wrapper.get('[data-testid="daily-loop-ease-accept"]').trigger('click')
    await flushPromises()

    expect(wrapper.vm.dailyLoop.acceptedEasingTargetMinutes.value).toBe(210)
    expect(wrapper.get('[data-testid="daily-loop-easing-strip"]').text()).toContain('3h 30m')
    expect(wrapper.get('[data-testid="daily-loop-easing-strip"]').text()).not.toContain('2h 45m')
    expect(wrapper.get('[data-testid="daily-loop-easing-message"]').text()).toContain('Saved: Next week eased to 3h 30m')
    wrapper.unmount()
  })

  it('Finding 7: hydrates non-mutating missed-session reflow previews, surfaces partial unplaced reasons, handles 0-reflow completion, and checks downloadFile failures', async () => {
    const base = makeBaseResponses()

    // 7A: previewMissedReflow runs during hydration (apply:false) and surfaces slot preview even when consecutiveMissedDays === 0.
    const mockPreview = createMockClient({
      queryHandlers: {
        getWeeklyReviewSummary: () => {
          const summary = structuredClone(base.getWeeklyReviewSummary)
          summary.summary.consecutiveMissedDays = 0
          return summary
        },
      },
    })
    const wrapperPreview = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockPreview.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
        downloadHandler: () => false,
      },
    })
    await flushPromises()

    expect(mockPreview.mutationCalls).toContainEqual({
      name: 'learnM2DailyLoop:reflowCrossSubjectMissedSessions',
      args: { nowUtcMs: FIXED_NOW_UTC_MS, horizonDays: 14, apply: false },
    })
    expect(wrapperPreview.find('[data-testid="daily-loop-reflow-strip"]').exists()).toBe(true)
    expect(wrapperPreview.get('[data-testid="daily-loop-reflow-accept"]').text()).toMatch(/Reflow to Thu.*19:15/)

    // Verify failed downloadHandler does NOT announce export success or set lastIcsExport / lastTranscriptExportAt.
    await wrapperPreview.get('[data-testid="daily-loop-export-ics"]').trigger('click')
    await flushPromises()
    expect(wrapperPreview.vm.dailyLoop.lastIcsExport.value).toBeNull()
    expect(wrapperPreview.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Could not start the calendar file download')
    const transcriptOk = await wrapperPreview.vm.dailyLoop.exportAcademicTranscript('markdown')
    expect(transcriptOk).toBe(false)
    expect(wrapperPreview.vm.dailyLoop.lastTranscriptExportAt.value).toBeNull()
    wrapperPreview.unmount()

    // 7B: Partial placement (BOTH reflowedSessions.length > 0 AND unplacedSessions.length > 0) shows reflowed slot AND unplaced reason.
    const mockPartial = createMockClient({
      mutationHandlers: {
        reflowCrossSubjectMissedSessions: args => ({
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
            unplacedSessions: [
              { studySessionId: 'sess_missed_2', learningVoidId: 'void_es', reason: 'weekly_budget_exhausted' },
            ],
            totalReflowed: 1,
            totalUnplaced: 1,
            hasOverlaps: false,
            inventoryTruncated: false,
          },
        }),
      },
    })
    const wrapperPartial = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockPartial.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-heading"]').text()).toContain('1 session could not fit')
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-body"]').text()).toContain('weekly study budget is full')

    await wrapperPartial.get('[data-testid="daily-loop-reflow-accept"]').trigger('click')
    await flushPromises()
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-heading"]').text()).toContain('Moved Distributed Systems')
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-heading"]').text()).toContain('1 session still unplaced')
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-body"]').text()).toContain('Reflowed 1 session')
    expect(wrapperPartial.get('[data-testid="daily-loop-reflow-body"]').text()).toContain('weekly study budget is full')
    wrapperPartial.unmount()

    // 7C: applied && totalReflowed === 0 && totalUnplaced === 0 shows clean completion copy (never stale "Yesterday's study session stayed open").
    const mockZeroApply = createMockClient({
      mutationHandlers: {
        reflowCrossSubjectMissedSessions: (args) => {
          if (args.apply === false) {
            return {
              enabled: true,
              applied: false,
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
          return {
            enabled: true,
            applied: true,
            inventoryTruncated: false,
            result: {
              version: 'learn-v2.m2-timetable.v1',
              timezone: 'UTC',
              reflowedSessions: [],
              unplacedSessions: [],
              totalReflowed: 0,
              totalUnplaced: 0,
              hasOverlaps: false,
              inventoryTruncated: false,
            },
          }
        },
      },
    })
    const wrapperZero = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockZeroApply.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperZero.get('[data-testid="daily-loop-reflow-accept"]').trigger('click')
    await flushPromises()
    expect(wrapperZero.get('[data-testid="daily-loop-reflow-heading"]').text()).toBe('No open sessions needed reflow')
    expect(wrapperZero.get('[data-testid="daily-loop-reflow-heading"]').text()).not.toContain('Yesterday')
    expect(wrapperZero.get('[data-testid="daily-loop-reflow-body"]').text()).toContain('already placed')
    wrapperZero.unmount()
  })

  it('Blocker 1: filters partial single-subject tradeoffs, applies grouped cumulative lifecycle changes, re-verifies server feasibility before activation, reconciles partial failures, and handles 0-option overruns', async () => {
    const base = makeBaseResponses()
    const baseBudget = {
      timezone: 'UTC',
      weeklyMinutesCap: 300,
      minRestMinutes: 10,
      dailyWindows: structuredClone(base.getLearnerWeeklyBudget.profile.dailyWindows),
    }

    // 1A: Exact Sol 6.1 @ high over-capacity scenario (300m budget, 120/105/45m targets, 400m candidate -> 370m deficit).
    // Partial single-subject reduction (105m -> 15m, freeing 90m) MUST NOT be offered.
    const severePortfolio = structuredClone(base.listSubjectPortfolio)
    severePortfolio.subjects[3]!.targetWeeklyMinutes = 400
    const severeFeasibility = evaluateSubjectFeasibility({
      budget: baseBudget,
      existingSubjects: severePortfolio.subjects.slice(0, 3).map(s => ({
        learningVoidId: s.learningVoidId,
        title: s.title,
        lifecycle: s.lifecycle as M2SubjectLifecycle,
        priority: s.priority as M2SubjectPriority,
        targetWeeklyMinutes: s.targetWeeklyMinutes ?? undefined,
      })),
      candidate: {
        learningVoidId: 'void_macro',
        title: 'Macroeconomics',
        lifecycle: 'active',
        priority: 'medium',
        requestedWeeklyMinutes: 400,
      },
    })
    const mockSevere = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => structuredClone(severePortfolio),
        previewSubjectFeasibility: () => ({ enabled: true, feasibility: structuredClone(severeFeasibility) }),
      },
    })
    const wrapperSevere = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockSevere.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperSevere.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()
    expect(wrapperSevere.find('[data-testid="daily-loop-tradeoff-option-rebalance"]').exists()).toBe(false)
    expect(wrapperSevere.find('[data-testid="daily-loop-tradeoff-option-lifecycle"]').exists()).toBe(false)
    expect(wrapperSevere.get('[data-testid="daily-loop-tradeoff-option-raise_cap"]').text()).toContain('11h 10m')
    wrapperSevere.unmount()

    // 1B: Grouped cumulative lifecycle changes cover full 150m deficit (300m budget, 120/105/45m targets, 180m candidate).
    // Verifies donor mutations run -> previewSubjectFeasibility re-runs -> ONLY THEN candidate activates.
    const callOrder: string[] = []
    const cumulativePortfolio = structuredClone(base.listSubjectPortfolio)
    cumulativePortfolio.subjects[3]!.targetWeeklyMinutes = 180
    const cumulativeSubjects = cumulativePortfolio.subjects.slice(0, 3).map(s => ({
      learningVoidId: s.learningVoidId,
      title: s.title,
      lifecycle: s.lifecycle as M2SubjectLifecycle,
      priority: s.priority as M2SubjectPriority,
      targetWeeklyMinutes: s.targetWeeklyMinutes ?? undefined,
    }))
    const mockCumulative = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => structuredClone(cumulativePortfolio),
        previewSubjectFeasibility: (args) => {
          callOrder.push('query:previewSubjectFeasibility')
          return {
            enabled: true,
            feasibility: evaluateSubjectFeasibility({
              budget: baseBudget,
              existingSubjects: cumulativeSubjects,
              candidate: {
                learningVoidId: String(args.learningVoidId),
                title: String(args.candidateTitle),
                lifecycle: args.lifecycle as M2SubjectLifecycle,
                priority: args.priority as M2SubjectPriority,
                requestedWeeklyMinutes: Number(args.requestedWeeklyMinutes),
              },
            }),
          }
        },
      },
      mutationHandlers: {
        upsertSubjectPortfolioSettings: (args) => {
          callOrder.push(`mutation:upsert:${String(args.learningVoidId)}:${String(args.lifecycle)}`)
          const target = cumulativeSubjects.find(s => s.learningVoidId === args.learningVoidId)
          if (target) {
            target.lifecycle = args.lifecycle as M2SubjectLifecycle
          }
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
            feasibilityImpact: severeFeasibility,
          }
        },
      },
    })
    const wrapperCumulative = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockCumulative.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperCumulative.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()
    expect(wrapperCumulative.find('[data-testid="daily-loop-tradeoff-option-rebalance"]').exists()).toBe(false)
    const groupedBtn = wrapperCumulative.get('[data-testid="daily-loop-tradeoff-option-lifecycle"]')
    expect(groupedBtn.text()).toContain('Spanish Reading')
    expect(groupedBtn.text()).toContain('Distributed Systems')
    await groupedBtn.trigger('click')
    await wrapperCumulative.get('[data-testid="daily-loop-confirm-tradeoff"]').trigger('click')
    await flushPromises()
    expect(callOrder).toEqual([
      'query:previewSubjectFeasibility',
      'mutation:upsert:void_es:paused',
      'mutation:upsert:void_ds:paused',
      'query:previewSubjectFeasibility',
      'mutation:upsert:void_macro:active',
    ])
    expect(wrapperCumulative.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Confirmed: Macroeconomics activated')
    wrapperCumulative.unmount()

    // 1C: Server pre-activation recheck STILL reports over_capacity -> refuses to activate candidate,
    // refreshes state, updates feasibilityPreview with fresh server result, and surfaces truthful error.
    let recheckCount = 0
    const mockRecheckFails = createMockClient({
      queryHandlers: {
        previewSubjectFeasibility: () => {
          recheckCount += 1
          return {
            enabled: true,
            feasibility: {
              ...structuredClone(base.previewSubjectFeasibility.feasibility),
              deficitMinutes: recheckCount === 1 ? 45 : 30,
              totalRequestedMinutes: recheckCount === 1 ? 345 : 330,
            },
          }
        },
      },
    })
    const wrapperRecheckFails = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockRecheckFails.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperRecheckFails.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()
    const listPortfolioBeforeConfirm = mockRecheckFails.queryCalls.filter(c => c.name === 'learnM2DailyLoop:listSubjectPortfolio').length
    await wrapperRecheckFails.get('[data-testid="daily-loop-tradeoff-option-raise_cap"]').trigger('click')
    await wrapperRecheckFails.get('[data-testid="daily-loop-confirm-tradeoff"]').trigger('click')
    await flushPromises()

    expect(recheckCount).toBe(2)
    expect(mockRecheckFails.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertLearnerWeeklyBudget')).toBe(true)
    expect(mockRecheckFails.mutationCalls.some(c => c.name === 'learnM2DailyLoop:upsertSubjectPortfolioSettings' && c.args.learningVoidId === 'void_macro')).toBe(false)
    expect(mockRecheckFails.queryCalls.filter(c => c.name === 'learnM2DailyLoop:listSubjectPortfolio').length).toBeGreaterThan(listPortfolioBeforeConfirm)
    expect(wrapperRecheckFails.vm.dailyLoop.feasibilityPreview.value?.feasibility.deficitMinutes).toBe(30)
    expect(wrapperRecheckFails.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Adjustment did not free enough weekly capacity; candidate remains paused')
    wrapperRecheckFails.unmount()

    // 1D: Step-1 donor mutation succeeds then a subsequent step fails -> catch reconciles persisted state via refreshAll().
    let upsertStep = 0
    const mockPartialFailure = createMockClient({
      queryHandlers: {
        listSubjectPortfolio: () => structuredClone(cumulativePortfolio),
        previewSubjectFeasibility: () => ({
          enabled: true,
          feasibility: evaluateSubjectFeasibility({
            budget: baseBudget,
            existingSubjects: cumulativePortfolio.subjects.slice(0, 3).map(s => ({
              learningVoidId: s.learningVoidId,
              title: s.title,
              lifecycle: s.lifecycle as M2SubjectLifecycle,
              priority: s.priority as M2SubjectPriority,
              targetWeeklyMinutes: s.targetWeeklyMinutes ?? undefined,
            })),
            candidate: {
              learningVoidId: 'void_macro',
              title: 'Macroeconomics',
              lifecycle: 'active',
              priority: 'medium',
              requestedWeeklyMinutes: 180,
            },
          }),
        }),
      },
      mutationHandlers: {
        upsertSubjectPortfolioSettings: (args) => {
          upsertStep += 1
          if (upsertStep === 2) {
            throw new Error('Second donor write failed')
          }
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
            feasibilityImpact: severeFeasibility,
          }
        },
      },
    })
    const wrapperPartialFailure = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockPartialFailure.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperPartialFailure.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()
    const refreshBeforeFail = mockPartialFailure.queryCalls.filter(c => c.name === 'learnM2DailyLoop:listSubjectPortfolio').length
    await wrapperPartialFailure.get('[data-testid="daily-loop-tradeoff-option-lifecycle"]').trigger('click')
    await wrapperPartialFailure.get('[data-testid="daily-loop-confirm-tradeoff"]').trigger('click')
    await flushPromises()
    expect(mockPartialFailure.queryCalls.filter(c => c.name === 'learnM2DailyLoop:listSubjectPortfolio').length).toBeGreaterThan(refreshBeforeFail)
    expect(wrapperPartialFailure.get('[data-testid="daily-loop-action-feedback"]').text()).toContain('Second donor write failed')
    expect(mockPartialFailure.mutationCalls.some(c => c.args.learningVoidId === 'void_macro')).toBe(false)
    wrapperPartialFailure.unmount()

    // 1E: Unresolvable overrun (options.length === 0) renders calm explanation with zero confirm CTA and fails closed.
    const mockNoOptions = createMockClient({
      queryHandlers: {
        previewSubjectFeasibility: () => ({
          enabled: true,
          feasibility: {
            version: 'learn-v2.m2-timetable.v1',
            status: 'over_capacity',
            effectiveWeeklyBudgetMinutes: 300,
            existingCommittedMinutes: 2100,
            candidateRequestedMinutes: 400,
            totalRequestedMinutes: 2500,
            remainingMinutesAfterCandidate: 0,
            deficitMinutes: 2200,
            additionalWeeklyMinutesNeeded: 2110,
            proposedRebalances: [],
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
        }),
      },
    })
    const wrapperNoOptions = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: mockNoOptions.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    await wrapperNoOptions.get('[data-testid="daily-loop-index-subject-void_macro"]').trigger('click')
    await flushPromises()
    expect(wrapperNoOptions.find('[data-testid="daily-loop-tradeoff-no-options"]').exists()).toBe(true)
    expect(wrapperNoOptions.get('[data-testid="daily-loop-tradeoff-no-options"]').text()).toContain('Lower Macroeconomics’s weekly target or free additional weekly availability')
    expect(wrapperNoOptions.find('[data-testid="daily-loop-confirm-tradeoff"]').exists()).toBe(false)
    expect(await wrapperNoOptions.vm.dailyLoop.confirmFeasibilityTradeoff()).toBe(false)
    expect(mockNoOptions.mutationCalls.filter(c => c.name === 'learnM2DailyLoop:upsertSubjectPortfolioSettings')).toHaveLength(0)
    wrapperNoOptions.unmount()
  })

  it('Blocker 2: persists Improving status on Practise unseen case without unbacked queue claims, wires /app/learn/:voidId navigation, handles subject-less rows, and clears confirmation on status revert', async () => {
    const base = makeBaseResponses()
    const customMisconceptions = structuredClone(base.getMisconceptionRegister)
    customMisconceptions.items.push({
      resolutionKey: 'cross_subject_units||',
      tag: 'cross_subject_units',
      objectiveId: null,
      objectiveTitle: null,
      learningVoidId: null,
      subjectTitle: null,
      conceptKey: 'units.dimensional',
      recurrenceCount: 2,
      firstSeenAt: FIXED_NOW_UTC_MS - 86_400_000 * 3,
      lastSeenAt: FIXED_NOW_UTC_MS - 86_400_000,
      status: 'active',
      resolvedAt: null,
      learnerNote: null,
    })
    customMisconceptions.totalCount = customMisconceptions.items.length
    customMisconceptions.activeCount += 1

    const mock = createMockClient({
      queryHandlers: {
        getMisconceptionRegister: () => structuredClone(customMisconceptions),
      },
      mutationHandlers: {
        updateMisconceptionStatus: (args) => {
          const item = customMisconceptions.items.find(
            entry => entry.tag === args.tag && (entry.objectiveId ?? undefined) === args.objectiveId,
          )
          if (item) {
            item.status = args.status as 'active' | 'improving' | 'resolved'
            if (typeof args.learnerNote === 'string') {
              item.learnerNote = args.learnerNote
            }
          }
          return {
            enabled: true,
            resolution: {
              resolutionKey: item?.resolutionKey ?? `${String(args.tag).toLowerCase()}|${args.objectiveId ?? ''}|`,
              tag: args.tag,
              objectiveId: args.objectiveId ?? null,
              learningVoidId: item?.learningVoidId ?? null,
              conceptKey: args.conceptKey ?? null,
              status: args.status,
              resolvedAt: args.status === 'resolved' ? FIXED_NOW_UTC_MS : null,
              learnerNote: args.learnerNote ?? null,
              revision: 2,
              updatedAt: FIXED_NOW_UTC_MS,
            },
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
        initialPane: 'review',
      },
    })
    await flushPromises()

    // 2A: Misconception with learningVoidId -> persists status:'improving', shows Marked improving + Open subject to practise.
    const subjectKey = 'base_rate_neglect|obj_bayes|'
    await wrapper.get(`[data-testid="daily-loop-misc-practice-toggle-${subjectKey}"]`).trigger('click')
    const subjectConsequence = wrapper.get(`[data-testid="daily-loop-misc-consequence-${subjectKey}"]`)
    expect(subjectConsequence.text()).toContain('Marks this misconception Improving in your register')
    expect(subjectConsequence.text()).not.toContain('Queued for next session')
    expect(subjectConsequence.text()).not.toContain('Confirm queue')

    await wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectKey}"]`).trigger('click')
    await flushPromises()
    const practiceMutation = mock.mutationCalls.find(
      c => c.name === 'learnM2DailyLoop:updateMisconceptionStatus' && c.args.tag === 'base_rate_neglect',
    )
    expect(practiceMutation?.args.status).toBe('improving')
    expect(String(practiceMutation?.args.learnerNote ?? '')).not.toMatch(/queued/iu)
    expect(wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectKey}"]`).text()).toContain('Marked improving')
    expect(wrapper.text()).not.toContain('Queued for next session')

    const openSubjectBtn = wrapper.get(`[data-testid="daily-loop-misc-open-subject-${subjectKey}"]`)
    expect(openSubjectBtn.text()).toContain('Open subject to practise')
    await openSubjectBtn.trigger('click')
    expect(wrapper.emitted('open-subject-practice')).toEqual([['void_prob']])

    // Changing status back to 'active' via select clears confirmedPracticeKeys so UI stays server-truthful.
    await wrapper.get(`[data-testid="daily-loop-misc-status-${subjectKey}"]`).setValue('active')
    await flushPromises()
    expect(wrapper.vm.dailyLoop.confirmedPracticeKeys.value[subjectKey]).toBeUndefined()
    expect(wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectKey}"]`).text()).toBe('Mark improving')
    expect(wrapper.find(`[data-testid="daily-loop-misc-open-subject-${subjectKey}"]`).exists()).toBe(false)

    // 2B: Subject-less misconception (learningVoidId === null) -> shows "Marked improving · Saved in register" and NO Open subject button.
    const subjectlessKey = 'cross_subject_units||'
    await wrapper.get(`[data-testid="daily-loop-misc-practice-toggle-${subjectlessKey}"]`).trigger('click')
    await wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectlessKey}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectlessKey}"]`).text()).toContain('Marked improving · Saved in register')
    expect(wrapper.find(`[data-testid="daily-loop-misc-open-subject-${subjectlessKey}"]`).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Queued for next session')

    // 2C: Pending checkingAccess keeps practice controls disabled (G-06 / G-08).
    await wrapper.setProps({ checkingAccess: true })
    await flushPromises()
    expect(wrapper.get(`[data-testid="daily-loop-misc-practice-toggle-${subjectlessKey}"]`).attributes('disabled')).toBeDefined()
    expect(wrapper.get(`[data-testid="daily-loop-misc-practice-confirm-${subjectlessKey}"]`).attributes('disabled')).toBeDefined()
    wrapper.unmount()

    // 2D: today.vue route wiring handles @open-subject-practice -> navigateTo('/app/learn/' + encodeURIComponent(learningVoidId)).
    todayQueryDataRef.value = { status: 'empty' }
    const TodayPage = await import('~/pages/app/learn/today.vue')
    const wrapperPage = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    todayRouteHarness.triggerOpenSubjectPractice!('void_prob')
    await flushPromises()
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_prob')

    todayRouteHarness.triggerOpenSubjectPractice!('void/special 1')
    await flushPromises()
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void%2Fspecial%201')
    wrapperPage.unmount()
    todayQueryDataRef.value = null
  })

  it('M2 Exit Blocker 4: today.vue preserves generation retry recovery, planPage, checkLock, and listedPointers when Daily Loop desk is enabled', async () => {
    retryGenerationMutateSpy.mockClear()
    const TodayPage = await import('~/pages/app/learn/today.vue')

    // 1. Blocked generation failure with canRetryGeneration: true MUST surface recovery & retry button, NOT hide behind Daily Loop desk.
    todayQueryDataRef.value = {
      status: 'blocked',
      reason: 'generation_failed',
      sessionId: 'sess_blocked_retry_1',
      sessionRevision: 7,
      canRetryGeneration: true,
    }
    const blockedWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
          LearnV2MeasurementTodayChecks: { template: '<div data-testid="today-checks-stub" />' },
          LearnV2TodayPlanNotice: { props: ['notice'], template: '<div data-testid="today-plan-notice-stub">{{ notice?.kind }}</div>' },
        },
      },
    })
    await flushPromises()

    expect(blockedWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(false)
    expect(blockedWrapper.find('[data-testid="learn-v2-today-blocked"]').exists()).toBe(true)
    const retryBtn = blockedWrapper.get('[data-testid="learn-v2-retry-generation"]')
    await retryBtn.trigger('click')
    await flushPromises()
    expect(retryGenerationMutateSpy).toHaveBeenCalledTimes(1)
    expect(retryGenerationMutateSpy).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: 'sess_blocked_retry_1',
      expectedSessionRevision: 7,
      idempotencyKey: expect.stringMatching(/^learn-v2-session-retry/),
    }))
    blockedWrapper.unmount()

    // 2. Plan capacity gate (planPage) MUST NOT be displaced by Daily Loop desk.
    todayQueryDataRef.value = {
      status: 'blocked',
      reason: 'today_candidate_limit',
      planIncomplete: true,
      planRoute: '/app/learn',
    }
    const planWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
          LearnV2MeasurementTodayChecks: { template: '<div data-testid="today-checks-stub" />' },
          LearnV2TodayPlanNotice: { props: ['notice'], template: '<div data-testid="today-plan-notice-stub">{{ notice?.kind }}</div>' },
        },
      },
    })
    await flushPromises()
    expect(planWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(false)
    expect(planWrapper.find('[data-testid="learn-v2-today-plan"]').exists()).toBe(true)
    planWrapper.unmount()

    // 3. Active checkLock on a ready candidate MUST route to TodaySession with checkLock rather than bypassing via Daily Loop desk.
    const checkPointer = {
      version: 'learn-v2.today-check-pointer.v2',
      reference: 'check_ref_1',
      state: 'ready',
      timing: 'this_session',
      topic: 'Bayes Theorem',
      destination: {
        kind: 'canvas',
        threadId: 'thread_1',
        route: '/app/learn/void/thread_1?check=check_ref_1',
      },
    }
    todayQueryDataRef.value = {
      status: 'ready',
      learningVoidId: 'void_A',
      sessionId: 'sess_locked_1',
      sessionRevision: 2,
      content: { revision: 1 },
      plan: { recordRevision: 1, blueprintRecordRevision: 1 },
      objective: { title: 'Locked Objective', estimatedMinutes: 20 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
      assessment: { kind: 'check', check: checkPointer },
    }
    const checkLockWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['checkLock', 'candidate'],
            template: '<section data-testid="today-session-check-lock">{{ candidate.studySessionId }}:{{ checkLock?.reference }}</section>',
          },
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(checkLockWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(false)
    expect(checkLockWrapper.get('[data-testid="today-session-check-lock"]').text()).toBe('sess_locked_1:check_ref_1')
    checkLockWrapper.unmount()

    // 4. Normal ready (without checkLock) with checkPointers renders Daily Loop desk AND keeps scheduled check pointers visible.
    todayQueryDataRef.value = {
      status: 'ready',
      learningVoidId: 'void_A',
      sessionId: 'sess_ready_1',
      sessionRevision: 1,
      content: { revision: 1 },
      plan: { recordRevision: 1, blueprintRecordRevision: 1 },
      objective: { title: 'Ready Objective', estimatedMinutes: 20 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
      checkPointers: {
        version: 'learn-v2.today-check-pointer.v2',
        checks: [checkPointer],
      },
    }
    const readyWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
          LearnV2MeasurementTodayChecks: { template: '<div data-testid="today-checks-alongside-desk">scheduled-check</div>' },
        },
      },
    })
    await flushPromises()
    expect(readyWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(true)
    expect(readyWrapper.find('[data-testid="today-checks-alongside-desk"]').exists()).toBe(true)
    readyWrapper.unmount()

    // 5. Empty state still renders Daily Loop desk cleanly.
    todayQueryDataRef.value = { status: 'empty' }
    const emptyWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(emptyWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(true)
    emptyWrapper.unmount()
  })

  it('PR #909 Fix 1: ready native assessment.state and matching native admittedChecks take precedence over Daily Loop desk and preserve canonical learn-v2-start flow', async () => {
    const TodayPage = await import('~/pages/app/learn/today.vue')

    // 1. Ready native Today check via todayAssessmentSummary ({ kind: 'check', state: { status: 'available', phase: 'ready' } })
    //    MUST bypass Daily Loop desk and mount LearnV2TodaySession with nativeCheckActive=true and checkLock=null (preserving learn-v2-start!).
    todayQueryDataRef.value = {
      status: 'ready',
      sessionId: 'sess_native_ready_1',
      sessionRevision: 2,
      content: { revision: 1 },
      plan: { recordRevision: 1, blueprintRecordRevision: 1 },
      objective: { title: 'Native Delayed Check Objective', estimatedMinutes: 15 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
      assessment: {
        kind: 'check',
        reasonCode: null,
        state: {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          assessmentOpportunityId: 'opp_native_1',
          revision: 1,
          phase: 'ready',
          submissionId: null,
        },
      },
    }
    const nativeStateWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['candidate', 'checkLock', 'nativeCheckActive'],
            template: '<section data-testid="native-check-session">{{ candidate.studySessionId }}:{{ String(Boolean(checkLock)) }}:{{ String(Boolean(nativeCheckActive)) }}</section>',
          },
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(nativeStateWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(false)
    expect(nativeStateWrapper.get('[data-testid="native-check-session"]').text()).toBe('sess_native_ready_1:false:true')
    nativeStateWrapper.unmount()

    // 2. Real LearnV2TodaySession mounted by today.vue for a matching ready native admission preserves canonical [data-testid="learn-v2-start"] (NOT locked as canvas check).
    todayQueryDataRef.value = {
      status: 'ready',
      sessionId: 'sess_native_admitted_1',
      sessionRevision: 2,
      content: { revision: 1 },
      plan: { recordRevision: 1, blueprintRecordRevision: 1 },
      objective: { title: 'Admitted Native Check Objective', estimatedMinutes: 15 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
      admittedChecks: [
        {
          reference: 'native_ref_1',
          assessmentOpportunityId: 'opp_native_admitted_1',
          ledgerRevision: 3,
          primary: true,
          state: 'ready',
          destination: {
            kind: 'today',
            studySessionId: 'sess_native_admitted_1',
            sessionRevision: 2,
            contentRevision: 1,
          },
        },
      ],
    }
    const realNativeWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(realNativeWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(false)
    expect(realNativeWrapper.find('[data-testid="learn-v2-session-locked"]').exists()).toBe(false)
    expect(realNativeWrapper.find('[data-testid="learn-v2-start"]').exists()).toBe(true)
    expect(realNativeWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    realNativeWrapper.unmount()

    // 3. Non-matching native admission (for a different studySessionId) or already-submitted terminal state does NOT block Daily Loop desk.
    todayQueryDataRef.value = {
      status: 'ready',
      sessionId: 'sess_ordinary_1',
      sessionRevision: 1,
      content: { revision: 1 },
      plan: { recordRevision: 1, blueprintRecordRevision: 1 },
      objective: { title: 'Ordinary Ready Session', estimatedMinutes: 25 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
      assessment: {
        kind: 'check',
        reasonCode: null,
        state: {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          assessmentOpportunityId: 'opp_terminal_1',
          revision: 3,
          phase: 'scored_fail',
          submissionId: 'sub_terminal_1',
        },
      },
      admittedChecks: [
        {
          reference: 'native_other_1',
          assessmentOpportunityId: 'opp_other_1',
          ledgerRevision: 1,
          primary: false,
          state: 'ready',
          destination: {
            kind: 'today',
            studySessionId: 'sess_other_99',
            sessionRevision: 1,
            contentRevision: 1,
          },
        },
      ],
    }
    const ordinaryWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: true,
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(ordinaryWrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(true)
    ordinaryWrapper.unmount()
  })

  it('PR #909 Fix 2: TodayBriefingPane excludes completed sessions from primary Start CTA, picks next open session, and renders clean completed state when all today sessions are completed', async () => {
    // Part A: 1 completed high-priority session + 1 open medium-priority session today -> primary Start CTA targets open session, NEVER completed session!
    const baseA = makeBaseResponses()
    const completedAndOpenMock = createMockClient({
      queryHandlers: {
        computeCrossSubjectTimetable: () => ({
          ...baseA.computeCrossSubjectTimetable,
          timetable: {
            ...baseA.computeCrossSubjectTimetable.timetable,
            allocatedMinutes: 55,
            remainingCapacityMinutes: 245,
            blocks: [
              {
                blockId: 'existing:sess_done_prob',
                learningVoidId: 'void_prob',
                subjectTitle: 'Applied Probability & Bayes',
                priority: 'high',
                kind: 'retention_review',
                isRetentionCritical: true,
                startAt: Date.UTC(2026, 11, 14, 9, 0),
                endAt: Date.UTC(2026, 11, 14, 9, 30),
                durationMinutes: 30,
                localDate: '2026-12-14',
                offsetMinutes: 0,
                existingSessionId: 'sess_done_prob',
                existingSessionStatus: 'completed',
                isCompleted: true,
              },
              {
                blockId: 'existing:sess_open_ds',
                learningVoidId: 'void_ds',
                subjectTitle: 'Distributed Systems',
                priority: 'medium',
                kind: 'learning',
                isRetentionCritical: false,
                startAt: Date.UTC(2026, 11, 14, 18, 30),
                endAt: Date.UTC(2026, 11, 14, 18, 55),
                durationMinutes: 25,
                localDate: '2026-12-14',
                offsetMinutes: 0,
                existingSessionId: 'sess_open_ds',
                existingSessionStatus: 'ready',
              },
            ],
          },
        }),
      },
    })

    const mixedWrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: completedAndOpenMock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(mixedWrapper.get('[data-testid="daily-loop-today-title"]').text()).toBe('Distributed Systems')
    expect(mixedWrapper.get('[data-testid="daily-loop-week-summary"]').text()).toContain('0h 55m / 5h 00m')
    await mixedWrapper.get('[data-testid="daily-loop-start-cta"]').trigger('click')
    expect(mixedWrapper.emitted('start-session')?.[0]).toEqual([
      { learningVoidId: 'void_ds', studySessionId: 'sess_open_ds', plannedMinutes: 25 },
    ])
    mixedWrapper.unmount()

    // Part B: ALL sessions scheduled for today are completed -> clean completed state rendered, NO primary Start CTA!
    const allCompletedMock = createMockClient({
      queryHandlers: {
        computeCrossSubjectTimetable: () => ({
          ...baseA.computeCrossSubjectTimetable,
          timetable: {
            ...baseA.computeCrossSubjectTimetable.timetable,
            allocatedMinutes: 30,
            remainingCapacityMinutes: 270,
            blocks: [
              {
                blockId: 'existing:sess_done_prob',
                learningVoidId: 'void_prob',
                subjectTitle: 'Applied Probability & Bayes',
                priority: 'high',
                kind: 'retention_review',
                isRetentionCritical: true,
                startAt: Date.UTC(2026, 11, 14, 9, 0),
                endAt: Date.UTC(2026, 11, 14, 9, 30),
                durationMinutes: 30,
                localDate: '2026-12-14',
                offsetMinutes: 0,
                existingSessionId: 'sess_done_prob',
                existingSessionStatus: 'completed',
                isCompleted: true,
              },
            ],
          },
        }),
      },
    })

    const completedWrapper = await mountSuspended(DailyLoopEntry, {
      props: {
        enabled: true,
        allowed: true,
        checkingAccess: false,
        client: allCompletedMock.client,
        nowUtcMs: FIXED_NOW_UTC_MS,
      },
    })
    await flushPromises()
    expect(completedWrapper.find('[data-testid="daily-loop-completed-card"]').exists()).toBe(true)
    expect(completedWrapper.find('[data-testid="daily-loop-start-cta"]').exists()).toBe(false)
    expect(completedWrapper.get('[data-testid="daily-loop-today-pill"]').text()).toContain('30 min completed')
    expect(completedWrapper.get('[data-testid="daily-loop-week-summary"]').text()).toContain('0h 30m / 5h 00m')
    expect(completedWrapper.emitted('start-session')).toBeUndefined()
    completedWrapper.unmount()
  })

  it('PR #909 Fix 3: today.vue honors exact studySessionId match for same-day early Start when ordinary getToday omits learningVoidId, while preserving cross-subject mismatch routing', async () => {
    navigateToSpy.mockClear()
    const TodayPage = await import('~/pages/app/learn/today.vue')

    // Ordinary registered getToday ready payload intentionally OMITS learningVoidId (convex/learnV2Today.ts:1599).
    todayQueryDataRef.value = {
      status: 'ready',
      sessionId: 'sess_same_day_early_1',
      sessionRevision: 1,
      content: { revision: 2 },
      plan: { recordRevision: 3, blueprintRecordRevision: 4 },
      objective: { title: 'Same-Day Early Objective', estimatedMinutes: 25 },
      scheduledStartAt: FIXED_NOW_UTC_MS + 3_600_000,
      timezone: 'UTC',
    }
    const wrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['candidate'],
            template: '<section data-testid="early-start-session">{{ candidate.studySessionId }}</section>',
          },
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="daily-loop-route-stub"]').exists()).toBe(true)

    // 1. Missing payload.studySessionId with omitted current.learningVoidId MUST NOT blindly start a different subject -> navigates to subject overview!
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_other', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapper.find('[data-testid="early-start-session"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_other')

    // 2. Mismatched payload.studySessionId navigates to target session route.
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_prob', studySessionId: 'sess_different_2', plannedMinutes: 25 })
    await flushPromises()
    expect(wrapper.find('[data-testid="early-start-session"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_prob/sessions/sess_different_2')

    // 3. Exact payload.studySessionId === current.studySessionId with omitted current.learningVoidId launches inline via beginSession() (NO navigateTo)!
    navigateToSpy.mockClear()
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_prob', studySessionId: 'sess_same_day_early_1', plannedMinutes: 25 })
    await flushPromises()
    expect(navigateToSpy).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="early-start-session"]').text()).toBe('sess_same_day_early_1')
    wrapper.unmount()

    // 4. When current.learningVoidId IS present and differs from payload.learningVoidId, even matching studySessionId does NOT bypass cross-subject guard!
    todayQueryDataRef.value = {
      status: 'ready',
      learningVoidId: 'void_A',
      sessionId: 'sess_explicit_void_1',
      sessionRevision: 1,
      content: { revision: 2 },
      plan: { recordRevision: 3, blueprintRecordRevision: 4 },
      objective: { title: 'Explicit Void Objective', estimatedMinutes: 25 },
      scheduledStartAt: FIXED_NOW_UTC_MS,
      timezone: 'UTC',
    }
    const explicitWrapper = await mountSuspended(TodayPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['candidate'],
            template: '<section data-testid="explicit-void-session">{{ candidate.studySessionId }}</section>',
          },
          LearnV2CalendarProjectionCard: true,
        },
      },
    })
    await flushPromises()
    navigateToSpy.mockClear()
    todayRouteHarness.triggerStartSession!({ learningVoidId: 'void_B', studySessionId: 'sess_explicit_void_1', plannedMinutes: 25 })
    await flushPromises()
    expect(explicitWrapper.find('[data-testid="explicit-void-session"]').exists()).toBe(false)
    expect(navigateToSpy).toHaveBeenLastCalledWith('/app/learn/void_B/sessions/sess_explicit_void_1')
    explicitWrapper.unmount()
  })
})
