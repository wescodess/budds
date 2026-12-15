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
const treatmentContractRef = ref<string | null>(null)
const convexQuerySpy = vi.fn(() => ({ data: ref(null), error: ref(null) }))
const convexMutationSpy = vi.fn(() => ({ mutate: vi.fn() }))
const convexActionSpy = vi.fn(() => ({ mutate: vi.fn() }))
const tutorFetchSpy = vi.fn()

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline: isOnlineRef }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: treatmentContractRef }))
mockNuxtImport('useConvexQuery', () => (refFn: unknown, args: unknown, opts: unknown) => convexQuerySpy(refFn, args, opts))
mockNuxtImport('useConvexMutation', () => (refFn: unknown) => convexMutationSpy(refFn))
mockNuxtImport('useConvexAction', () => (refFn: unknown) => convexActionSpy(refFn))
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
    convexQuerySpy.mockReset().mockImplementation(() => ({ data: ref(null), error: ref(null) }))
    convexMutationSpy.mockReset().mockImplementation(() => ({ mutate: vi.fn() }))
    convexActionSpy.mockReset().mockImplementation(() => ({ mutate: vi.fn() }))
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
    const serverFreshUnseenPrompt = 'An email filter catches 92% of phishing messages and mistakenly flags 4% of legitimate emails. With 3% phishing prevalence, is a flagged message more likely phishing or legitimate?'
    const wrapper = mount(InSessionTutorEntry, {
      attachTo: host,
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        freshPromptText: serverFreshUnseenPrompt,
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

    // 6. Fresh independent problem -> resets hints to 0, clears Assisted pill, focuses banner, renders real server prompt, preserves high-water save
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(spies.requestFreshProblem).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-fresh-heading"]').text()).toBe('Fresh independent problem active')
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain('An email filter catches 92% of phishing messages')
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain('Unseen check: Apply')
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

  it('Blocker 1: ignores delayed HTTP tutor responses after authoritative redaction/withdrawal and clears cached pinnedSources/highlights immediately on source_withdrawn', async () => {
    // Part A: Delayed HTTP response resolving AFTER authoritative context redacts that turn NEVER restores unredacted prose.
    const { client, spies, emitContext } = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })

    let resolveDelayedHttp!: (val: unknown) => void
    spies.fetchTutor.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDelayedHttp = resolve
    }))

    const wrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client },
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-mode-explain_simpler"]').trigger('click')
    await nextTick()
    expect(spies.fetchTutor).toHaveBeenCalledTimes(1)

    // Authoritative Convex context arrives FIRST with turn_delayed_1 already redacted due to canonical withdrawal.
    const redactedTurn = {
      turnId: 'turn_delayed_1',
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      objectiveId: OBJECTIVE_ID,
      stepKey: 'primary',
      attemptCycle: 1,
      turnSequence: 1,
      action: 'explain_simpler' as const,
      hintTierDisclosed: null,
      hintTierCode: null,
      currentHintTierAfter: 0 as const,
      assistedAttemptContaminated: false,
      provenanceTier: 'T0' as const,
      provenanceLabel: 'T0',
      t2TeachingUse: null,
      awardsMastery: false as const,
      learnerPrompt: null,
      tutorResponse: '[Redacted: source withdrawn]',
      mermaidSource: null,
      mermaidDescription: null,
      citedSourceSnapshotIds: [],
      freshProblemHandoffToken: null,
      sourceWithdrawnRedacted: true,
      createdAt: Date.now(),
    }
    emitContext(makeBaseContext({
      pinnedSources: [makeBaseContext().pinnedSources[1]!],
      pinnedSourceSnapshotIds: ['snap_mit_02'],
      omittedWithdrawnSourceCount: 1,
      recentTurns: [redactedTurn],
    }))
    await flushPromises()
    expect(wrapper.find('[data-testid="tutor-turn-redacted"]').exists()).toBe(true)

    // Delayed HTTP response resolves with UNREDACTED prose for the SAME turn -> MUST be discarded!
    resolveDelayedHttp({
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      action: 'explain_simpler',
      provenanceTier: 'T0',
      provenanceLabel: 'T0',
      awardsMastery: false,
      turn: {
        ...redactedTurn,
        tutorResponse: 'STALE_UNREDACTED_WITHDRAWN_PROSE_MUST_NOT_APPEAR [1].',
        citedSourceSnapshotIds: ['snap_openstax_01'],
        sourceWithdrawnRedacted: false,
      },
      state: makeBaseContext().state,
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('STALE_UNREDACTED_WITHDRAWN_PROSE_MUST_NOT_APPEAR')
    expect(wrapper.find('[data-testid="tutor-turn-redacted"]').exists()).toBe(true)
    wrapper.unmount()

    // Part B: applySourceWithdrawnLock immediately clears cached pinnedSources and safeLessonHighlights BEFORE refreshContext settles.
    const withdrawnCase = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: makeWorkingState() },
    })
    withdrawnCase.spies.fetchTutor.mockRejectedValueOnce({
      statusCode: 409,
      message: 'Pinned T0 source was withdrawn due to canonical rights update.',
    })

    const lockedWrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client: withdrawnCase.client },
    })
    await flushPromises()

    // Open sources drawer and confirm cached excerpts + safeLessonHighlights are initially present.
    await lockedWrapper.get('[data-testid="mc-inspect-sources-btn"]').trigger('click')
    await nextTick()
    expect(lockedWrapper.get('[data-testid="mc-prompt-text"]').text()).toContain('rare river contaminant')
    expect(lockedWrapper.get('[data-testid="mc-sources-drawer"]').text()).toContain('OpenStax Introductory Statistics')
    expect(lockedWrapper.get('[data-testid="mc-sources-drawer"]').text()).toContain('MIT OCW 18.05')

    // Keep refreshContext subscription pending so we assert immediate zeroing BEFORE server push arrives.
    withdrawnCase.spies.subscribeTutorContext.mockImplementationOnce(() => () => {})

    await lockedWrapper.get('[data-testid="tutor-mode-go_deeper"]').trigger('click')
    await flushPromises()

    expect(lockedWrapper.text()).not.toContain('rare river contaminant')
    expect(lockedWrapper.text()).not.toContain('OpenStax Introductory Statistics')
    expect(lockedWrapper.text()).not.toContain('MIT OCW 18.05')
    expect(lockedWrapper.text()).not.toContain('P(A|B) = [P(B|A)')
    expect(lockedWrapper.get('[data-testid="mc-inspect-sources-btn"]').text()).toContain('Pinned T0 sources (0)')
    expect(lockedWrapper.find('[data-testid="mc-sources-empty"]').exists()).toBe(true)
    expect(lockedWrapper.find('[data-testid="mc-withdrawn-sources-notice"]').exists()).toBe(true)
    lockedWrapper.unmount()
  })

  it('Blocker 2: wires Check my reasoning through TodaySession to submitMasteryAttempt with zero optimistic success, truthful errors/offline handling, and #20 isolation', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState({ draftText: '19 true positives vs 59 false positives -> 19/78 = 24.4%.' }) })
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))
    let resolveSubmit!: (val: unknown) => void
    const submitAction = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveSubmit = resolve
      }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('submitMasteryAttempt')) return { mutate: submitAction }
      return { mutate: vi.fn() }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 3,
      contentRevision: 2,
      planRecordRevision: 4,
      blueprintRecordRevision: 5,
      objectiveTitle: 'Bayes’ Theorem',
      capability: 'Conditional updating',
      estimatedMinutes: 15,
      scheduledStartAt: 0,
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 0, independent: 0, total: 1 },
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const wrapper = await mountSuspended(TodaySession, {
      attachTo: host,
      props: {
        candidate,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Click Check my reasoning -> NO optimistic local success while submitMasteryAttempt is pending!
    const checkBtn = wrapper.get('[data-testid="mc-submit-draft-btn"]')
    await checkBtn.trigger('click')
    await flushPromises()

    expect(submitAction).toHaveBeenCalledTimes(1)
    expect(submitAction).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      expectedSessionRevision: 3,
      expectedContentRevision: 2,
      expectedPlanRecordRevision: 4,
      expectedBlueprintRecordRevision: 5,
      response: '19 true positives vs 59 false positives -> 19/78 = 24.4%.',
      confidence: 3,
      idempotencyKey: expect.stringMatching(/^learn-v2-attempt/),
    }))
    expect(wrapper.find('[data-testid="mc-check-feedback"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-check-pending"]').exists()).toBe(true)
    expect((checkBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.emitted('completed')).toBeUndefined()

    // Duplicate click while in-flight must NOT fire a second submission.
    await checkBtn.trigger('click')
    expect(submitAction).toHaveBeenCalledTimes(1)

    // Server confirms completion (including Learn #20 forbidden criterionResults which must NEVER render).
    resolveSubmit({
      status: 'completed',
      scorePercent: 88,
      state: 'independent',
      nextReviewAt: Date.now() + 86_400_000,
      feedback: {
        criterionResults: [{ key: 'hidden_c1', label: 'SECRET_RUBRIC_LABEL', awarded: true, message: 'SECRET_CRITERION_TEXT' }],
        misconceptionFeedback: [{ tag: 'base_rate_neglect', message: 'State the clean-sample false positive count explicitly.' }],
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="mc-check-pending"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-check-feedback"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 88%')
    expect(wrapper.get('[data-testid="mc-check-feedback-state"]').text()).toContain('independent')
    expect(wrapper.get('[data-testid="mc-check-misconceptions"]').text()).toContain('State the clean-sample false positive count explicitly.')
    expect(wrapper.text()).not.toContain('SECRET_RUBRIC_LABEL')
    expect(wrapper.text()).not.toContain('SECRET_CRITERION_TEXT')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="mc-check-feedback-title"]').element)
    expect(wrapper.emitted('completed')).toHaveLength(1)

    // Offline rejection: shows truthful offline alert without calling submitMasteryAttempt or claiming success.
    isOnlineRef.value = false
    await nextTick()
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(submitAction).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-check-feedback"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mc-check-error"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="mc-check-error-title"]').text()).toBe('You are offline')

    // Reconnect: server returns `in_progress` then `completed` on retry -> reuses identical idempotencyKey.
    isOnlineRef.value = true
    await nextTick()
    submitAction
      .mockResolvedValueOnce({ status: 'in_progress' })
      .mockResolvedValueOnce({ status: 'completed', scorePercent: 94, state: 'independent' })

    await wrapper.get('[data-testid="mc-check-retry-btn"]').trigger('click')
    await flushPromises()
    expect(submitAction).toHaveBeenCalledTimes(2)
    const pendingKey = submitAction.mock.calls[1]![0].idempotencyKey
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Response saved · scoring still in progress')
    expect(wrapper.emitted('completed')).toHaveLength(1)

    await wrapper.get('[data-testid="mc-check-retry-btn"]').trigger('click')
    await flushPromises()
    expect(submitAction).toHaveBeenCalledTimes(3)
    expect(submitAction.mock.calls[2]![0].idempotencyKey).toBe(pendingKey)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 94%')
    expect(wrapper.emitted('completed')).toHaveLength(2)

    // Non-retryable server denial renders truthful error banner without claiming success.
    submitAction.mockResolvedValueOnce({ status: 'denied', code: 'adaptive_activity_authority_unavailable', retryable: false })
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="mc-check-feedback"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mc-check-error-title"]').text()).toBe('Check could not be accepted')
    expect(wrapper.find('[data-testid="mc-check-retry-btn"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="mc-check-error-title"]').element)

    wrapper.unmount()
    host.remove()
  })

  it('Blocker 3: completes server-issued unseen problem handoff without fabricating synthetic prose and preserves guided draft when unavailable', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const serverUnseenPrompt = 'Server-issued unseen case: A rare sensor fault affects 1% of units. The alarm triggers on 90% of faulty units and 5% of healthy units. Is an alarmed unit more likely faulty or healthy?'

    const assistedContext = makeBaseContext({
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
      assistedAttemptContaminated: true,
      freshProblemEligible: true,
    })

    const freshResponse = {
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      handoffToken: 'srv_fresh_problem_handoff_42',
      previousAttemptCycle: 1,
      attemptCycle: 2,
      currentHintTier: 0,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      turn: {
        turnId: 'turn_fresh_42',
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
        freshProblemHandoffToken: 'srv_fresh_problem_handoff_42',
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
    }

    const contextData = ref<unknown>(assistedContext)
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState({ draftText: 'My guided draft stays safe' }) })
    const sessionContentData = ref<unknown>(null)
    const freshMutate = vi.fn(async () => freshResponse)
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) return { data: sessionContentData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('requestFreshIndependentProblem')) return { mutate: freshMutate }
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      return { mutate: vi.fn() }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 2,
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

    // Part A: When NO server-issued unseen prompt is available yet -> guided draft preserved, zero fake prompt, truthful notice.
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()

    expect(freshMutate).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('My guided draft stays safe')
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain('Unseen check: Apply')
    expect(wrapper.get('[data-testid="margin-companion-live-region"]').text()).not.toContain('Fresh independent problem active')

    // Part B: Server provides real unseen prompt -> Retry unseen problem enters active mode with exact server prompt.
    sessionContentData.value = {
      revision: 2,
      blocks: [
        { kind: 'explanation', order: 0, content: 'Guided explanation content' },
        { kind: 'independent_application', order: 1, content: serverUnseenPrompt },
      ],
    }
    await nextTick()
    await wrapper.get('[data-testid="mc-retry-fresh-prompt-btn"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(serverUnseenPrompt)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain('Unseen check: Apply')
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('')

    // Returning to guided case restores the preserved guided draft cleanly.
    await wrapper.get('[data-testid="mc-return-guided-btn"]').trigger('click')
    await nextTick()
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('My guided draft stays safe')
    wrapper.unmount()

    // Part C: Direct async Phase D unseen prompt handoff via flowCommands.readIndependentApplicationPrompt.
    sessionContentData.value = null
    const readPromptSpy = vi.fn(async () => ({
      status: 'available' as const,
      studySessionId: SESSION_ID,
      assessmentOpportunityId: 'opp_fresh_1',
      deliveryGrantId: 'grant_fresh_1',
      policyVersion: 'learn-v2.open-independent-application.v1',
      phase: 'test_open',
      revision: 1,
      caseId: 'srv_case_unseen_9',
      prompt: 'Phase D server unseen case: Compare posterior odds when prior prevalence drops to 0.5%.',
      promptDigest: 'sha256:abc',
    }))
    const asyncWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        flowCommands: { readIndependentApplicationPrompt: readPromptSpy },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    // Before handoff, unseen case text is never rendered during guided practice (#20 isolation).
    expect(asyncWrapper.text()).not.toContain('Phase D server unseen case')

    await asyncWrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenCalledTimes(1)
    expect(asyncWrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(asyncWrapper.get('[data-testid="mc-prompt-text"]').text()).toContain('Phase D server unseen case: Compare posterior odds')
    expect(asyncWrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain('Unseen check: Apply')
    asyncWrapper.unmount()
  })

  it('Blocker 4: preserves newer unsynced offline draft in sessionStorage on reload even when server row exists and syncs on reconnect', async () => {
    const serverRowA = makeWorkingState({
      draftText: 'Draft A saved online',
      draftRevision: 1,
      activeStudySeconds: 720,
      lastSavedAt: Date.now() - 10_000,
    })

    // Step 1: Online session saves Draft A at draftRevision: 1.
    const firstSession = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: serverRowA },
    })
    firstSession.spies.saveWorkingState.mockResolvedValueOnce({
      enabled: true,
      status: 'saved',
      workingState: { ...serverRowA, draftRevision: 1, draftText: 'Draft A saved online' },
    })

    const firstWrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client: firstSession.client },
    })
    await flushPromises()
    expect((firstWrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Draft A saved online')

    // Step 2: Go offline and edit draft to Draft B -> written locally with dirty: true & baseDraftRevision: 1.
    isOnlineRef.value = false
    await nextTick()
    await firstWrapper.get('[data-testid="mc-learner-draft"]').setValue('Draft B edited offline after online save')
    await firstWrapper.get('[data-testid="mc-learner-draft"]').trigger('blur')
    await flushPromises()
    expect(firstSession.spies.saveWorkingState).not.toHaveBeenCalled()

    const rawStored = window.sessionStorage.getItem(`budds:m2-tutor-draft:${SESSION_ID}`)
    expect(rawStored).not.toBeNull()
    const parsedStored = JSON.parse(rawStored!) as Record<string, unknown>
    expect(parsedStored).toMatchObject({
      draftText: 'Draft B edited offline after online save',
      dirty: true,
      baseDraftRevision: 1,
    })
    // Confirm zero tutor prose, excerpts, Mermaid, or checkpoints leak into sessionStorage.
    expect(Object.keys(parsedStored).sort()).toEqual(['activeStudySeconds', 'baseDraftRevision', 'dirty', 'draftText', 'phase', 'savedAt'])
    firstWrapper.unmount()

    // Step 3: Reload/remount while STILL offline against the SAME server working-state row A (draftRevision: 1).
    const reloadedSession = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: serverRowA },
    })
    const reloadedWrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client: reloadedSession.client },
    })
    await flushPromises()

    // Local Draft B MUST be preserved (NOT overwritten by stale server Draft A) and marked local_only.
    expect((reloadedWrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Draft B edited offline after online save')
    expect(reloadedWrapper.get('[data-testid="mc-draft-status-text"]').text()).toContain('Saved locally')
    expect(reloadedSession.spies.saveWorkingState).not.toHaveBeenCalled()

    // Step 4: Reconnect -> automatically flushes Draft B on top of server draftRevision 1 as draftRevision: 2!
    isOnlineRef.value = true
    await flushPromises()

    expect(reloadedSession.spies.saveWorkingState).toHaveBeenCalledTimes(1)
    expect(reloadedSession.spies.saveWorkingState).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      draftText: 'Draft B edited offline after online save',
      draftRevision: 2,
    }))
    expect(reloadedWrapper.get('[data-testid="mc-draft-status-text"]').text()).toBe('Draft saved · safe on reload')

    const syncedBackup = JSON.parse(window.sessionStorage.getItem(`budds:m2-tutor-draft:${SESSION_ID}`)!) as Record<string, unknown>
    expect(syncedBackup).toMatchObject({
      draftText: 'Draft B edited offline after online save',
      dirty: false,
      baseDraftRevision: 2,
    })
    reloadedWrapper.unmount()

    // Step 5: Reload while ALREADY online with a newer unsynced dirty backup -> preserves Draft C and auto-syncs at draftRevision: 3!
    window.sessionStorage.setItem(`budds:m2-tutor-draft:${SESSION_ID}`, JSON.stringify({
      draftText: 'Draft C unsynced before online reload',
      activeStudySeconds: 780,
      phase: 'guided_practice',
      savedAt: Date.now(),
      dirty: true,
      baseDraftRevision: 2,
    }))
    const serverRowB = makeWorkingState({
      draftText: 'Draft B edited offline after online save',
      draftRevision: 2,
      activeStudySeconds: 720,
      lastSavedAt: Date.now() - 5_000,
    })
    const onlineReloadSession = createMockClient({
      initialContext: makeBaseContext(),
      initialWorkingState: { enabled: true, workingState: serverRowB },
    })
    const onlineReloadWrapper = mount(InSessionTutorEntry, {
      props: { studySessionId: SESSION_ID, enabled: true, client: onlineReloadSession.client },
    })
    await flushPromises()

    expect((onlineReloadWrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('Draft C unsynced before online reload')
    expect(onlineReloadSession.spies.saveWorkingState).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      draftText: 'Draft C unsynced before online reload',
      draftRevision: 3,
      activeStudySeconds: 780,
    }))
    onlineReloadWrapper.unmount()
  })

  it('clears cached unseen problem prompt on host revocation and keeps fresh mode cleared when submissionEvidenceWithdrawn is true', async () => {
    const serverUnseenPrompt = 'Unseen server prompt: compute dU for an isothermal ideal gas expansion.'
    const freshTurnBase = {
      turnId: 'turn_fresh_revocation_1',
      studySessionId: SESSION_ID,
      learningVoidId: VOID_ID,
      objectiveId: OBJECTIVE_ID,
      stepKey: 'primary',
      attemptCycle: 2,
      turnSequence: 2,
      action: 'fresh_independent_problem' as const,
      hintTierDisclosed: null,
      hintTierCode: null,
      currentHintTierAfter: 0 as const,
      assistedAttemptContaminated: false,
      provenanceTier: 'T0' as const,
      provenanceLabel: 'T0',
      t2TeachingUse: null,
      awardsMastery: false as const,
      learnerPrompt: null,
      tutorResponse: 'Switched to independent check.',
      mermaidSource: null,
      mermaidDescription: null,
      citedSourceSnapshotIds: ['snap_openstax_01'],
      freshProblemHandoffToken: 'handoff_test_1',
      sourceWithdrawnRedacted: false,
      createdAt: Date.now(),
    }
    const freshState = {
      stepKey: 'primary',
      attemptCycle: 2,
      currentHintTier: 0 as const,
      nextHintTier: 1 as const,
      nextHintTierCode: 'H1_question' as const,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      sealedAssessmentLocked: false,
      lastTurnSequence: 2,
    }
    const session = createMockClient({
      initialContext: makeBaseContext({
        state: {
          ...freshState,
          attemptCycle: 1,
          currentHintTier: 1,
          nextHintTier: 2,
          nextHintTierCode: 'H2_strategy',
          assistedAttemptContaminated: true,
          freshProblemEligible: true,
          lastTurnSequence: 1,
        },
        recentTurns: [],
      }),
    })
    session.spies.requestFreshProblem.mockResolvedValue({
      enabled: true,
      handoffToken: 'handoff_test_1',
      previousAttemptCycle: 1,
      state: freshState,
      turn: freshTurnBase,
    })

    const wrapper = mount(InSessionTutorEntry, {
      props: {
        studySessionId: SESSION_ID,
        enabled: true,
        freshPromptText: serverUnseenPrompt,
        resolveFreshProblemPrompt: async () => serverUnseenPrompt,
        client: session.client,
      },
    })
    await flushPromises()

    // Populate loadedFreshPromptText through the real fresh-problem handoff flow.
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    const workspace = wrapper.findComponent(MarginCompanionWorkspace)
    expect(workspace.props('freshModeActive')).toBe(true)
    expect(workspace.props('freshPromptText')).toBe(serverUnseenPrompt)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(serverUnseenPrompt)

    // 1. Host content/Phase-G revocation clears freshPromptText -> cached loadedFreshPromptText & freshModeActive clear immediately.
    await wrapper.setProps({ freshPromptText: '' })
    await flushPromises()
    expect(workspace.props('freshModeActive')).toBe(false)
    expect(workspace.props('freshPromptText')).toBe('')
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain(serverUnseenPrompt)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(false)

    // 2a. Authoritative context with submissionEvidenceWithdrawn: true + empty freshPromptText + existing fresh_independent_problem turn
    // must NOT render the misleading fresh-unavailable notice or re-enable freshModeActive.
    session.emitContext(makeBaseContext({
      submissionEvidenceWithdrawn: true,
      pinnedSources: [],
      pinnedSourceSnapshotIds: [],
      safeLessonHighlights: [],
      state: freshState,
      recentTurns: [
        {
          ...freshTurnBase,
          tutorResponse: 'Redacted due to source withdrawal.',
          sourceWithdrawnRedacted: true,
        },
      ],
    }))
    await flushPromises()

    expect(workspace.props('freshModeActive')).toBe(false)
    expect(workspace.props('freshPromptUnavailable')).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(false)

    // 2b. Even if host still supplies a non-empty freshPromptText while submissionEvidenceWithdrawn is true,
    // applyAuthoritativeContext must NOT re-enable freshModeActive.
    await wrapper.setProps({ freshPromptText: serverUnseenPrompt })
    session.emitContext(makeBaseContext({
      submissionEvidenceWithdrawn: true,
      pinnedSources: [],
      pinnedSourceSnapshotIds: [],
      safeLessonHighlights: [],
      state: freshState,
      recentTurns: [
        {
          ...freshTurnBase,
          tutorResponse: 'Redacted due to source withdrawal.',
          sourceWithdrawnRedacted: true,
        },
      ],
    }))
    await flushPromises()

    expect(workspace.props('freshModeActive')).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain(serverUnseenPrompt)
    wrapper.unmount()
  })

  it('opens required delivery grant via openIndependentApplication when prompt reader withholds and routes Check reasoning through acceptMasterySubmission + scoreMasterySubmission', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    let grantedOppId: string | null = null
    const grantedPrompt = 'Granted unseen problem: compute posterior odds for a 2% base rate with 95% sensitivity.'

    const openAppSpy = vi.fn(async (request: { studySessionId: string, expectedSessionRevision: number, expectedContentRevision: number }) => {
      grantedOppId = 'opp_grant_1'
      return {
        status: 'opened' as const,
        version: 'learn-v2.open-independent-application.v1' as const,
        policyVersion: 'learn-v2.open-independent-application.v1' as const,
        assessmentOpportunityId: grantedOppId,
        deliveryGrantId: 'grant_1',
        studySessionId: request.studySessionId,
        revision: 1,
        openedAt: Date.now(),
        replayed: false,
      }
    })
    const readPromptSpy = vi.fn(async (input: { studySessionId: string, assessmentOpportunityId?: string, flow: 'today' | 'canvas' }) => {
      if (!grantedOppId || input.assessmentOpportunityId !== grantedOppId) {
        return {
          status: 'withheld' as const,
          reasonCode: 'delivery_grant_required',
        }
      }
      return {
        status: 'available' as const,
        studySessionId: input.studySessionId,
        assessmentOpportunityId: grantedOppId,
        deliveryGrantId: 'grant_1',
        policyVersion: 'learn-v2.open-independent-application.v1',
        phase: 'test_open',
        revision: 1,
        caseId: 'case_grant_1',
        prompt: grantedPrompt,
        promptDigest: 'sha256:grant1',
      }
    })

    const contextData = ref<unknown>(makeBaseContext({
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
      recentTurns: [],
    }))
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState({ draftText: 'Guided draft before fresh problem.' }) })
    const requestFreshMutate = vi.fn(async () => ({
      enabled: true,
      handoffToken: 'handoff_c1',
      previousAttemptCycle: 1,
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
      turn: {
        turnId: 'turn_grant_fresh_1',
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
        tutorResponse: 'Switched to independent check.',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: ['snap_openstax_01'],
        freshProblemHandoffToken: 'handoff_c1',
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
    }))
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))
    const legacySubmitAction = vi.fn()
    const acceptMasteryMutate = vi.fn(async () => ({
      kind: 'accepted',
      version: 'learn-v2.responses.v1',
      submissionId: 'sub_grant_1',
      revision: 2,
    }))
    const scoreMasteryAction = vi.fn(async () => ({
      status: 'scored',
      submissionId: 'sub_grant_1',
      result: {
        attemptId: 'att_grant_1',
        scorePercent: 92,
        thresholdPercent: 80,
        scoreCommittedAt: Date.now(),
        feedbackCodes: ['pass'],
      },
    }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('requestFreshIndependentProblem')) return { mutate: requestFreshMutate }
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      if (name.includes('acceptMasterySubmission')) return { mutate: acceptMasteryMutate }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('submitMasteryAttempt')) return { mutate: legacySubmitAction }
      if (name.includes('scoreMasterySubmission')) return { mutate: scoreMasteryAction }
      return { mutate: vi.fn() }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 3,
      contentRevision: 2,
      planRecordRevision: 1,
      blueprintRecordRevision: 1,
      objectiveTitle: 'Conditional probability and Bayes theorem',
      capability: 'Apply Bayes theorem to rare-event screening',
      estimatedMinutes: 25,
      scheduledStartAt: Date.now(),
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 1, independent: 2, total: 4 },
    }
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        flowCommands: {
          openIndependentApplication: openAppSpy,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(openAppSpy).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      expectedSessionRevision: 3,
      expectedContentRevision: 2,
      flow: 'today',
    }))
    expect(readPromptSpy).toHaveBeenCalledTimes(2)
    expect(readPromptSpy).toHaveBeenLastCalledWith(expect.objectContaining({
      studySessionId: SESSION_ID,
      assessmentOpportunityId: 'opp_grant_1',
      flow: 'today',
    }))
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(grantedPrompt)

    // Subsequent Check reasoning uses opportunity-bound acceptMasterySubmission + scoreMasterySubmission (NEVER legacy submitMasteryAttempt).
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue('Prior odds 2/98 times likelihood ratio gives posterior.')
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(acceptMasteryMutate).toHaveBeenCalledTimes(1)
    expect(acceptMasteryMutate).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        version: 'learn-v2.responses.v1',
        response: expect.objectContaining({
          target: { assessmentOpportunityId: 'opp_grant_1' },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Prior odds 2/98 times likelihood ratio gives posterior.' },
          confidence: 3,
        }),
      }),
    })
    expect(scoreMasteryAction).toHaveBeenCalledTimes(1)
    expect(scoreMasteryAction).toHaveBeenCalledWith(expect.objectContaining({
      version: 'learn-v2.public-api.v1',
      submissionId: 'sub_grant_1',
    }))
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 92%')
    wrapper.unmount()
  })

  it('fetches a distinct server unseen problem on subsequent fresh cycles and refuses recycling the previous cycle prompt', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const promptCycle1 = 'Cycle 1 unseen case: diagnostic screening at 1% base rate.'
    const promptCycle2 = 'Cycle 2 unseen case: quality-control defect screening at 4% base rate.'

    let openCalls = 0
    const openAppSpy = vi.fn(async (request: { studySessionId: string }) => {
      openCalls += 1
      return {
        status: 'opened' as const,
        version: 'learn-v2.open-independent-application.v1' as const,
        policyVersion: 'learn-v2.open-independent-application.v1' as const,
        assessmentOpportunityId: openCalls === 1 ? 'opp_c1' : 'opp_c2',
        deliveryGrantId: openCalls === 1 ? 'grant_c1' : 'grant_c2',
        studySessionId: request.studySessionId,
        revision: openCalls,
        openedAt: Date.now(),
        replayed: false,
      }
    })
    const readPromptSpy = vi.fn(async (input: { studySessionId: string, assessmentOpportunityId?: string }) => {
      if (input.assessmentOpportunityId === 'opp_c1') {
        return {
          status: 'available' as const,
          studySessionId: input.studySessionId,
          assessmentOpportunityId: 'opp_c1',
          deliveryGrantId: 'grant_c1',
          policyVersion: 'learn-v2.open-independent-application.v1',
          phase: 'test_open',
          revision: 1,
          caseId: 'case_c1',
          prompt: promptCycle1,
          promptDigest: 'sha256:c1',
        }
      }
      if (input.assessmentOpportunityId === 'opp_c2') {
        return {
          status: 'available' as const,
          studySessionId: input.studySessionId,
          assessmentOpportunityId: 'opp_c2',
          deliveryGrantId: 'grant_c2',
          policyVersion: 'learn-v2.open-independent-application.v1',
          phase: 'test_open',
          revision: 2,
          caseId: 'case_c2',
          prompt: promptCycle2,
          promptDigest: 'sha256:c2',
        }
      }
      return { status: 'withheld' as const, reasonCode: 'delivery_grant_required' }
    })

    const contextData = ref<unknown>(makeBaseContext({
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
      recentTurns: [],
    }))
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState() })
    const requestFreshMutate = vi.fn()
      .mockResolvedValueOnce({
        enabled: true,
        handoffToken: 'handoff_c1',
        previousAttemptCycle: 1,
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
        turn: {
          turnId: 'turn_cycle_1',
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
          tutorResponse: 'Cycle 1 fresh problem.',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: 'handoff_c1',
          sourceWithdrawnRedacted: false,
          createdAt: Date.now(),
        },
      })
      .mockResolvedValueOnce({
        enabled: true,
        handoffToken: 'handoff_c2',
        previousAttemptCycle: 2,
        state: {
          stepKey: 'primary',
          attemptCycle: 3,
          currentHintTier: 0,
          nextHintTier: 1,
          nextHintTierCode: 'H1_question',
          assistedAttemptContaminated: false,
          freshProblemEligible: false,
          sealedAssessmentLocked: false,
          lastTurnSequence: 4,
        },
        turn: {
          turnId: 'turn_cycle_2',
          studySessionId: SESSION_ID,
          learningVoidId: VOID_ID,
          objectiveId: OBJECTIVE_ID,
          stepKey: 'primary',
          attemptCycle: 3,
          turnSequence: 4,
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
          tutorResponse: 'Cycle 2 fresh problem.',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: 'handoff_c2',
          sourceWithdrawnRedacted: false,
          createdAt: Date.now(),
        },
      })
      .mockResolvedValueOnce({
        enabled: true,
        handoffToken: 'handoff_c3',
        previousAttemptCycle: 3,
        state: {
          stepKey: 'primary',
          attemptCycle: 4,
          currentHintTier: 0,
          nextHintTier: 1,
          nextHintTierCode: 'H1_question',
          assistedAttemptContaminated: false,
          freshProblemEligible: false,
          sealedAssessmentLocked: false,
          lastTurnSequence: 6,
        },
        turn: {
          turnId: 'turn_cycle_3',
          studySessionId: SESSION_ID,
          learningVoidId: VOID_ID,
          objectiveId: OBJECTIVE_ID,
          stepKey: 'primary',
          attemptCycle: 4,
          turnSequence: 6,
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
          tutorResponse: 'Cycle 3 fresh problem.',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: ['snap_openstax_01'],
          freshProblemHandoffToken: 'handoff_c3',
          sourceWithdrawnRedacted: false,
          createdAt: Date.now(),
        },
      })
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('requestFreshIndependentProblem')) return { mutate: requestFreshMutate }
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      return { mutate: vi.fn() }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 1,
      contentRevision: 1,
      planRecordRevision: 1,
      blueprintRecordRevision: 1,
      objectiveTitle: 'Conditional probability and Bayes theorem',
      capability: 'Apply Bayes theorem to rare-event screening',
      estimatedMinutes: 25,
      scheduledStartAt: Date.now(),
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 1, independent: 2, total: 4 },
    }
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        flowCommands: {
          openIndependentApplication: openAppSpy,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Cycle 1: opens grant opp_c1 and loads promptCycle1.
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(promptCycle1)

    // Learner gets help again in cycle 2 -> eligible for another fresh cycle.
    contextData.value = makeBaseContext({
      state: {
        stepKey: 'primary',
        attemptCycle: 2,
        currentHintTier: 1,
        nextHintTier: 2,
        nextHintTierCode: 'H2_strategy',
        assistedAttemptContaminated: true,
        freshProblemEligible: true,
        sealedAssessmentLocked: false,
        lastTurnSequence: 3,
      },
      recentTurns: [],
    })
    await flushPromises()

    // Cycle 2 requires a grant for a distinct case. Cycle 3 still returns the previous prompt.
    readPromptSpy.mockResolvedValueOnce({ status: 'withheld', reasonCode: 'delivery_grant_required' })
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(openAppSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(promptCycle2)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain(promptCycle1)

    // Cycle 3: if server keeps returning the same promptCycle2 (no distinct problem available),
    // must refuse silent reuse and display the truthful unavailable notice.
    contextData.value = makeBaseContext({
      state: {
        stepKey: 'primary',
        attemptCycle: 3,
        currentHintTier: 1,
        nextHintTier: 2,
        nextHintTierCode: 'H2_strategy',
        assistedAttemptContaminated: true,
        freshProblemEligible: true,
        sealedAssessmentLocked: false,
        lastTurnSequence: 5,
      },
      recentTurns: [],
    })
    await flushPromises()
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).not.toContain(promptCycle2)
    wrapper.unmount()
  })

  it('probes a pending fresh handoff before retry and recovers the committed opportunity without reopening it', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const guidedDraft = 'My guided working draft stays intact across transport drops.'
    const recoveredPrompt = 'Recovered unseen case: evaluate posterior probability after a second independent test.'

    let serverCommittedOppId: string | null = null

    const openAppSpy = vi.fn(async () => {
      serverCommittedOppId = 'opp_rec_1'
      throw new Error('Network dropped after server commit')
    })
    const readPromptSpy = vi.fn(async (input: { studySessionId: string, assessmentOpportunityId?: string }) => {
      // Mirrors learnV2ApplicationAuthority.ts:1989 — once the server stored the opportunity,
      // even a read without explicit assessmentOpportunityId resolves to available.
      if (!serverCommittedOppId) {
        return { status: 'withheld' as const, reasonCode: 'delivery_grant_required' }
      }
      return {
        status: 'available' as const,
        studySessionId: input.studySessionId,
        assessmentOpportunityId: serverCommittedOppId,
        deliveryGrantId: 'grant_rec_1',
        policyVersion: 'learn-v2.open-independent-application.v1',
        phase: 'test_open',
        revision: 1,
        caseId: 'case_rec_1',
        prompt: recoveredPrompt,
        promptDigest: 'sha256:rec1',
      }
    })

    const contextData = ref<unknown>(makeBaseContext({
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
      recentTurns: [],
    }))
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState({ draftText: guidedDraft }) })
    const requestFreshMutate = vi.fn(async () => ({
      enabled: true,
      handoffToken: 'handoff_rec_1',
      previousAttemptCycle: 1,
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
      turn: {
        turnId: 'turn_rec_1',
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
        tutorResponse: 'Switched to independent check.',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: ['snap_openstax_01'],
        freshProblemHandoffToken: 'handoff_rec_1',
        sourceWithdrawnRedacted: false,
        createdAt: Date.now(),
      },
    }))
    const saveMutate = vi.fn(async (args: Record<string, unknown>) => ({
      enabled: true,
      status: 'saved',
      workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
    }))
    const legacySubmitAction = vi.fn()
    const acceptMasteryMutate = vi.fn(async () => ({
      kind: 'accepted',
      version: 'learn-v2.responses.v1',
      submissionId: 'sub_rec_1',
      revision: 2,
    }))
    const scoreMasteryAction = vi.fn(async () => ({
      status: 'scored',
      submissionId: 'sub_rec_1',
      result: {
        attemptId: 'att_rec_1',
        scorePercent: 90,
        thresholdPercent: 80,
        scoreCommittedAt: Date.now(),
        feedbackCodes: ['pass'],
      },
    }))

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('requestFreshIndependentProblem')) return { mutate: requestFreshMutate }
      if (name.includes('saveSessionWorkingState')) return { mutate: saveMutate }
      if (name.includes('acceptMasterySubmission')) return { mutate: acceptMasteryMutate }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('submitMasteryAttempt')) return { mutate: legacySubmitAction }
      if (name.includes('scoreMasterySubmission')) return { mutate: scoreMasteryAction }
      return { mutate: vi.fn() }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 5,
      contentRevision: 2,
      planRecordRevision: 1,
      blueprintRecordRevision: 1,
      objectiveTitle: 'Conditional probability and Bayes theorem',
      capability: 'Apply Bayes theorem to rare-event screening',
      estimatedMinutes: 25,
      scheduledStartAt: Date.now(),
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 1, independent: 2, total: 4 },
    }
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        flowCommands: {
          openIndependentApplication: openAppSpy,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Attempt 1: opener commits on server but response rejects in transport -> unavailable notice, guided draft preserved.
    await wrapper.get('[data-testid="tutor-try-fresh-btn"]').trigger('click')
    await flushPromises()
    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="mc-fresh-unavailable-notice"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe(guidedDraft)

    readPromptSpy.mockRejectedValueOnce(new Error('Prompt read failed'))
    await wrapper.get('[data-testid="mc-retry-fresh-prompt-btn"]').trigger('click')
    await flushPromises()
    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe(guidedDraft)

    await wrapper.get('[data-testid="mc-retry-fresh-prompt-btn"]').trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenLastCalledWith({ studySessionId: SESSION_ID, flow: 'today' })
    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(recoveredPrompt)

    // Subsequent Check reasoning submits the reconciled assessmentOpportunityId via acceptMasterySubmission + scoreMasterySubmission.
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue('Second test updates posterior odds using the same likelihood ratio.')
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(acceptMasteryMutate).toHaveBeenCalledTimes(1)
    expect(acceptMasteryMutate).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        response: expect.objectContaining({
          target: { assessmentOpportunityId: 'opp_rec_1' },
          expectedRevision: 1,
        }),
      }),
    })
    expect(scoreMasteryAction).toHaveBeenCalledTimes(1)
    expect(scoreMasteryAction).toHaveBeenCalledWith(expect.objectContaining({
      submissionId: 'sub_rec_1',
    }))
    wrapper.unmount()
  })

  it('M2 Exit Blocker 1: TodaySession preserves mandatory Phase D formative progression before mounting Margin Companion', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const baseProjection = {
      ...buildAllTeachingApiFixtures().today.noPriorTeaching,
      studySessionId: SESSION_ID,
    }

    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState() })
    const sessionContentData = ref<unknown>({
      revision: 1,
      blocks: [],
      teachingProjection: baseProjection,
    })
    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) return { data: sessionContentData, error: ref(null) }
      return { data: ref(null), error: ref(null) }
    })

    const candidate = {
      studySessionId: SESSION_ID,
      status: 'in_progress',
      sessionRevision: 2,
      contentRevision: 1,
      planRecordRevision: 1,
      blueprintRecordRevision: 1,
      objectiveTitle: 'Bayes’ Theorem',
      capability: 'Conditional updating',
      estimatedMinutes: 20,
      scheduledStartAt: 0,
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 0, independent: 0, total: 1 },
    }

    // 1. Uncommitted prediction & practice stages -> MUST render SessionFlowPlayer, NOT bypass into Margin Companion!
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: baseProjection as never,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      global: {
        stubs: {
          LearnV2SessionFlowPlayer: { template: '<section data-testid="phase-d-formative-player">Formative Flow</section>' },
        },
      },
      route: '/login',
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="phase-d-formative-player"]').exists()).toBe(true)

    // 2. Once mandatory pre-application formative stages are accepted & guides released -> Margin Companion mounts cleanly!
    const closedProjection = {
      ...buildAllTeachingApiFixtures().today.afterAllGuidesReleased,
      studySessionId: SESSION_ID,
    }
    sessionContentData.value = {
      revision: 1,
      blocks: [],
      teachingProjection: closedProjection,
    }
    await wrapper.setProps({ teachingProjection: closedProjection as never })
    await flushPromises()

    expect(wrapper.find('[data-testid="phase-d-formative-player"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(true)
    wrapper.unmount()

    // 3. Unstarted candidate (status: 'ready') does NOT skip Start before session content/projection resolves.
    const readyWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'ready' },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    expect(readyWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(readyWrapper.find('[data-testid="learn-v2-start"]').exists()).toBe(true)
    readyWrapper.unmount()
  })

  it('M2 Exit Blocker 2: treatment & ordinary opportunity-bound Check reasoning use acceptMasterySubmission + scoreMasterySubmission with scoring_pending idempotent retry and strict #20 isolation', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const CONTRACT = 'learn-v2.teaching.v1'
    treatmentContractRef.value = CONTRACT

    try {
      const contextData = ref<unknown>(makeBaseContext())
      const workingData = ref<unknown>({ enabled: true, workingState: makeWorkingState({ draftText: 'Posterior odds = prior odds * likelihood ratio.' }) })
      const legacyTreatmentSubmit = vi.fn()
      const legacyOrdinarySubmit = vi.fn()
      const treatmentAccept = vi.fn(async () => ({
        status: 'ok',
        contract: CONTRACT,
        receipt: {
          kind: 'accepted',
          version: 'learn-v2.responses.v1',
          submissionId: 'sub_treat_opp_1',
          revision: 4,
        },
      }))
      const treatmentScore = vi.fn()
        .mockResolvedValueOnce({
          status: 'ok',
          contract: CONTRACT,
          scoring: {
            version: 'learn-v2.public-api.v1',
            status: 'scoring_pending',
            submissionId: 'sub_treat_opp_1',
            reasonCodes: ['scoring_in_progress'],
          },
        })
        .mockResolvedValueOnce({
          status: 'ok',
          contract: CONTRACT,
          scoring: {
            version: 'learn-v2.public-api.v1',
            status: 'scored',
            submissionId: 'sub_treat_opp_1',
            result: {
              attemptId: 'att_treat_opp_1',
              scorePercent: 86,
              thresholdPercent: 80,
              scoreCommittedAt: Date.now(),
              feedbackCodes: ['pass', 'assisted_result'],
              criterionResults: [{ key: 'secret_k', label: 'SECRET_TREATMENT_RUBRIC', awarded: true }],
            },
          },
        })

      convexQuerySpy.mockImplementation((refFn: unknown) => {
        const name = getFunctionName(refFn as never) ?? ''
        if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
        if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
        if (name === 'learnV2Teaching:getSessionContent') {
          return {
            data: ref({ status: 'available', contract: CONTRACT, content: { revision: 2, blocks: [] } }),
            error: ref(null),
          }
        }
        return { data: ref(null), error: ref(null) }
      })
      convexMutationSpy.mockImplementation((refFn: unknown) => {
        const name = getFunctionName(refFn as never) ?? ''
        if (name === 'learnV2Teaching:acceptMasterySubmission') return { mutate: treatmentAccept }
        if (name.includes('saveSessionWorkingState')) {
          return {
            mutate: vi.fn(async (args: Record<string, unknown>) => ({
              enabled: true,
              status: 'saved',
              workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
            })),
          }
        }
        return { mutate: vi.fn() }
      })
      convexActionSpy.mockImplementation((refFn: unknown) => {
        const name = getFunctionName(refFn as never) ?? ''
        if (name === 'learnV2Teaching:scoreMasterySubmission') return { mutate: treatmentScore }
        if (name === 'learnV2Teaching:submitMasteryAttempt') return { mutate: legacyTreatmentSubmit }
        if (name === 'learnV2Mastery:submitMasteryAttempt') return { mutate: legacyOrdinarySubmit }
        return { mutate: vi.fn() }
      })

      const wrapper = await mountSuspended(TodaySession, {
        props: {
          candidate: {
            studySessionId: SESSION_ID,
            status: 'in_progress',
            assessmentOpportunityId: 'opp_treat_1',
            sessionRevision: 3,
            contentRevision: 2,
            planRecordRevision: 4,
            blueprintRecordRevision: 5,
            objectiveTitle: 'Bayes’ Theorem',
            capability: 'Conditional updating',
            estimatedMinutes: 20,
            scheduledStartAt: 0,
            timezone: 'UTC',
            reason: 'today',
            progress: { retained: 0, independent: 0, total: 1 },
          },
          initialApplicationGrant: {
            status: 'opened',
            version: 'learn-v2.open-independent-application.v1',
            policyVersion: 'learn-v2.assistance.opportunity-scoped.v2',
            studySessionId: SESSION_ID,
            assessmentOpportunityId: 'opp_treat_1',
            deliveryGrantId: 'grant_treat_1',
            phase: 'test_open',
            openedAt: Date.now(),
            revision: 3,
            priorTeachingExposureIds: [],
            replayed: false,
          } as never,
          inSessionTutorEnabled: true,
          inSessionTutorComponent: InSessionTutorEntry,
        },
        route: '/login',
      })
      await flushPromises()

      // First click: accepts via learnV2Teaching:acceptMasterySubmission (NEVER strips assessmentOpportunityId into submitMasteryAttempt!),
      // then scores -> scoring_pending.
      await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
      await flushPromises()

      expect(legacyTreatmentSubmit).not.toHaveBeenCalled()
      expect(legacyOrdinarySubmit).not.toHaveBeenCalled()
      expect(treatmentAccept).toHaveBeenCalledTimes(1)
      expect(treatmentAccept).toHaveBeenCalledWith({
        contract: CONTRACT,
        submission: expect.objectContaining({
          version: 'learn-v2.responses.v1',
          response: expect.objectContaining({
            target: { assessmentOpportunityId: 'opp_treat_1' },
            expectedRevision: 3,
            payload: { kind: 'text', text: 'Posterior odds = prior odds * likelihood ratio.' },
            confidence: 3,
          }),
        }),
      })
      expect(treatmentScore).toHaveBeenCalledTimes(1)
      const firstScoreKey = treatmentScore.mock.calls[0]![0].idempotencyKey
      expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Response saved · scoring still in progress')
      expect(wrapper.emitted('completed')).toBeUndefined()

      // Retry after scoring_pending: does NOT re-call acceptMasterySubmission; reuses exact same score idempotencyKey!
      await wrapper.get('[data-testid="mc-check-retry-btn"]').trigger('click')
      await flushPromises()

      expect(treatmentAccept).toHaveBeenCalledTimes(1)
      expect(treatmentScore).toHaveBeenCalledTimes(2)
      expect(treatmentScore.mock.calls[1]![0].idempotencyKey).toBe(firstScoreKey)
      expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 86%')
      expect(wrapper.get('[data-testid="mc-check-feedback-state"]').text()).toContain('guided')
      expect(wrapper.text()).not.toContain('SECRET_TREATMENT_RUBRIC')
      expect(wrapper.emitted('completed')).toHaveLength(1)

      wrapper.unmount()
    }
    finally {
      treatmentContractRef.value = null
    }
  })

  it('reconciles post-reload accepted-but-unscored opportunity from LearnV2ResponseState.work.submissionId without re-calling acceptMasterySubmission', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const acceptMutate = vi.fn()
    const scoreAction = vi.fn().mockResolvedValue({
      version: 'learn-v2.public-api.v1',
      status: 'scored',
      submissionId: 'sub_reconcile_1',
      result: {
        attemptId: 'att_reconcile_1',
        scorePercent: 91,
        thresholdPercent: 80,
        scoreCommittedAt: Date.now(),
        feedbackCodes: ['pass'],
        criterionResults: [{ key: 'secret_r', label: 'SECRET_RECONCILE_RUBRIC', awarded: true }],
      },
    })
    const legacyOrdinarySubmit = vi.fn()
    const readResponseState = vi.fn().mockResolvedValue({
      version: 'learn-v2.public-api.v1',
      status: 'available',
      target: { assessmentOpportunityId: 'opp_reload_reconcile_1' },
      revision: 2,
      state: 'accepted',
      work: {
        submissionId: 'sub_reconcile_1',
        submittedAt: Date.now() - 10_000,
        result: null,
      },
    })

    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({
      enabled: true,
      workingState: {
        ...makeWorkingState(),
        draftText: 'Bayes updates prior odds by the likelihood ratio.',
        confidence: 4,
      },
    })

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name === 'learnV2Teaching:getSessionContent') {
        return {
          data: ref({ status: 'available', content: { revision: 2, blocks: [] } }),
          error: ref(null),
        }
      }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:acceptMasterySubmission') return { mutate: acceptMutate }
      if (name.includes('saveSessionWorkingState')) {
        return {
          mutate: vi.fn(async (args: Record<string, unknown>) => ({
            enabled: true,
            status: 'saved',
            workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
          })),
        }
      }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:scoreMasterySubmission') return { mutate: scoreAction }
      if (name === 'learnV2Mastery:submitMasteryAttempt') return { mutate: legacyOrdinarySubmit }
      return { mutate: vi.fn() }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          assessmentOpportunityId: 'opp_reload_reconcile_1',
          sessionRevision: 3,
          contentRevision: 2,
          planRecordRevision: 4,
          blueprintRecordRevision: 5,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        flowCommands: {
          readResponseState,
        } as never,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(readResponseState).toHaveBeenCalledTimes(1)
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(legacyOrdinarySubmit).not.toHaveBeenCalled()
    expect(scoreAction).toHaveBeenCalledTimes(1)
    expect(scoreAction).toHaveBeenCalledWith(expect.objectContaining({
      version: 'learn-v2.public-api.v1',
      submissionId: 'sub_reconcile_1',
    }))
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 91%')
    expect(wrapper.text()).not.toContain('SECRET_RECONCILE_RUBRIC')
    expect(wrapper.emitted('completed')).toHaveLength(1)

    wrapper.unmount()
  })

  it('PR #904 P1-1: guided draft is NEVER sealed against an unseen independent application — opens & displays authorized prompt first, preserves guided draft separately, and requires a distinct response', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const phaseDProjection = {
      ...buildAllTeachingApiFixtures().today.afterPracticeAccepted,
      studySessionId: SESSION_ID,
    }
    const guidedDraft = 'My guided notes about the river contaminant lesson highlight.'
    const authorizedPrompt = 'Authorized unseen independent case: a quality sensor detects 96% of defective chips and falsely flags 5% of good chips when 4% are defective.'
    const distinctIndependentResponse = 'Out of 1,000 chips, 40 are defective (~38 flagged) and 960 are good (~48 falsely flagged), so a flagged chip is still more likely good.'

    let openedOppId: string | null = null
    const openAppSpy = vi.fn(async (request: { studySessionId: string }) => {
      openedOppId = 'opp_guided_to_ind_1'
      return {
        status: 'opened' as const,
        version: 'learn-v2.open-independent-application.v1' as const,
        policyVersion: 'learn-v2.open-independent-application.v1' as const,
        assessmentOpportunityId: openedOppId,
        deliveryGrantId: 'grant_guided_to_ind_1',
        studySessionId: request.studySessionId,
        revision: 1,
        openedAt: Date.now(),
        replayed: false,
      }
    })
    const readPromptSpy = vi.fn(async (input: { studySessionId: string, assessmentOpportunityId?: string }) => {
      if (!openedOppId) {
        return { status: 'withheld' as const, reasonCode: 'delivery_grant_required' }
      }
      return {
        status: 'available' as const,
        studySessionId: input.studySessionId,
        assessmentOpportunityId: openedOppId,
        deliveryGrantId: 'grant_guided_to_ind_1',
        policyVersion: 'learn-v2.open-independent-application.v1',
        phase: 'test_open',
        revision: 1,
        caseId: 'case_guided_to_ind_1',
        prompt: authorizedPrompt,
        promptDigest: 'sha256:guided_to_ind_1',
      }
    })
    const acceptMutate = vi.fn(async () => ({
      kind: 'accepted',
      version: 'learn-v2.responses.v1',
      submissionId: 'sub_guided_to_ind_1',
      revision: 2,
    }))
    const scoreAction = vi.fn(async () => ({
      version: 'learn-v2.public-api.v1',
      status: 'scored',
      submissionId: 'sub_guided_to_ind_1',
      result: {
        attemptId: 'att_guided_to_ind_1',
        scorePercent: 93,
        thresholdPercent: 80,
        scoreCommittedAt: Date.now(),
        feedbackCodes: ['pass'],
      },
    }))
    const legacySubmitAction = vi.fn()

    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({
      enabled: true,
      workingState: makeWorkingState({ phase: 'guided_practice', draftText: guidedDraft }),
    })

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) {
        return { data: ref({ revision: 2, blocks: [], teachingProjection: phaseDProjection }), error: ref(null) }
      }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:acceptMasterySubmission') return { mutate: acceptMutate }
      if (name.includes('saveSessionWorkingState')) {
        return {
          mutate: vi.fn(async (args: Record<string, unknown>) => ({
            enabled: true,
            status: 'saved',
            workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
          })),
        }
      }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:scoreMasterySubmission') return { mutate: scoreAction }
      if (name === 'learnV2Mastery:submitMasteryAttempt') return { mutate: legacySubmitAction }
      return { mutate: vi.fn() }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          sessionRevision: 3,
          contentRevision: 2,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: phaseDProjection as never,
        flowCommands: {
          openIndependentApplication: openAppSpy,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Before clicking Check my reasoning: guided draft is in textarea and unseen independent prompt is NOT displayed.
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe(guidedDraft)
    expect(wrapper.text()).not.toContain(authorizedPrompt)

    // Click 1 in guided mode: opens & displays authorized independent prompt FIRST, clears draft for distinct response,
    // and NEVER submits the guided draft to acceptMasterySubmission!
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(scoreAction).not.toHaveBeenCalled()
    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(authorizedPrompt)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('')
    expect((wrapper.get('[data-testid="mc-submit-draft-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    // Switching back to guided case restores the preserved guided draft separately,
    // and clicking Check my reasoning from guided mode STILL refuses to submit the guided draft!
    await wrapper.get('[data-testid="mc-return-guided-btn"]').trigger('click')
    await nextTick()
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe(guidedDraft)

    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('')

    // After seeing the authorized independent prompt, learner enters a distinct independent response and submits.
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue(distinctIndependentResponse)
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).toHaveBeenCalledTimes(1)
    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(acceptMutate).toHaveBeenCalledTimes(1)
    expect(acceptMutate).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        version: 'learn-v2.responses.v1',
        response: expect.objectContaining({
          target: { assessmentOpportunityId: 'opp_guided_to_ind_1' },
          expectedRevision: 1,
          payload: { kind: 'text', text: distinctIndependentResponse },
          confidence: 3,
        }),
      }),
    })
    expect(scoreAction).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 93%')
    expect(wrapper.emitted('completed')).toHaveLength(1)

    wrapper.unmount()
  })

  it('PR #904 P1-2a & Tier 2 copy: ordinary Phase D reload with stageState.applicationSubmissionId and NO candidate.assessmentOpportunityId skips open/accept, reconciles scoring with truthful retryable/reconciliation copy and identical score idempotencyKey', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const sealedBase = buildAllTeachingApiFixtures().today.afterAllGuidesReleased
    const sealedReloadProjection = {
      ...sealedBase,
      studySessionId: SESSION_ID,
      stageState: {
        ...sealedBase.stageState,
        applicationSealed: true,
        applicationSubmissionId: 'sub_ordinary_reload_1',
      },
    }

    const openAppSpy = vi.fn(async () => ({
      status: 'denied' as const,
      reasonCode: 'application_already_sealed',
    }))
    const readPromptSpy = vi.fn()
    const acceptMutate = vi.fn()
    const legacySubmitAction = vi.fn()
    const scoreAction = vi.fn()
      .mockResolvedValueOnce({
        version: 'learn-v2.public-api.v1',
        status: 'retryable_failure',
        submissionId: 'sub_ordinary_reload_1',
        reasonCodes: ['scorer_transient_error'],
      })
      .mockResolvedValueOnce({
        version: 'learn-v2.public-api.v1',
        status: 'reconciliation_required',
        submissionId: 'sub_ordinary_reload_1',
        reasonCodes: ['provider_outcome_requires_reconciliation'],
      })
      .mockResolvedValueOnce({
        version: 'learn-v2.public-api.v1',
        status: 'scored',
        submissionId: 'sub_ordinary_reload_1',
        result: {
          attemptId: 'att_ordinary_reload_1',
          scorePercent: 89,
          thresholdPercent: 80,
          scoreCommittedAt: Date.now(),
          feedbackCodes: ['pass'],
          criterionResults: [{ key: 'secret_ord', label: 'SECRET_ORDINARY_RELOAD_RUBRIC', awarded: true }],
        },
      })

    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({
      enabled: true,
      workingState: makeWorkingState({ phase: 'independent_check', draftText: 'Saved sealed response from before reload.' }),
    })

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) {
        return { data: ref({ revision: 2, blocks: [], teachingProjection: sealedReloadProjection }), error: ref(null) }
      }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:acceptMasterySubmission') return { mutate: acceptMutate }
      if (name.includes('saveSessionWorkingState')) {
        return {
          mutate: vi.fn(async (args: Record<string, unknown>) => ({
            enabled: true,
            status: 'saved',
            workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
          })),
        }
      }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:scoreMasterySubmission') return { mutate: scoreAction }
      if (name === 'learnV2Mastery:submitMasteryAttempt') return { mutate: legacySubmitAction }
      return { mutate: vi.fn() }
    })

    // Ordinary reload candidate intentionally OMITS candidate.assessmentOpportunityId!
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          sessionRevision: 4,
          contentRevision: 2,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: sealedReloadProjection as never,
        flowCommands: {
          openIndependentApplication: openAppSpy as never,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Attempt 1: goes straight to scoreMasterySubmission with sub_ordinary_reload_1 -> retryable_failure copy.
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).not.toHaveBeenCalled()
    expect(readPromptSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(scoreAction).toHaveBeenCalledTimes(1)
    expect(scoreAction).toHaveBeenCalledWith(expect.objectContaining({
      version: 'learn-v2.public-api.v1',
      submissionId: 'sub_ordinary_reload_1',
    }))
    const scoreKey1 = scoreAction.mock.calls[0]![0].idempotencyKey
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Response saved · scoring needs retry')
    expect(wrapper.get('[data-testid="mc-check-feedback-detail"]').text()).toContain('Retry scoring without resubmitting')
    expect(wrapper.emitted('completed')).toBeUndefined()

    // Attempt 2: retryable retry -> reconciliation_required copy with exact same score idempotencyKey.
    await wrapper.get('[data-testid="mc-check-retry-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(scoreAction).toHaveBeenCalledTimes(2)
    expect(scoreAction.mock.calls[1]![0].idempotencyKey).toBe(scoreKey1)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Response saved · checking final score')
    expect(wrapper.get('[data-testid="mc-check-feedback-detail"]').text()).toContain('needs reconciliation')
    expect(wrapper.emitted('completed')).toBeUndefined()

    // Attempt 3: final retry scores cleanly using identical score idempotencyKey and zero #20 leakage.
    await wrapper.get('[data-testid="mc-check-retry-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(scoreAction).toHaveBeenCalledTimes(3)
    expect(scoreAction.mock.calls[2]![0].idempotencyKey).toBe(scoreKey1)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 89%')
    expect(wrapper.text()).not.toContain('SECRET_ORDINARY_RELOAD_RUBRIC')
    expect(wrapper.emitted('completed')).toHaveLength(1)

    wrapper.unmount()
  })

  it('PR #904 P1-2b: ordinary Phase D reload with an already-open independent application and NO candidate.assessmentOpportunityId recovers via session-scoped prompt reader without calling openIndependentApplication', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const openReloadProjection = {
      ...buildAllTeachingApiFixtures().today.afterPracticeAccepted,
      studySessionId: SESSION_ID,
    }
    const alreadyOpenPrompt = 'Recovered already-open independent prompt: calculate posterior probability with 3% base rate and 90% sensitivity.'

    const openAppSpy = vi.fn(async () => ({
      status: 'denied' as const,
      reasonCode: 'application_already_open',
    }))
    const readPromptSpy = vi.fn(async (input: { studySessionId: string, assessmentOpportunityId?: string }) => ({
      status: 'available' as const,
      studySessionId: input.studySessionId,
      assessmentOpportunityId: 'opp_open_reload_1',
      deliveryGrantId: 'grant_open_reload_1',
      policyVersion: 'learn-v2.open-independent-application.v1',
      phase: 'test_open',
      revision: 2,
      caseId: 'case_open_reload_1',
      prompt: alreadyOpenPrompt,
      promptDigest: 'sha256:open_reload_1',
    }))
    const acceptMutate = vi.fn(async () => ({
      kind: 'accepted',
      version: 'learn-v2.responses.v1',
      submissionId: 'sub_open_reload_1',
      revision: 3,
    }))
    const scoreAction = vi.fn(async () => ({
      version: 'learn-v2.public-api.v1',
      status: 'scored',
      submissionId: 'sub_open_reload_1',
      result: {
        attemptId: 'att_open_reload_1',
        scorePercent: 95,
        thresholdPercent: 80,
        scoreCommittedAt: Date.now(),
        feedbackCodes: ['pass'],
      },
    }))
    const legacySubmitAction = vi.fn()

    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({
      enabled: true,
      workingState: makeWorkingState({
        phase: 'independent_check',
        draftText: 'My recovered independent response for the 3% base-rate problem.',
      }),
    })

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) {
        return { data: ref({ revision: 2, blocks: [], teachingProjection: openReloadProjection }), error: ref(null) }
      }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:acceptMasterySubmission') return { mutate: acceptMutate }
      if (name.includes('saveSessionWorkingState')) {
        return {
          mutate: vi.fn(async (args: Record<string, unknown>) => ({
            enabled: true,
            status: 'saved',
            workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
          })),
        }
      }
      return { mutate: vi.fn() }
    })
    convexActionSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name === 'learnV2Mastery:scoreMasterySubmission') return { mutate: scoreAction }
      if (name === 'learnV2Mastery:submitMasteryAttempt') return { mutate: legacySubmitAction }
      return { mutate: vi.fn() }
    })

    // Ordinary reload candidate intentionally OMITS candidate.assessmentOpportunityId!
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          sessionRevision: 4,
          contentRevision: 2,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: openReloadProjection as never,
        flowCommands: {
          openIndependentApplication: openAppSpy as never,
          readIndependentApplicationPrompt: readPromptSpy,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    // Click 1: recovers existing open grant via session-scoped prompt reader (NO assessmentOpportunityId),
    // displays the recovered authorized prompt FIRST without calling openIndependentApplication or acceptMasterySubmission!
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(readPromptSpy).toHaveBeenCalledTimes(1)
    expect(readPromptSpy).toHaveBeenCalledWith({ studySessionId: SESSION_ID, flow: 'today' })
    expect(openAppSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="mc-fresh-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(alreadyOpenPrompt)
    expect((wrapper.get('[data-testid="mc-learner-draft"]').element as HTMLTextAreaElement).value).toBe('My recovered independent response for the 3% base-rate problem.')

    // Click 2: with recovered opp_open_reload_1 & displayed prompt, submits cleanly at expectedRevision: 2!
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()

    expect(openAppSpy).not.toHaveBeenCalled()
    expect(legacySubmitAction).not.toHaveBeenCalled()
    expect(acceptMutate).toHaveBeenCalledTimes(1)
    expect(acceptMutate).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        version: 'learn-v2.responses.v1',
        response: expect.objectContaining({
          target: { assessmentOpportunityId: 'opp_open_reload_1' },
          expectedRevision: 2,
          payload: { kind: 'text', text: 'My recovered independent response for the 3% base-rate problem.' },
          confidence: 3,
        }),
      }),
    })
    expect(scoreAction).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="mc-check-feedback-title"]').text()).toBe('Reasoning checked · 95%')
    expect(wrapper.emitted('completed')).toHaveLength(1)

    wrapper.unmount()
  })

  it('PR #904 P1-3: stageState.activeTestOpen === true excludes Margin Companion, fires zero tutor queries, and renders SessionFlowPlayer canonical pause', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const activeTestOpenProjection = {
      ...buildAllTeachingApiFixtures().today.activeTestOpen,
      studySessionId: SESSION_ID,
    }

    const tutorQueryNames: string[] = []
    const sessionContentData = ref<unknown>({
      revision: 1,
      blocks: [],
      teachingProjection: activeTestOpenProjection,
    })
    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext') || name.includes('getSessionWorkingState')) {
        tutorQueryNames.push(name)
        return { data: ref(null), error: ref(null) }
      }
      if (name.includes('getSessionContent')) {
        return { data: sessionContentData, error: ref(null) }
      }
      return { data: ref(null), error: ref(null) }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          sessionRevision: 2,
          contentRevision: 1,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: activeTestOpenProjection as never,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(tutorQueryNames).toEqual([])
    expect(wrapper.find('[data-testid="learn-session-test-open-paused"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-test-open-paused"]').text()).toContain('Paused while your check is open')

    wrapper.unmount()

    // Also verify reactive transition: if activeTestOpen flips true while Margin Companion is open,
    // Margin Companion unmounts immediately and SessionFlowPlayer renders its canonical pause.
    const openPracticeProjection = {
      ...buildAllTeachingApiFixtures().today.afterPracticeAccepted,
      studySessionId: SESSION_ID,
    }
    sessionContentData.value = {
      revision: 1,
      blocks: [],
      teachingProjection: openPracticeProjection,
    }
    const reactiveWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: 'in_progress',
          sessionRevision: 2,
          contentRevision: 1,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: openPracticeProjection as never,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    expect(reactiveWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(true)

    sessionContentData.value = {
      revision: 2,
      blocks: [],
      teachingProjection: activeTestOpenProjection,
    }
    await reactiveWrapper.setProps({ teachingProjection: activeTestOpenProjection as never })
    await flushPromises()

    expect(reactiveWrapper.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(reactiveWrapper.find('[data-testid="learn-session-test-open-paused"]').exists()).toBe(true)
    reactiveWrapper.unmount()
  })

  async function mountPromptProbe(startSession?: ReturnType<typeof vi.fn>) {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const baseProjection = {
      ...buildAllTeachingApiFixtures().today.afterPracticeAccepted,
      studySessionId: SESSION_ID,
    }

    const openApplicationSpy = vi.fn()
    const acceptMutate = vi.fn()
    const readPromptSpy = vi.fn()
    const sessionContentData = ref<unknown>({ revision: 2, blocks: [], teachingProjection: baseProjection })
    const contextData = ref<unknown>(makeBaseContext())
    const workingData = ref<unknown>({
      enabled: true,
      workingState: makeWorkingState({
        phase: 'independent_check',
        draftText: 'My draft response waiting for server prompt verification.',
      }),
    })

    convexQuerySpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (name.includes('getSessionTutorContext')) return { data: contextData, error: ref(null) }
      if (name.includes('getSessionWorkingState')) return { data: workingData, error: ref(null) }
      if (name.includes('getSessionContent')) {
        return { data: sessionContentData, error: ref(null) }
      }
      return { data: ref(null), error: ref(null) }
    })
    convexMutationSpy.mockImplementation((refFn: unknown) => {
      const name = getFunctionName(refFn as never) ?? ''
      if (startSession && name.includes('startStudySession')) return { mutate: startSession }
      if (name === 'learnV2Mastery:acceptMasterySubmission') return { mutate: acceptMutate }
      if (name.includes('saveSessionWorkingState')) {
        return {
          mutate: vi.fn(async (args: Record<string, unknown>) => ({
            enabled: true,
            status: 'saved',
            workingState: { ...makeWorkingState(), ...args, activeStudyMinutes: 12 },
          })),
        }
      }
      return { mutate: vi.fn() }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: SESSION_ID,
          status: startSession ? 'ready' : 'in_progress',
          sessionRevision: 4,
          contentRevision: 2,
          planRecordRevision: 1,
          blueprintRecordRevision: 1,
          objectiveTitle: 'Bayes’ Theorem',
          capability: 'Conditional updating',
          estimatedMinutes: 20,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'today',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: baseProjection as never,
        flowCommands: {
          readIndependentApplicationPrompt: readPromptSpy as never,
          openIndependentApplication: openApplicationSpy as never,
        },
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()

    return { wrapper, readPromptSpy, openApplicationSpy, acceptMutate, sessionContentData, baseProjection }
  }

  const grantRequired = { status: 'withheld', reasonCode: 'delivery_grant_required' }
  const availablePrompt = {
    status: 'available',
    studySessionId: SESSION_ID,
    assessmentOpportunityId: 'opp_verified',
    deliveryGrantId: 'grant_verified',
    phase: 'test_open',
    revision: 7,
    prompt: 'Use the new evidence to update the odds.',
  }

  it('probes before replaying a pending check and keeps the original open command across a transient read error', async () => {
    const { wrapper, readPromptSpy, openApplicationSpy, acceptMutate } = await mountPromptProbe()
    readPromptSpy.mockResolvedValueOnce(grantRequired)
      .mockRejectedValueOnce(new Error('Prompt read failed'))
      .mockResolvedValueOnce(grantRequired)
      .mockResolvedValueOnce(availablePrompt)
    openApplicationSpy.mockRejectedValueOnce(new Error('Open response lost'))
      .mockResolvedValueOnce({ ...availablePrompt, status: 'opened' })

    const check = wrapper.get('[data-testid="mc-submit-draft-btn"]')
    await check.trigger('click')
    await flushPromises()
    expect(openApplicationSpy).toHaveBeenCalledTimes(1)
    const original = openApplicationSpy.mock.calls[0]![0]
    expect(original.idempotencyKey).toBeTruthy()
    expect(original.expectedSessionRevision).toBe(4)
    await wrapper.setProps({ candidate: { ...wrapper.props('candidate'), sessionRevision: 5 } })

    await check.trigger('click')
    await flushPromises()
    expect(openApplicationSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('Could not load independent prompt')

    await check.trigger('click')
    await flushPromises()
    expect(openApplicationSpy).toHaveBeenCalledTimes(2)
    expect(openApplicationSpy).toHaveBeenLastCalledWith(original)
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(availablePrompt.prompt)
    expect(acceptMutate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each([
    { status: 'withheld', reasonCode: 'evidence_unavailable' },
    { status: 'withheld', reasonCode: 'legacy_session_frozen' },
    { status: 'unavailable', reasonCode: 'unavailable' },
  ])('retires a pending check command without opening on $reasonCode', async (terminal) => {
    const { wrapper, readPromptSpy, openApplicationSpy, acceptMutate } = await mountPromptProbe()
    readPromptSpy.mockResolvedValueOnce(grantRequired).mockResolvedValueOnce(terminal).mockResolvedValueOnce(grantRequired)
    openApplicationSpy.mockRejectedValue(new Error('Open response lost'))
    const check = wrapper.get('[data-testid="mc-submit-draft-btn"]')
    await check.trigger('click')
    await flushPromises()
    expect(openApplicationSpy).toHaveBeenCalledTimes(1)
    await check.trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenCalledTimes(2)
    expect(openApplicationSpy).toHaveBeenCalledTimes(1)
    await check.trigger('click')
    await flushPromises()
    expect(openApplicationSpy).toHaveBeenCalledTimes(2)
    expect(openApplicationSpy.mock.calls[1]![0].idempotencyKey).not.toBe(openApplicationSpy.mock.calls[0]![0].idempotencyKey)
    expect(acceptMutate).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each(['prompt', 'session start'])('ignores a delayed %s across an active-test pause and resumes with a session-scoped check', async (source) => {
    let resolveRead!: (result: unknown) => void
    const deferred = new Promise((resolve) => { resolveRead = resolve })
    const startSession = source === 'session start' ? vi.fn(() => deferred) : undefined
    const { wrapper, readPromptSpy, openApplicationSpy, acceptMutate, sessionContentData, baseProjection } = await mountPromptProbe(startSession)
    const { buildAllTeachingApiFixtures } = await import('~~/tests/fixtures/learn-v2-teaching-contracts')
    const paused = { ...buildAllTeachingApiFixtures().today.activeTestOpen, studySessionId: SESSION_ID }
    if (startSession) {
      expect(startSession).toHaveBeenCalledTimes(1)
    }
    else {
      readPromptSpy.mockReturnValueOnce(deferred)
      await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
      await flushPromises()
      expect(readPromptSpy).toHaveBeenCalledTimes(1)
    }
    sessionContentData.value = { revision: 3, blocks: [], teachingProjection: paused }
    await wrapper.setProps({ teachingProjection: paused as never })
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-session-test-open-paused"]').exists()).toBe(true)

    resolveRead(startSession
      ? { deliveryGrant: { status: 'granted', assessmentOpportunityId: 'opp_stale' } }
      : { ...availablePrompt, assessmentOpportunityId: 'opp_stale', revision: 99, deliveryGrantId: 'grant_stale', prompt: 'Stale case' })
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-session-test-open-paused"]').exists()).toBe(true)
    sessionContentData.value = { revision: 4, blocks: [], teachingProjection: baseProjection }
    await wrapper.setProps({
      candidate: { ...wrapper.props('candidate'), status: 'in_progress' },
      teachingProjection: baseProjection as never,
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('Stale case')
    readPromptSpy.mockClear().mockResolvedValueOnce(availablePrompt)

    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenCalledTimes(1)
    expect(readPromptSpy).toHaveBeenLastCalledWith({ studySessionId: SESSION_ID, flow: 'today' })
    expect(wrapper.get('[data-testid="mc-prompt-text"]').text()).toContain(availablePrompt.prompt)
    expect(openApplicationSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()

    acceptMutate.mockResolvedValueOnce({ kind: 'retryable' })
    await wrapper.get('[data-testid="mc-learner-draft"]').setValue('I updated the odds using the new likelihood ratio.')
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(acceptMutate).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        response: expect.objectContaining({ target: { assessmentOpportunityId: 'opp_verified' }, expectedRevision: 7 }),
      }),
    })
    wrapper.unmount()
  })

  it('PR #904 fail-closed probe: evidence_unavailable and thrown prompt-read errors never dispatch openIndependentApplication or surface stale cached prompts', async () => {
    const { wrapper, readPromptSpy, openApplicationSpy, acceptMutate } = await mountPromptProbe()
    readPromptSpy.mockRejectedValueOnce(new Error('transient_network_failure'))
      .mockResolvedValueOnce({
        status: 'withheld',
        reasonCode: 'evidence_unavailable',
        studySessionId: SESSION_ID,
      })

    // 1. Thrown probe error fails closed with retryable request error and ZERO openIndependentApplication calls.
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenCalledTimes(1)
    expect(openApplicationSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Could not load independent prompt')
    expect(wrapper.text()).not.toContain('A 5 kg railcar moving at 4 m/s')

    // 2. Withheld evidence_unavailable fails closed (non-retryable blocked), clears stale prompt, and never calls openIndependentApplication.
    await wrapper.get('[data-testid="mc-submit-draft-btn"]').trigger('click')
    await flushPromises()
    expect(readPromptSpy).toHaveBeenCalledTimes(2)
    expect(openApplicationSpy).not.toHaveBeenCalled()
    expect(acceptMutate).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Source evidence changed')
    expect(wrapper.text()).not.toContain('A 5 kg railcar moving at 4 m/s')

    wrapper.unmount()
  })

  it('PR #909 Fix 1: TodaySession excludes in-session tutor mounting while a native or canvas ready check is active and preserves learn-v2-start for native checks', async () => {
    const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
    const baseCandidate = {
      studySessionId: SESSION_ID,
      sessionRevision: 1,
      contentRevision: 1,
      planRecordRevision: 1,
      blueprintRecordRevision: 1,
      objectiveTitle: 'Bayes’ Theorem',
      capability: 'Conditional updating',
      estimatedMinutes: 20,
      scheduledStartAt: 0,
      timezone: 'UTC',
      reason: 'today',
      progress: { retained: 0, independent: 0, total: 1 },
    }

    // 1. Native ready check active (unstarted) -> tutor MUST NOT mount, and canonical [data-testid="learn-v2-start"] stays available!
    const nativeUnstarted = await mountSuspended(TodaySession, {
      props: {
        candidate: baseCandidate,
        nativeCheckActive: true,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    expect(nativeUnstarted.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    expect(nativeUnstarted.find('[data-testid="learn-v2-start"]').exists()).toBe(true)
    expect(nativeUnstarted.find('[data-testid="learn-v2-session-locked"]').exists()).toBe(false)

    // Flipping nativeCheckActive -> false mounts Margin Companion cleanly.
    await nativeUnstarted.setProps({ nativeCheckActive: false })
    await flushPromises()
    expect(nativeUnstarted.find('[data-testid="margin-companion-workspace"]').exists()).toBe(true)
    nativeUnstarted.unmount()

    // 2. Native ready check active (already in_progress) -> tutor STILL MUST NOT mount!
    const nativeStarted = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...baseCandidate, status: 'in_progress' },
        nativeCheckActive: true,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    expect(nativeStarted.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    nativeStarted.unmount()

    // 3. Canvas ready check (checkLock) active EVEN IF candidate.status === 'in_progress' (started === true) -> tutor MUST NOT mount!
    const canvasCheckLock = {
      version: 'learn-v2.today-check-pointer.v2' as const,
      reference: 'canvas_ready_check_1',
      state: 'ready' as const,
      timing: 'this_session' as const,
      destination: {
        kind: 'canvas' as const,
        threadId: 'thread_canvas_1' as never,
        route: '/app/learn/void/thread_canvas_1?check=canvas_ready_check_1',
      },
    }
    const canvasStarted = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...baseCandidate, status: 'in_progress' },
        checkLock: canvasCheckLock,
        inSessionTutorEnabled: true,
        inSessionTutorComponent: InSessionTutorEntry,
      },
      route: '/login',
    })
    await flushPromises()
    expect(canvasStarted.find('[data-testid="margin-companion-workspace"]').exists()).toBe(false)
    canvasStarted.unmount()
  })
})
