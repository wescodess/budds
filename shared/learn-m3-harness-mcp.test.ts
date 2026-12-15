// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { MAX_PORTFOLIO_SUBJECTS } from './learn-m3-billing'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  buddsManageSubjectOutputSchema,
  buddsStartDayOutputSchema,
  M3_HARNESS_LIMITS,
} from './learn-m3-harness-mcp'

describe('M3 Harness MCP 64-subject portfolio ceiling alignment', () => {
  test('aligns M3_HARNESS_LIMITS.maxActiveSubjects with MAX_PORTFOLIO_SUBJECTS (64)', () => {
    expect(MAX_PORTFOLIO_SUBJECTS).toBe(64)
    expect(M3_HARNESS_LIMITS.maxActiveSubjects).toBe(MAX_PORTFOLIO_SUBJECTS)
    expect(M3_HARNESS_LIMITS.maxReflowChanges).toBe(MAX_PORTFOLIO_SUBJECTS)
  })

  test('buddsStartDayOutputSchema and buddsManageSubjectOutputSchema accept 24, 25, 32, 33, and 64 subjects and reject 65', () => {
    const makeSubjects = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        learningVoidId: `void_subject_${String(idx).padStart(4, '0')}`,
        title: `Subject ${idx + 1}`,
        lifecycle: 'active' as const,
        priority: 'medium' as const,
        overdueFsrs7ReviewsCount: 0,
        nextObjectiveId: null,
        nextObjectiveTitle: null,
      }))

    for (const count of [24, 25, 32, 33, 64]) {
      const startDay = buddsStartDayOutputSchema.safeParse({
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: 'remote_mcp',
        energyMode: 'standard_25',
        recommendedDurationMinutes: 25,
        briefingSummary: `Today has ${count} active subjects.`,
        activeSubjects: makeSubjects(count),
        overdueFsrs7ReviewsCount: 0,
        prioritySession: null,
        minimumDayOption: {
          energyMode: 'minimum_15',
          durationMinutes: 15,
          studySessionId: null,
          summary: 'Complete a 15-minute review.',
        },
        hasHighStakesSealedCheck: false,
        sealedInAppPreferredSignal: {
          required: false,
          reason: null,
          sealedDeepLinkUrl: null,
        },
      })
      expect(startDay.success, `budds_start_day should accept ${count} subjects`).toBe(true)

      const manage = buddsManageSubjectOutputSchema.safeParse({
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane: 'remote_mcp',
        stage: 'propose',
        action: 'enroll_proposal',
        mutated: false,
        feasibilityPreview: {
          feasible: true,
          projectedWeeklyMinutes: 1200,
          availableWeeklyBudgetMinutes: 1800,
          impactedSubjectIds: makeSubjects(count).map(s => s.learningVoidId),
          summary: 'Feasible.',
        },
        confirmationToken: 'cnf_validtoken00000000000000',
        expiresAt: 1_800_000_000_000,
        idempotentReplay: false,
      })
      expect(manage.success, `budds_manage_subject propose should accept ${count} impactedSubjectIds`).toBe(true)
    }

    const overStartDay = buddsStartDayOutputSchema.safeParse({
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'remote_mcp',
      energyMode: 'standard_25',
      recommendedDurationMinutes: 25,
      briefingSummary: 'Today has 65 active subjects.',
      activeSubjects: makeSubjects(65),
      overdueFsrs7ReviewsCount: 0,
      prioritySession: null,
      minimumDayOption: {
        energyMode: 'minimum_15',
        durationMinutes: 15,
        studySessionId: null,
        summary: 'Complete a 15-minute review.',
      },
      hasHighStakesSealedCheck: false,
      sealedInAppPreferredSignal: {
        required: false,
        reason: null,
        sealedDeepLinkUrl: null,
      },
    })
    expect(overStartDay.success).toBe(false)

    const overManage = buddsManageSubjectOutputSchema.safeParse({
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'remote_mcp',
      stage: 'propose',
      action: 'enroll_proposal',
      mutated: false,
      feasibilityPreview: {
        feasible: true,
        projectedWeeklyMinutes: 1200,
        availableWeeklyBudgetMinutes: 1800,
        impactedSubjectIds: makeSubjects(65).map(s => s.learningVoidId),
        summary: 'Feasible.',
      },
      confirmationToken: 'cnf_validtoken00000000000000',
      expiresAt: 1_800_000_000_000,
      idempotentReplay: false,
    })
    expect(overManage.success).toBe(false)
  })
})
