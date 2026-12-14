import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { nextTick, ref } from 'vue'
import { m2TutorApiRequestSchema } from '#shared/learn-m2-tutor'
import { T2_REQUIRED_LABEL } from '#shared/learn-phase-g-discovery'
import InSessionTutorEntry from '~/components/learn/in-session-tutor/InSessionTutorEntry.vue'
import MarginCompanionWorkspace from '~/components/learn/in-session-tutor/MarginCompanionWorkspace.vue'
import type { LearnInSessionTutorClient } from '~/composables/useLearnInSessionTutor'
import type { M2TutorContextDto, M2WorkingStateDto } from '~/utils/learn-in-session-tutor'

const isOnlineRef = ref(true)
const convexQuerySpy = vi.fn(() => ({ data: ref(null), error: ref(null) }))
const convexMutationSpy = vi.fn(() => ({ mutate: vi.fn() }))
const tutorFetchSpy = vi.fn()

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline: isOnlineRef }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: ref(null) }))
mockNuxtImport('useConvexQuery', () => (refFn: unknown, args: unknown, opts: unknown) => convexQuerySpy(refFn, args, opts))
mockNuxtImport('useConvexMutation', () => (refFn: unknown) => convexMutationSpy(refFn))
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn() }))
mockNuxtImport('$fetch', () => (request: Parameters<typeof $fetch>[0], options: Parameters<typeof $fetch>[1]) =>
  String(request).startsWith('/api/learn/tutor') ? tutorFetchSpy(request, options) : globalThis.$fetch(request, options),
)

const SESSION_ID = 'study_session_888123'
const VOID_ID = 'learning_void_888123'
const OBJECTIVE_ID = 'learn_obj_888123'

function makeBaseContext(overrides: Partial<M2TutorContextDto> = {}): M2TutorContextDto {
  return {
    enabled: true,
    policyVersion: 'learn-v2.m2-tutor.v1',
    studySessionId: SESSION_ID,
    learningVoidId: VOID_ID,
    subjectTitle: 'Probability & Statistical Thinking',
    stepKey: 'primary',
    objective: {
      objectiveId: OBJECTIVE_ID,
      title: 'Bayes’ Theorem and conditional updating',
      capability: 'Step-by-step numbers before symbolic proof · Watch base-rate neglect',
      depth: 'working',
    },
    state: {
      stepKey: 'primary',
      attemptCycle: 1,
      currentHintTier: 0,
      nextHintTier: 1,
      nextHintTierCode: 'H1_question',
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      sealedAssessmentLocked: false,
      lastTurnSequence: 0,
    },
    sealedAssessmentLocked: false,
    assistedAttemptContaminated: false,
    freshProblemEligible: false,
    pinnedSources: [
      {
        sourceSnapshotId: 'snap_openstax_01',
        title: 'OpenStax Introductory Statistics, Ch. 3.3',
        origin: 'folder_document',
        provenanceTier: 'T0',
        publicLocator: null,
        verifiedExcerpts: [
          {
            excerptId: 'ex_1',
            locator: 'Ch. 3.3',
            excerpt: 'P(A|B) = [P(B|A) · P(A)] / P(B). When a condition is rare, the base rate P(A) dominates the denominator.',
          },
        ],
      },
      {
        sourceSnapshotId: 'snap_mit_02',
        title: 'MIT OCW 18.05 Reading 3',
        origin: 'folder_document',
        provenanceTier: 'T0',
        publicLocator: null,
        verifiedExcerpts: [
          {
            excerptId: 'ex_2',
            locator: 'Reading 3',
            excerpt: 'In 1,000 cases with 1% prevalence, 90% sensitivity and 5% false-positive rate yield 9 true positives and ~50 false positives.',
          },
        ],
      },
    ],
    pinnedSourceSnapshotIds: ['snap_openstax_01', 'snap_mit_02'],
    omittedWithdrawnSourceCount: 0,
    submissionEvidenceWithdrawn: false,
    learnerBrief: {
      briefSnapshotId: 'brief_1',
      purpose: 'guided_practice',
      followUpReason: 'base_rate_neglect',
      workload: 'standard',
      effectiveScheduledMinutes: 20,
      retrievalStatus: 'ready',
      remediationRepairStrategy: 'natural_frequencies_first',
      staleContext: false,
      hasModelContext: true,
    },
    safeLessonHighlights: [
      'A screening test detects a rare river contaminant present in 2% of samples. The test flags 95% of contaminated samples correctly, and falsely flags 6% of clean samples. If a sample tests positive, is it more likely contaminated or clean? [1][2]',
    ],
    recentTurns: [],
    truncated: false,
    ...overrides,
  }
}

function makeWorkingState(overrides: Partial<M2WorkingStateDto> = {}): M2WorkingStateDto {
  return {
    studySessionId: SESSION_ID,
    learningVoidId: VOID_ID,
    phase: 'guided_practice',
    resumePhase: 'guided_practice',
    draftText: 'Saved working draft from reload',
    draftRevision: 2,
    activeStudySeconds: 720,
    activeStudyMinutes: 12,
    hintTierUsed: 0,
    assistedHelpUsed: false,
    timerState: 'running',
    lastSavedAt: Date.now() - 5_000,
    endedPartiallyAt: null,
    updatedAt: Date.now() - 5_000,
    ...overrides,
  }
}

function createMockClient(opts: {
  initialContext?: unknown
  initialWorkingState?: unknown
} = {}) {
  let pushContext: ((val: unknown) => void) | null = null
  let pushContextError: ((err: unknown) => void) | null = null
  let pushWorking: ((val: unknown) => void) | null = null

  const subscribeTutorContext = vi.fn((_args, onData, onError) => {
    pushContext = onData
    pushContextError = onError
    if (opts.initialContext !== undefined) {
      onData(opts.initialContext)
    }
    return () => {
      pushContext = null
      pushContextError = null
    }
  })

  const subscribeWorkingState = vi.fn((_args, onData) => {
    pushWorking = onData
    if (opts.initialWorkingState !== undefined) {
      onData(opts.initialWorkingState)
    }
    return () => {
      pushWorking = null
    }
  })

  const fetchTutor = vi.fn()
  const requestFreshProblem = vi.fn()
  const saveWorkingState = vi.fn(async (args) => ({
    enabled: true,
    status: 'saved',
    workingState: {
      ...makeWorkingState(),
      ...args,
      activeStudyMinutes: Math.floor(args.activeStudySeconds / 60),
      lastSavedAt: Date.now(),
      updatedAt: Date.now(),
    },
  }))
  const endSessionPartially = vi.fn(async (args) => ({
    enabled: true,
    resumable: true,
    workingState: {
      ...makeWorkingState(),
      ...args,
      phase: 'paused_partial',
      timerState: 'paused',
      activeStudyMinutes: Math.floor((args.activeStudySeconds ?? 720) / 60),
      endedPartiallyAt: Date.now(),
      lastSavedAt: Date.now(),
      updatedAt: Date.now(),
    },
  }))

  const client: LearnInSessionTutorClient = {
    subscribeTutorContext,
    subscribeWorkingState,
    fetchTutor,
    requestFreshProblem,
    saveWorkingState,
    endSessionPartially,
  }

  return {
    client,
    spies: {
      subscribeTutorContext,
      subscribeWorkingState,
      fetchTutor,
      requestFreshProblem,
      saveWorkingState,
      endSessionPartially,
    },
    emitContext: (val: unknown) => pushContext?.(val),
    emitContextError: (err: unknown) => pushContextError?.(err),
    emitWorking: (val: unknown) => pushWorking?.(val),
  }
}

describe('M2-A Margin Companion In-Session Grounded Tutor UI', () => {
  beforeEach(() => {
    isOnlineRef.value = true
    convexQuerySpy.mockClear()
    convexMutationSpy.mockClear()
    tutorFetchSpy.mockReset()
    window.sessionStorage.clear()
  })

  it('off-mode (default and explicit enabled: false) renders zero tutor UI and fires zero queries, mutations, or fetches', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    const defaultOffWrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        client,
      },
    })
    await flushPromises()
    expect(defaultOffWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(spies.subscribeTutorContext).not.toHaveBeenCalled()
    expect(spies.subscribeWorkingState).not.toHaveBeenCalled()
    expect(spies.fetchTutor).not.toHaveBeenCalled()
    expect(spies.saveWorkingState).not.toHaveBeenCalled()
    expect(convexQuerySpy).not.toHaveBeenCalled()
    expect(convexMutationSpy).not.toHaveBeenCalled()
    defaultOffWrapper.unmount()

    const explicitOffWrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        enabled: false,
        client,
      },
    })
    await flushPromises()
    expect(explicitOffWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(spies.subscribeTutorContext).not.toHaveBeenCalled()
    explicitOffWrapper.unmount()
  })

  it('keeps all gated CTAs disabled while checkingAccess is pending (G-06 / G-08)', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        checkingAccess: true,
        client,
      },
    })
    await flushPromises()

    // While checkingAccess is true, subscriptions do not start and every action CTA stays disabled.
    expect(spies.subscribeTutorContext).not.toHaveBeenCalled()
    expect(spies.subscribeWorkingState).not.toHaveBeenCalled()

    for (const testId of [
      'tutor-mode-explain_simpler',
      'tutor-mode-go_deeper',
      'tutor-mode-show_diagram',
      'tutor-revise-draft-btn',
      'tutor-next-hint-btn',
      'tutor-try-fresh-btn',
      'mc-timer-toggle',
      'mc-end-session-btn',
      'mc-submit-draft-btn',
    ]) {
      const btn = wrapper.get(`[data-testid="${testId}"]`)
      expect((btn.element as HTMLButtonElement).disabled, testId).toBe(true)
      await btn.trigger('click')
    }

    expect(spies.fetchTutor).not.toHaveBeenCalled()
    expect(spies.requestFreshProblem).not.toHaveBeenCalled()
    expect(spies.saveWorkingState).not.toHaveBeenCalled()
    expect(spies.endSessionPartially).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('wires all 6 Calm Warm Focus actions, 4-tier hint ladder, Assisted pill, fresh independent problem reset, and keyboard focus retention', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    const mockMermaidRenderer = vi.fn(async () => ({
      ok: true as const,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 180" role="img"><rect x="10" y="10" width="120" height="40" /><text x="70" y="34">1,000 samples</text></svg>',
      titleId: 'diag-title',
      descId: 'diag-desc',
      diagramType: 'flowchart' as const,
      entityCount: 2,
      edgeCount: 1,
    }))

    let seq = 0
    spies.fetchTutor.mockImplementation(async (payload) => {
      // Contract assertion: every dispatched payload passes real shared Zod validator.
      expect(m2TutorApiRequestSchema.safeParse(payload).success).toBe(true)
      seq += 1
      if (payload.action === 'explain_simpler') {
        return {
          enabled: true,
          policyVersion: 'learn-v2.m2-tutor.v1',
          action: 'explain_simpler',
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          awardsMastery: false,
          turn: {
            turnId: `turn_${seq}`,
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: seq,
            action: 'explain_simpler',
            hintTierDisclosed: null,
            hintTierCode: null,
            currentHintTierAfter: 0,
            assistedAttemptContaminated: false,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: null,
            tutorResponse: 'Imagine testing 1,000 river samples instead of percentages [2]. Only 20 are contaminated [1].',
            mermaidSource: null,
            mermaidDescription: null,
            citedSourceSnapshotIds: ['snap_openstax_01', 'snap_mit_02'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
          state: {
            stepKey: 'primary',
            attemptCycle: 1,
            currentHintTier: 0,
            nextHintTier: 1,
            nextHintTierCode: 'H1_question',
            assistedAttemptContaminated: false,
            freshProblemEligible: false,
            sealedAssessmentLocked: false,
            lastTurnSequence: seq,
          },
        }
      }
      if (payload.action === 'go_deeper') {
        return {
          enabled: true,
          policyVersion: 'learn-v2.m2-tutor.v1',
          action: 'go_deeper',
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          awardsMastery: false,
          turn: {
            turnId: `turn_${seq}`,
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: seq,
            action: 'go_deeper',
            hintTierDisclosed: null,
            hintTierCode: null,
            currentHintTierAfter: 0,
            assistedAttemptContaminated: false,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: null,
            tutorResponse: 'Expand the denominator with total probability: P(C|+) = 0.019 / 0.0778 [1].',
            mermaidSource: null,
            mermaidDescription: null,
            citedSourceSnapshotIds: ['snap_openstax_01'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
          state: {
            stepKey: 'primary',
            attemptCycle: 1,
            currentHintTier: 0,
            nextHintTier: 1,
            nextHintTierCode: 'H1_question',
            assistedAttemptContaminated: false,
            freshProblemEligible: false,
            sealedAssessmentLocked: false,
            lastTurnSequence: seq,
          },
        }
      }
      if (payload.action === 'show_diagram') {
        return {
          enabled: true,
          policyVersion: 'learn-v2.m2-tutor.v1',
          action: 'show_diagram',
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          awardsMastery: false,
          turn: {
            turnId: `turn_${seq}`,
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: seq,
            action: 'show_diagram',
            hintTierDisclosed: null,
            hintTierCode: null,
            currentHintTierAfter: 0,
            assistedAttemptContaminated: false,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: null,
            tutorResponse: 'Follow how 1,000 river samples split by base rate first [2].',
            mermaidSource: 'flowchart TD\nA[1000 samples] --> B[20 contaminated]\nA --> C[980 clean]',
            mermaidDescription: '1,000 samples split into 20 contaminated and 980 clean before applying test rates.',
            citedSourceSnapshotIds: ['snap_openstax_01', 'snap_mit_02'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
          state: {
            stepKey: 'primary',
            attemptCycle: 1,
            currentHintTier: 0,
            nextHintTier: 1,
            nextHintTierCode: 'H1_question',
            assistedAttemptContaminated: false,
            freshProblemEligible: false,
            sealedAssessmentLocked: false,
            lastTurnSequence: seq,
          },
        }
      }
      if (payload.action === 'progressive_hint') {
        const tier = Number(payload.requestedHintTier) as 1 | 2 | 3 | 4
        const codes = ['', 'H1_question', 'H2_strategy', 'H3_partial_example', 'H4_worked_solution'] as const
        const nextTier = tier < 4 ? (tier + 1) as 2 | 3 | 4 : null
        return {
          enabled: true,
          policyVersion: 'learn-v2.m2-tutor.v1',
          action: 'progressive_hint',
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          awardsMastery: false,
          turn: {
            turnId: `turn_${seq}`,
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: seq,
            action: 'progressive_hint',
            hintTierDisclosed: tier,
            hintTierCode: codes[tier],
            currentHintTierAfter: tier,
            assistedAttemptContaminated: true,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: null,
            tutorResponse: `Hint tier ${tier} grounded guidance [1].`,
            mermaidSource: null,
            mermaidDescription: null,
            citedSourceSnapshotIds: ['snap_openstax_01'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
          state: {
            stepKey: 'primary',
            attemptCycle: 1,
            currentHintTier: tier,
            nextHintTier: nextTier,
            nextHintTierCode: nextTier ? codes[nextTier] : null,
            assistedAttemptContaminated: true,
            freshProblemEligible: true,
            sealedAssessmentLocked: false,
            lastTurnSequence: seq,
          },
        }
      }
      if (payload.action === 'revise_before_answer') {
        return {
          enabled: true,
          policyVersion: 'learn-v2.m2-tutor.v1',
          action: 'revise_before_answer',
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          awardsMastery: false,
          revisionCheckpoints: [
            'Count false positives from the 980 clean samples separately.',
            'Compare 19 true positives against 59 false positives before taking the ratio.',
          ],
          turn: {
            turnId: `turn_${seq}`,
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: seq,
            action: 'revise_before_answer',
            hintTierDisclosed: null,
            hintTierCode: null,
            currentHintTierAfter: 4,
            assistedAttemptContaminated: true,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: payload.learnerDraft,
            tutorResponse: 'Check your false-positive count before finalizing [2].',
            mermaidSource: null,
            mermaidDescription: null,
            citedSourceSnapshotIds: ['snap_mit_02'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
          state: {
            stepKey: 'primary',
            attemptCycle: 1,
            currentHintTier: 4,
            nextHintTier: null,
            nextHintTierCode: null,
            assistedAttemptContaminated: true,
            freshProblemEligible: true,
            sealedAssessmentLocked: false,
            lastTurnSequence: seq,
          },
        }
      }
      throw new Error(`Unexpected action ${payload.action}`)
    })

    spies.requestFreshProblem.mockResolvedValue({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      handoffToken: 'srv_fresh_problem_token_1',
      previousAttemptCycle: 1,
      attemptCycle: 2,
      currentHintTier: 0,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      turn: {
        turnId: 'turn_fresh_1',
        studySessionId: SESSION_ID,
        learningVoidId: VOID_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
        attemptCycle: 2,
        turnSequence: 10,
        action: 'fresh_independent_problem',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        t2TeachingUse: null,
        awardsMastery: false,
        learnerPrompt: null,
        tutorResponse: 'Fresh independent problem cycle started.',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: [],
        freshProblemHandoffToken: 'srv_fresh_problem_token_1',
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
      state: {
        stepKey: 'primary',
        attemptCycle: 2,
        currentHintTier: 0,
        nextHintTier: 1,
        nextHintTierCode: 'H1_question',
        assistedAttemptContaminated: false,
        freshProblemEligible: false,
        sealedAssessmentLocked: false,
        lastTurnSequence: 10,
      },
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const wrapper = mount(InSessionTutorEntry, {
      attachTo: host,
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        client,
        renderMermaid: mockMermaidRenderer,
      },
    })
    await flushPromises()

    // Hydrated reload-safe draft & timer minutes
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Saved working draft from reload')
    expect(wrapper.get('[data-testid="mc-timer-label"]').text()).toBe('12 min active')
    // Starts in calm empty tutor state
    expect(wrapper.find('[data-testid="tutor-empty-note"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mc-had-help-pill"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="tutor-try-fresh-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    // 1. Explain simpler -> focus moves to response heading & citation chip opens Pinned T0 sources drawer
    await wrapper.get('[data-testid="tutor-mode-explain_simpler"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="tutor-mode-explain_simpler"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="tutor-response-body"]').text()).toContain('1,000 river samples')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="tutor-response-title"]').element)

    // Click inline [2] citation chip -> opens Pinned T0 sources drawer & highlights source 2
    await wrapper.get('[data-testid="tutor-response-cite-2"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="mc-sources-drawer"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-source-quote-2"]').attributes('data-highlighted')).toBe('true')
    expect(wrapper.get('[data-testid="mc-source-quote-2"]').text()).toContain('MIT OCW 18.05')

    // 2. Go deeper
    await wrapper.get('[data-testid="tutor-mode-go_deeper"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="tutor-mode-go_deeper"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="tutor-response-body"]').text()).toContain('0.019 / 0.0778')

    // 3. Show diagram -> renders safe SVG via DOMParser/importNode + accessible <details> summary
    await wrapper.get('[data-testid="tutor-mode-show_diagram"]').trigger('click')
    await flushPromises()
    expect(mockMermaidRenderer).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="tutor-diagram-figure"]').attributes('data-diagram-status')).toBe('rendered')
    expect(wrapper.find('[data-testid="tutor-diagram-svg-host"] svg').exists()).toBe(true)
    expect(wrapper.get('[data-testid="tutor-diagram-details"] summary').text()).toContain('Text summary of diagram')
    expect(wrapper.get('[data-testid="tutor-diagram-summary-text"]').text()).toContain('20 contaminated and 980 clean')

    // 4. 4-Tier Progressive Hint Ladder unlocks strictly H1 -> H2 -> H3 -> H4 + neutral Assisted pill
    const expectedTierLabels: Record<1 | 2 | 3 | 4, string> = {
      1: 'H1 · Question',
      2: 'H2 · Strategy',
      3: 'H3 · Partial Example',
      4: 'H4 · Worked Solution',
    }
    for (const tier of [1, 2, 3, 4] as const) {
      await wrapper.get('[data-testid="tutor-next-hint-btn"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="tutor-hint-tier-count"]').text()).toBe(`${tier} of 4 revealed`)
      expect(wrapper.find(`[data-testid="tutor-hint-rung-${tier}"]`).exists()).toBe(true)
      expect(document.activeElement).toBe(wrapper.get(`[data-testid="tutor-hint-heading-${tier}"]`).element)
      const assistedPill = wrapper.get('[data-testid="mc-had-help-pill"]')
      expect(assistedPill.attributes('data-tone')).toBe('neutral')
      expect(assistedPill.text()).toContain(`Assisted · ${expectedTierLabels[tier]} used`)
    }
    expect(wrapper.find('[data-testid="tutor-next-hint-btn"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="tutor-try-fresh-btn"]').element as HTMLButtonElement).disabled).toBe(false)

    // 5. Revise before answer -> sends learnerDraft & renders revision checkpoints
    await wrapper.get('[data-testid="tutor-revise-draft-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="tutor-revision-checkpoints"]').text()).toContain('Count false positives')
    expect(wrapper.get('[data-testid="mc-revision-note"]').text()).toContain('Revising your draft')

    // 6. Fresh independent problem -> resets hints to 0, clears Assisted pill, focuses banner, preserves high-water save
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(spies.requestFreshProblem).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-fresh-heading"]').text()).toBe('Fresh independent problem active')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="mc-fresh-heading"]').element)
    expect(wrapper.get('[data-testid="tutor-hint-tier-count"]').text()).toBe('0 of 4 revealed')
    expect(wrapper.find('[data-testid="mc-had-help-pill"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper.get('[data-testid="mc-phase-independent_check"]').attributes('aria-current')).toBe('step')

    // Subsequent draft edit in fresh cycle STILL sends monotonic high-water hintTierUsed=4 & assistedHelpUsed=true
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue('My fresh unassisted reasoning')
    await wrapper.get('[data-testid="mc-learner-draft"]').trigger('blur')
    await flushPromises()
    const lastSaveCall = spies.saveWorkingState.mock.calls.at(-1)?.[0]
    expect(lastSaveCall).toMatchObject({
      studySessionId: SESSION_ID,
      phase: 'independent_check',
      draftText: 'My fresh unassisted reasoning',
      hintTierUsed: 4,
      assistedHelpUsed: true,
    })

    // Return to guided case restores preserved guided draft
    await wrapper.get('[data-testid="mc-return-guided-btn"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Saved working draft from reload')

    wrapper.unmount()
    host.remove()
  })

  it('rejects empty draft pre-network on Revise before answer without calling /api/learn/tutor', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState({ draftText: '   ' }) },
    })
    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-revise-draft-btn"]').trigger('click')
    await flushPromises()
    expect(spies.fetchTutor).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="tutor-error-banner"]').text()).toContain('Write a quick working draft')
    wrapper.unmount()
  })

  it('fails closed to accessible text fallback if diagram source contains hostile HTML/script/event handlers', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })
    const mockMermaidRenderer = vi.fn()
    spies.fetchTutor.mockResolvedValue({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      action: 'show_diagram',
      provenanceTier: 'T2',
      provenanceLabel: T2_REQUIRED_LABEL,
      awardsMastery: false,
      turn: {
        turnId: 'turn_bad_diag',
        studySessionId: SESSION_ID,
        learningVoidId: VOID_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
        attemptCycle: 1,
        turnSequence: 1,
        action: 'show_diagram',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T2',
        provenanceLabel: T2_REQUIRED_LABEL,
        t2TeachingUse: 'analogy',
        awardsMastery: false,
        learnerPrompt: null,
        tutorResponse: 'Illustrative mental model.',
        mermaidSource: 'flowchart TD\nA[<script>alert(1)</script>] --> B[Done]',
        mermaidDescription: 'Two-step overview comparing prior and posterior odds.',
        citedSourceSnapshotIds: [],
        freshProblemHandoffToken: null,
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
      state: makeBaseContext().state,
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        client,
        renderMermaid: mockMermaidRenderer,
      },
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-mode-show_diagram"]').trigger('click')
    await flushPromises()

    // Explicit ADR-0009 T2 label rendered
    expect(wrapper.get('[data-testid="tutor-t2-provenance-banner"]').text()).toContain(`Provenance: T2 — ${T2_REQUIRED_LABEL}`)
    // Hostile Mermaid source rejected BEFORE renderer is ever called; zero <script> in DOM
    expect(mockMermaidRenderer).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="tutor-diagram-figure"]').attributes('data-diagram-status')).toBe('fallback')
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.get('[data-testid="tutor-diagram-fallback"]').text()).toContain('Two-step overview')
    wrapper.unmount()
  })

  it('prevents duplicate rapid clicks while in-flight, preserves deterministic Idempotency-Key on retry, and keeps draft/sources offline', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    let resolveFirst!: (val: unknown) => void
    let rejectFirst!: (err: unknown) => void
    spies.fetchTutor
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        resolveFirst = resolve
        rejectFirst = reject
      }))
      .mockResolvedValueOnce({
        enabled: true,
        policyVersion: 'learn-v2.m2-tutor.v1',
        action: 'explain_simpler',
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        awardsMastery: false,
        turn: {
          turnId: 'turn_recovered',
          studySessionId: SESSION_ID,
          learningVoidId: VOID_ID,
          objectiveId: OBJECTIVE_ID,
          stepKey: 'primary',
          attemptCycle: 1,
          turnSequence: 1,
          action: 'explain_simpler',
          hintTierDisclosed: null,
          hintTierCode: null,
          currentHintTierAfter: 0,
          assistedAttemptContaminated: false,
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          t2TeachingUse: null,
          awardsMastery: false,
          learnerPrompt: null,
          tutorResponse: 'Recovered explanation [1].',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: null,
          sourceWithdrawnRedacted: false,
          createdAt: Date.now(),
        },
        state: makeBaseContext().state,
      })

    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    const simplerBtn = wrapper.get('[data-testid="tutor-mode-explain_simpler"]')
    await simplerBtn.trigger('click')
    await nextTick()
    expect((simplerBtn.element as HTMLButtonElement).disabled).toBe(true)
    await simplerBtn.trigger('click')
    expect(spies.fetchTutor).toHaveBeenCalledTimes(1)

    const firstKey = spies.fetchTutor.mock.calls[0]![1].idempotencyKey
    expect(typeof firstKey).toBe('string')
    expect(firstKey.length).toBeGreaterThan(8)
    void resolveFirst

    // Fail with transient 503 -> calm offline/retry banner preserves draft & pinned sources
    rejectFirst({ statusCode: 503, message: 'Tutor model service unavailable' })
    await flushPromises()

    expect(wrapper.get('[data-testid="tutor-error-banner"]').text()).toContain('Tutor connection interrupted · Retrying')
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Saved working draft from reload')
    await wrapper.get('[data-testid="mc-inspect-sources-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="mc-sources-drawer"]').exists()).toBe(true)

    // Retry tutor now -> reuses EXACT SAME deterministic Idempotency-Key
    await wrapper.get('[data-testid="tutor-retry-btn"]').trigger('click')
    await flushPromises()
    expect(spies.fetchTutor).toHaveBeenCalledTimes(2)
    expect(spies.fetchTutor.mock.calls[1]![1].idempotencyKey).toBe(firstKey)
    expect(wrapper.find('[data-testid="tutor-error-banner"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="tutor-response-body"]').text()).toContain('Recovered explanation')
    wrapper.unmount()
  })

  it('aborts in-flight fetch with DOMException("Aborted", "AbortError") and drops stale completions on session change (G-08)', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    let capturedSignal!: AbortSignal
    let resolveStale!: (val: unknown) => void
    spies.fetchTutor.mockImplementationOnce((_payload, opts) => {
      capturedSignal = opts.signal
      return new Promise((resolve) => {
        resolveStale = resolve
      })
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-mode-explain_simpler"]').trigger('click')
    await nextTick()
    expect(capturedSignal.aborted).toBe(false)

    // Switch session while request is in-flight
    await wrapper.setProps({ studySessionId: 'study_session_999456' })
    await nextTick()
    expect(capturedSignal.aborted).toBe(true)
    expect(capturedSignal.reason).toBeInstanceOf(DOMException)
    expect((capturedSignal.reason as DOMException).name).toBe('AbortError')

    // Late resolution from previous session must be discarded
    resolveStale({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      action: 'explain_simpler',
      provenanceTier: 'T0',
      provenanceLabel: 'T0',
      awardsMastery: false,
      turn: {
        turnId: 'stale_turn',
        studySessionId: SESSION_ID,
        learningVoidId: VOID_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
        attemptCycle: 1,
        turnSequence: 1,
        action: 'explain_simpler',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        t2TeachingUse: null,
        awardsMastery: false,
        learnerPrompt: null,
        tutorResponse: 'STALE_CROSS_SESSION_LEAK',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: [],
        freshProblemHandoffToken: null,
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
      state: makeBaseContext().state,
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('STALE_CROSS_SESSION_LEAK')
    wrapper.unmount()
  })

  it('replaces right margin rail calmly on End session, maintains single primary CTA, pauses timer, and saves partial receipt', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const wrapper = mount(InSessionTutorEntry, {
      attachTo: host,
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    // Pause study timer
    await wrapper.get('[data-testid="mc-timer-toggle"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="mc-timer-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-testid="mc-timer-label"]').text()).toBe('Paused · 12 min saved')
    expect(spies.saveWorkingState).toHaveBeenCalledWith(expect.objectContaining({ timerState: 'paused' }))

    // Open Safe Partial End Session panel
    await wrapper.get('[data-testid="mc-end-session-btn"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="tutor-exit-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="mc-draft-area"]').exists()).toBe(true)
    // Check my reasoning downgrades to outline (bg-transparent) while Save and exit owns bg-primary
    expect(wrapper.get('[data-testid="mc-submit-draft-btn"]').classes()).toContain('bg-transparent')
    expect(wrapper.get('[data-testid="tutor-confirm-exit-btn"]').classes()).toContain('bg-primary')

    // Keep studying closes exit panel and returns focus to End session button
    await wrapper.get('[data-testid="tutor-cancel-exit-btn"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="tutor-exit-panel"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="mc-end-session-btn"]').element)

    // Reopen and confirm partial exit
    await wrapper.get('[data-testid="mc-end-session-btn"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="tutor-confirm-exit-btn"]').trigger('click')
    await flushPromises()

    expect(spies.endSessionPartially).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      resumePhase: 'guided_practice',
      draftText: 'Saved working draft from reload',
    }))
    expect(wrapper.get('[data-testid="tutor-exit-done-notice"]').text()).toContain('Session paused and saved')
    expect(wrapper.emitted('paused-partial')).toHaveLength(1)

    await wrapper.get('[data-testid="tutor-leave-today-btn"]').trigger('click')
    expect(wrapper.emitted('leave')).toHaveLength(1)

    wrapper.unmount()
    host.remove()
  })

  it('wipes all hydrated client state immediately on { enabled: false } or 403 refusal and locks on sealed assessment (G-01 / #20)', async () => {
    const { client, emitContext, spies } = createMockClient({
      initialContext: makeBaseContext({
        recentTurns: [
          {
            turnId: 'turn_hydrated_1',
            studySessionId: SESSION_ID,
            learningVoidId: VOID_ID,
            objectiveId: OBJECTIVE_ID,
            stepKey: 'primary',
            attemptCycle: 1,
            turnSequence: 1,
            action: 'explain_simpler',
            hintTierDisclosed: null,
            hintTierCode: null,
            currentHintTierAfter: 0,
            assistedAttemptContaminated: false,
            provenanceTier: 'T0',
            provenanceLabel: 'T0',
            t2TeachingUse: null,
            awardsMastery: false,
            learnerPrompt: null,
            tutorResponse: 'Hydrated sensitive tutor prose',
            mermaidSource: null,
            mermaidDescription: null,
            citedSourceSnapshotIds: ['snap_openstax_01'],
            freshProblemHandoffToken: null,
            sourceWithdrawnRedacted: false,
            createdAt: Date.now(),
          },
        ],
      }),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()
    expect(wrapper.text()).toContain('Hydrated sensitive tutor prose')

    // Write local backup then trigger server { enabled: false } rollback -> immediate total wipe
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue('Local cached draft')
    expect(window.sessionStorage.getItem(`budds:m2-tutor-draft:${SESSION_ID}`)).not.toBeNull()

    emitContext({ enabled: false, reason: 'm2_in_session_tutor_disabled' })
    await nextTick()
    expect(wrapper.find('[data-testid="mc-access-withdrawn"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Hydrated sensitive tutor prose')
    expect(wrapper.text()).not.toContain('OpenStax')
    expect(window.sessionStorage.getItem(`budds:m2-tutor-draft:${SESSION_ID}`)).toBeNull()
    wrapper.unmount()

    // Separate mount: 403 sealed assessment locks tutor cleanly and wipes revealed turns
    const sealed = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })
    sealed.spies.fetchTutor.mockRejectedValueOnce({
      statusCode: 403,
      message: 'Tutor assistance is unavailable during a locked or held-out assessment',
    })
    const sealedWrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client: sealed.client },
    })
    await flushPromises()
    await sealedWrapper.get('[data-testid="tutor-mode-explain_simpler"]').trigger('click')
    await flushPromises()
    expect(sealedWrapper.find('[data-testid="tutor-sealed-lock-banner"]').exists()).toBe(true)
    expect((sealedWrapper.get('[data-testid="tutor-mode-explain_simpler"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(spies.fetchTutor).not.toHaveBeenCalled()
    sealedWrapper.unmount()
  })

  it('handles withdrawn source evidence fail-closed and preserves Vue optional boolean prop defaults (G-08)', async () => {
    const wrapper = mount(MarginCompanionWorkspace, {
      props: {
        subjectTitle: 'Probability',
        objectiveTitle: 'Bayes updating',
        promptText: 'Test prompt',
        phase: 'guided_practice',
        resumePhase: 'guided_practice',
        activeMinutes: 8,
        draftText: 'Working draft',
        pinnedSources: [],
        submissionEvidenceWithdrawn: true,
        omittedWithdrawnSourceCount: 2,
        stepState: makeBaseContext().state,
        revealedHints: [],
        nextHintTier: 1,
        controlsDisabled: true,
        // Intentionally omit optional boolean props (isTimerPaused, freshModeActive, exitPanelOpen, checkingAccess, accessWithdrawn)
      },
    })
    expect(wrapper.find('[data-testid="mc-withdrawn-sources-notice"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-timer-toggle"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tutor-exit-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-access-withdrawn"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('wires default production transport (no injected client) to registered Convex entrypoints and POST /api/learn/tutor (G-02)', async () => {
    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState() })
    const queryNames: string[] = []
    const freshMutate = vi.fn(async () => ({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      handoffToken: 'srv_fresh_problem_real_1',
      previousAttemptCycle: 1,
      attemptCycle: 2,
      currentHintTier: 0,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      turn: {
        turnId: 'turn_real_fresh',
        studySessionId: SESSION_ID,
        learningVoidId: VOID_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
        attemptCycle: 2,
        turnSequence: 2,
        action: 'fresh_independent_problem',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        t2TeachingUse: null,
        awardsMastery: false,
        learnerPrompt: null,
        tutorResponse: 'Fresh cycle started.',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: [],
        freshProblemHandoffToken: 'srv_fresh_problem_real_1',
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
      state: {
        stepKey: 'primary',
        attemptCycle: 2,
        currentHintTier: 0,
        nextHintTier: 1,
        nextHintTierCode: 'H1_question',
        assistedAttemptContaminated: false,
        freshProblemEligible: false,
        sealedAssessmentLocked: false,
        lastTurnSequence: 2,
      },
    }))
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))
    const endMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      resumable: true,
      workingState: { ...makeWorkingState(), ...args, phase: 'paused_partial', timerState: 'paused', activeStudyMinutes: 12 },
    }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      queryNames.push(name)
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('requestFreshIndependentProblem')) return { mutate: freshMutate }
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      if (name.includes('endSessionPartially')) return { mutate: endMutate }
      return { mutate: vi.fn() }
    })

    tutorFetchSpy.mockImplementation(async (_url: string, opts: { body: unknown, headers: Record<string, string> }) => {
      expect(m2TutorApiRequestSchema.safeParse(opts.body).success).toBe(true)
      expect(opts.headers['Idempotency-Key']).toMatch(/^tutor-hint-1:/)
      return {
        enabled: true,
        policyVersion: 'learn-v2.m2-tutor.v1',
        action: 'progressive_hint',
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        awardsMastery: false,
        turn: {
          turnId: 'turn_real_h1',
          studySessionId: SESSION_ID,
          learningVoidId: VOID_ID,
          objectiveId: OBJECTIVE_ID,
          stepKey: 'primary',
          attemptCycle: 1,
          turnSequence: 1,
          action: 'progressive_hint',
          hintTierDisclosed: 1,
          hintTierCode: 'H1_question',
          currentHintTierAfter: 1,
          assistedAttemptContaminated: true,
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          t2TeachingUse: null,
          awardsMastery: false,
          learnerPrompt: null,
          tutorResponse: 'Start from 1,000 samples [1].',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: null,
          sourceWithdrawnRedacted: false,
          createdAt: Date.now(),
        },
        state: {
          stepKey: 'primary',
          attemptCycle: 1,
          currentHintTier: 1,
          nextHintTier: 2,
          nextHintTierCode: 'H2_strategy',
          assistedAttemptContaminated: true,
          freshProblemEligible: true,
          sealedAssessmentLocked: false,
          lastTurnSequence: 1,
        },
      }
    })

    try {
      const wrapper = mount(InSessionTutorEntry, {
        props: {
          studySessionId: SESSION_ID,
          enabled: true,
          // Intentionally omit `client` to exercise real production Convex + $fetch transport
        },
      })
      await flushPromises()

      expect(queryNames).toContain('learnM2Tutor:getSessionTutorContext')
      expect(queryNames).toContain('learnM2DailyLoop:getSessionWorkingState')

      // Unlock H1 via POST /api/learn/tutor -> also persists high-water working state
      await wrapper.get('[data-testid="tutor-next-hint-btn"]').trigger('click')
      await flushPromises()
      expect(tutorFetchSpy).toHaveBeenCalledWith(
        '/api/learn/tutor',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            studySessionId: SESSION_ID,
            action: 'progressive_hint',
            requestedHintTier: 1,
          }),
        }),
      )
      expect(saveMutate).toHaveBeenCalledTimes(1)

      // Request fresh independent problem via api.learnM2Tutor.requestFreshIndependentProblem
      await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
      await flushPromises()
      expect(freshMutate).toHaveBeenCalledWith(expect.objectContaining({
        studySessionId: SESSION_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
      }))

      // End session partially via api.learnM2DailyLoop.endSessionPartially
      await wrapper.get('[data-testid="mc-end-session-btn"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="tutor-confirm-exit-btn"]').trigger('click')
      await flushPromises()
      expect(endMutate).toHaveBeenCalledTimes(1)

      wrapper.unmount()
    }
    finally {
      convexQuerySpy.mockReset().mockImplementation(() => ({ data: ref(null), error: ref(null) }))
      convexMutationSpy.mockReset().mockImplementation(() => ({ mutate: vi.fn() }))
    }
  })

  it('mounts cleanly through TodaySession when enabled via seam prop and stays completely absent in default off-mode', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const candidate = {
      studySessionId: SESSION_ID,
      sessionRevision: 1,
      contentRevision: 2,
      planRecordRevision: 3,
      blueprintRecordRevision: 4,
      objectiveTitle: 'Bayes’ Theorem',
      capability: 'Conditional updating',
      estimatedMinutes: 15,
      scheduledStartAt: 0,
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 0, independent: 0, total: 1 },
    }

    // Default off-mode: zero Margin Companion rendered
    const offWrapper = await mountSuspended(TodaySession, {
      props: { candidate },
      route: '/login',
    })
    expect(offWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(offWrapper.find('[data-testid="learn-v2-start"]').exists()).toBe(true)
    offWrapper.unmount()

    // Enabled seam with injected tutor entry component (never during locked assessment purposes!)
    const enabledWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    expect(enabledWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(true)
    enabledWrapper.unmount()

    // Locked assessment purpose blocks Margin Companion even if flag is enabled
    const lockedWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, assessmentPurpose: 'retained_transfer' },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    expect(lockedWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    lockedWrapper.unmount()
  })

  it('clamps >160-character objective captions before invoking renderLearnMermaid so worst-case titles still render SVG diagrams', async () => {
    const longTitle = 'Bayes’ Theorem, Sequential Conditional Updating & Base-Rate Calibration Across Multi-Stage Environmental Diagnostic Assays With Extended Laboratory Replication Protocol (Module 4 · Section 3.3b)'
    expect(longTitle.length).toBeGreaterThan(160)

    const { client, spies } = createMockClient({
      initialContext: makeBaseContext({
        objective: {
          objectiveId: OBJECTIVE_ID,
          title: longTitle,
          capability: 'Compute posterior probabilities',
          depth: 'working',
        },
      }),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    const observedTitles: string[] = []
    const mockMermaidRenderer = vi.fn(async (input: { title?: string }) => {
      observedTitles.push(input.title ?? '')
      return {
        ok: true as const,
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><rect width="240" height="120" /></svg>',
        titleId: 't-long',
        descId: 'd-long',
        diagramType: 'flowchart' as const,
        entityCount: 2,
        edgeCount: 1,
      }
    })

    spies.fetchTutor.mockResolvedValue({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      action: 'show_diagram',
      provenanceTier: 'T0',
      provenanceLabel: 'T0',
      awardsMastery: false,
      turn: {
        turnId: 'turn_long_diag',
        studySessionId: SESSION_ID,
        learningVoidId: VOID_ID,
        objectiveId: OBJECTIVE_ID,
        stepKey: 'primary',
        attemptCycle: 1,
        turnSequence: 1,
        action: 'show_diagram',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T0',
        provenanceLabel: 'T0',
        t2TeachingUse: null,
        awardsMastery: false,
        learnerPrompt: null,
        tutorResponse: 'Follow the natural frequency split [2].',
        mermaidSource: 'flowchart TD\nA[1000 samples] --> B[20 contaminated]\nA --> C[980 clean]',
        mermaidDescription: 'Natural frequency split of 1,000 samples into 20 contaminated and 980 clean.',
        citedSourceSnapshotIds: ['snap_openstax_01', 'snap_mit_02'],
        freshProblemHandoffToken: null,
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
      state: makeBaseContext().state,
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        client,
        renderMermaid: mockMermaidRenderer,
      },
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-mode-show_diagram"]').trigger('click')
    await flushPromises()

    expect(mockMermaidRenderer).toHaveBeenCalledTimes(1)
    expect(observedTitles[0]!.length).toBeLessThanOrEqual(120)
    expect(wrapper.get('[data-testid="tutor-diagram-figure"]').attributes('data-diagram-status')).toBe('rendered')
    expect(wrapper.find('[data-testid="tutor-diagram-svg-host"] svg').exists()).toBe(true)
    wrapper.unmount()
  })

  it('restores active phase, running timer, and re-exit flow when clicking Keep studying after confirming Safe Partial Exit', async () => {
    vi.useFakeTimers()
    try {
      const { client, spies } = createMockClient({
        initialContext: makeBaseContext(),
        initialWorkingState: { enabled: true, workingState: makeWorkingState({ activeStudySeconds: 720 }) },
      })

      const wrapper = mount(InSessionTutorEntry, {
        props: { studySessionId: SESSION_ID, enabled: true, client },
      })
      await flushPromises()

      // Confirm Safe Partial Exit -> paused_partial, exitConfirmed = true
      await wrapper.get('[data-testid="mc-end-session-btn"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="tutor-confirm-exit-btn"]').trigger('click')
      await flushPromises()
      expect(spies.endSessionPartially).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="tutor-leave-today-btn"]').exists()).toBe(true)

      // Click Keep studying -> restores active studying, un-wedges timer and future exits
      await wrapper.get('[data-testid="tutor-cancel-exit-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="tutor-exit-panel"]').exists()).toBe(false)

      // Timer ticks forward again while studying
      vi.advanceTimersByTime(60_000)
      await nextTick()
      expect(wrapper.get('[data-testid="mc-timer-toggle"]').text()).toContain('13 min')

      // Typing & triggering autosave saves active guided_practice phase (NOT paused_partial)
      await wrapper.get('[data-testid="mc-learner-draft"]').setValue('Continuing my Bayesian derivation after resuming')
      vi.advanceTimersByTime(2_000)
      await flushPromises()
      expect(spies.saveWorkingState).toHaveBeenCalledWith(expect.objectContaining({
        studySessionId: SESSION_ID,
        phase: 'guided_practice',
      }))

      // Reopening End session shows fresh Save and exit CTA (NOT stuck on Return to Today)
      await wrapper.get('[data-testid="mc-end-session-btn"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="tutor-confirm-exit-btn"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="tutor-leave-today-btn"]').exists()).toBe(false)

      await wrapper.get('[data-testid="tutor-confirm-exit-btn"]').trigger('click')
      await flushPromises()
      expect(spies.endSessionPartially).toHaveBeenCalledTimes(2)
      wrapper.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('clears stale hydrated tutor prose, locks controls, and refreshes context fail-closed on source_withdrawn (Invariant 2)', async () => {
    const { client, spies } = createMockClient({
      initialContext: makeBaseContext({
        recentTurns: [{
          turnId: 'turn_prior_hydrated',
          studySessionId: SESSION_ID,
          learningVoidId: VOID_ID,
          objectiveId: OBJECTIVE_ID,
          stepKey: 'primary',
          attemptCycle: 1,
          turnSequence: 1,
          action: 'explain_simpler',
          hintTierDisclosed: null,
          hintTierCode: null,
          currentHintTierAfter: 0,
          assistedAttemptContaminated: false,
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          t2TeachingUse: null,
          awardsMastery: false,
          learnerPrompt: null,
          tutorResponse: 'Previously hydrated grounded prose [1].',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: null,
          sourceWithdrawnRedacted: false,
          createdAt: Date.now() - 10_000,
        }],
      }),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    spies.fetchTutor.mockRejectedValueOnce({
      statusCode: 409,
      message: 'Pinned T0 source was withdrawn due to canonical rights update.',
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="tutor-response-body"]').text()).toContain('Previously hydrated grounded prose')
    expect(spies.subscribeTutorContext).toHaveBeenCalledTimes(1)

    // Keep the re-subscription pending (no push yet) to prove stale prose clears & controls lock BEFORE server push arrives
    spies.subscribeTutorContext.mockImplementationOnce(() => () => {})

    await wrapper.get('[data-testid="tutor-mode-go_deeper"]').trigger('click')
    await flushPromises()

    // Previously hydrated prose is wiped immediately, controls lock, and authoritative context re-fetches
    expect(wrapper.find('[data-testid="tutor-response-body"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Previously hydrated grounded prose')
    expect((wrapper.get('[data-testid="tutor-mode-explain_simpler"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="tutor-mode-go_deeper"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(spies.subscribeTutorContext).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
