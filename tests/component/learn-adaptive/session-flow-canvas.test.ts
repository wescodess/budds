import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { getFunctionName } from 'convex/server'
import { FIXTURE_IDS, buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION, LEARN_V2_OPEN_APPLICATION_VERSION } from '#shared/learn-v2-assistance'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '#shared/learn-v2-responses'
import type { LearnSessionApplicationGrant } from '~/components/learn-v2/session-flow-seams'

const startMutation = vi.fn()
const assistanceMutation = vi.fn()
const stageMutation = vi.fn()
const meaningfulStartMutation = vi.fn()
const reportRenderFailureMutation = vi.fn()
const submitAction = vi.fn()
const isOnline = ref(true)

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: ref(null) }))
mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  if (name.includes('startStudySession')) return { mutate: startMutation }
  if (name.includes('recordAssistanceUse')) return { mutate: assistanceMutation }
  if (name.includes('submitCanvasResponse')) return { mutate: stageMutation }
  if (name.includes('recordMeaningfulActivityStarted')) return { mutate: meaningfulStartMutation }
  if (name.includes('reportRenderFailure')) return { mutate: reportRenderFailureMutation }
  return { mutate: vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return { mutate: name.includes('submitResponse') ? submitAction : vi.fn() }
})

const baseCanvas = {
  ownerId: 'owner_1',
  status: 'ready',
  thread: { id: FIXTURE_IDS.threadId, outcome: 'Apply conservation of momentum', intent: 'understand', revision: 2 },
  activity: {
    id: FIXTURE_IDS.activityId,
    status: 'eligible',
    purpose: 'Apply the concept to a new case.',
    reasonCode: 'ready_v2_session',
    planRevision: 1,
    evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1', integrityState: 'accepted', sourceRefs: ['source_1'] },
    primitive: {
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      type: 'cited_explanation',
      action: 'continue',
      testId: 'learn-primitive-cited-explanation',
      props: { heading: 'Momentum', explanation: 'Baseline plain-text explanation.', sourceRefs: ['source_1'] },
    },
    fallback: { testId: 'learn-activity-fallback', title: 'Activity unavailable', body: 'Try later.', primaryAction: { label: 'Continue safely' } },
    requiredAction: { kind: 'continue', label: 'Continue' },
  },
  session: {
    studySessionId: FIXTURE_IDS.studySessionId,
    revision: 2,
    contentRevision: 1,
    planRecordRevision: 5,
    blueprintRecordRevision: 3,
    scheduledStartAt: 0,
    scheduledEndAt: null,
    timezone: 'UTC',
  },
  responsePrompt: 'Baseline plain-text prompt.',
}

const canvasGrant: LearnSessionApplicationGrant = {
  status: 'opened',
  version: LEARN_V2_OPEN_APPLICATION_VERSION,
  policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  studySessionId: FIXTURE_IDS.studySessionId,
  assessmentOpportunityId: 'opp_canvas_d14_01' as never,
  deliveryGrantId: 'exp_canvas_grant_01' as never,
  phase: 'test_open',
  openedAt: 1_800_000_040_000,
  revision: 3,
  priorTeachingExposureIds: [],
  replayed: false,
}

let ReadySessionCanvas: typeof import('~/components/learn-adaptive/ReadySessionCanvas.vue')['default']

beforeAll(async () => {
  ReadySessionCanvas = (await import('~/components/learn-adaptive/ReadySessionCanvas.vue')).default
})

describe('ReadySessionCanvas Phase D approved session flow (D14)', () => {
  let fixtures: ReturnType<typeof buildAllTeachingApiFixtures>

  beforeEach(() => {
    fixtures = buildAllTeachingApiFixtures()
    isOnline.value = true
    startMutation.mockReset().mockResolvedValue({ status: 'in_progress', sessionContentRevision: 1 })
    assistanceMutation.mockReset()
    stageMutation.mockReset()
    meaningfulStartMutation.mockReset()
    reportRenderFailureMutation.mockReset()
    submitAction.mockReset()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('honors direct independent application on Canvas by opening straight on the threshold without fake study steps', async () => {
    const openIndependentApplication = vi.fn().mockResolvedValue(canvasGrant)
    const submitFinalBundle = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: canvasGrant.assessmentOpportunityId },
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      acceptedAt: 1_800_000_050_000,
      revision: 4,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })
    const scoreSubmission = vi.fn().mockResolvedValue({
      status: 'reconciliation_required',
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      reasonCodes: ['provider_outcome_requires_reconciliation'],
    })

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
        flowCommands: { openIndependentApplication, submitFinalBundle, scoreSubmission },
      },
      attachTo: document.body,
    })

    // Opens directly on Canvas threshold: no Study progress bar, no What you studied list, no prompt leakage!
    expect(wrapper.get('[data-testid="learn-session-eyebrow"]').text()).toBe('Void · understand')
    expect(wrapper.find('[data-testid="learn-session-progress"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-session-studied-list"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-session-threshold"]').text()).toContain('Next: a case you haven’t seen')
    expect(wrapper.text()).not.toContain('A 5 kg railcar moving at 4 m/s')
    expect(reportRenderFailureMutation).not.toHaveBeenCalled()

    // Start new case via server command seam
    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(openIndependentApplication).toHaveBeenCalledWith(expect.objectContaining({ flow: 'canvas' }))
    expect(wrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain('A 5 kg railcar moving at 4 m/s')

    // Teach-back is not_applicable on direct Canvas application -> only answer + confidence requested
    expect(wrapper.find('[data-testid="learn-session-teach-back"]').exists()).toBe(false)

    await wrapper.get('[data-testid="learn-session-answer"]').setValue('Velocity is 2.5 m/s and total momentum is conserved.')
    await wrapper.get('[data-testid="learn-session-confidence-5"]').setValue()
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(submitFinalBundle).toHaveBeenCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        target: { assessmentOpportunityId: canvasGrant.assessmentOpportunityId },
        confidence: 5,
      }),
    }))

    // Reconciliation-required state never offers retry or guesses a score
    expect(wrapper.get('[data-testid="learn-session-score-status"]').attributes('data-score-state')).toBe('reconciliation_required')
    expect(wrapper.get('[data-testid="learn-session-score-status"]').text()).toContain('Budds won’t guess')
    expect(wrapper.find('[data-testid="learn-session-retry-score"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('honors Canvas practice activity applicability without imposing fake retrieval or prediction steps', async () => {
    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.beforeResponses,
      },
    })

    expect(wrapper.find('[data-testid="learn-session-stage-retrieval"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-session-stage-prediction"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-session-stage-practice"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-faded-step-cue"]').text()).toContain('1 of 2 steps shown')
    wrapper.unmount()
  })

  it('recovers unfinished case draft on refresh and clears it after server seal', async () => {
    const draftKey = `learn-d14-case:${baseCanvas.ownerId}:${baseCanvas.session.studySessionId}:${canvasGrant.assessmentOpportunityId}`
    sessionStorage.setItem(draftKey, JSON.stringify({
      answer: 'Draft momentum calculation in progress.',
      teachBack: '',
      confidence: 3,
      savedAt: Date.now(),
    }))

    const submitFinalBundle = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: canvasGrant.assessmentOpportunityId },
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      acceptedAt: 1_800_000_050_000,
      revision: 4,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
        initialApplicationGrant: canvasGrant,
        flowCommands: { submitFinalBundle },
      },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="learn-session-draft-restored"]').text()).toContain('Same case, same draft')
    expect((wrapper.get('[data-testid="learn-session-answer"]').element as HTMLTextAreaElement).value).toBe('Draft momentum calculation in progress.')

    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    expect(sessionStorage.getItem(draftKey)).toBeNull()
    wrapper.unmount()
  })

  it('keeps D16/D17 host seams inactive by default and mounts them cleanly on Canvas when activated', async () => {
    const inactive = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
      },
    })
    expect(inactive.find('[data-host-seam="prerequisite-recovery"]').exists()).toBe(false)
    expect(inactive.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    inactive.unmount()

    const FakeReplacement = defineComponent({
      props: { host: { type: String, required: true } },
      setup(props) {
        return () => h('div', { 'data-testid': 'fake-canvas-d17' }, `Deferred on ${props.host}`)
      },
    })
    const withReplacement = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
        replacementRecovery: { active: true, payload: { deferred: true }, component: FakeReplacement },
      },
    })
    expect(withReplacement.get('[data-host-seam="replacement-recovery"]').text()).toContain('Deferred on canvas')
    // Replacement recovery preserves the active Canvas flow underneath!
    expect(withReplacement.get('[data-testid="learn-session-threshold"]').exists()).toBe(true)
    withReplacement.unmount()
  })

  it('keeps exact legacy baseline/v1 Canvas behavior untouched when teachingProjection is legacy_baseline or absent', async () => {
    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.legacyBaseline,
      },
    })
    expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-primitive-cited-explanation-ready"]').text()).toContain('Momentum')
    expect(wrapper.get('[data-testid="learn-canvas-start"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('gates Canvas named-slot seams on active=true, keeps legacy Canvas visible under active replacement recovery, and remounts across activity switches', async () => {
    const inactiveSlots = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
      },
      slots: {
        'prerequisite-recovery': () => h('div', { 'data-testid': 'canvas-slot-d16' }, 'Inactive D16'),
        'replacement-recovery': () => h('div', { 'data-testid': 'canvas-slot-d17' }, 'Inactive D17'),
      },
    })
    expect(inactiveSlots.find('[data-host-seam="prerequisite-recovery"]').exists()).toBe(false)
    expect(inactiveSlots.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(inactiveSlots.get('[data-testid="learn-session-threshold"]').exists()).toBe(true)
    inactiveSlots.unmount()

    const legacyWithReplacement = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.legacyBaseline,
        replacementRecovery: { active: true, payload: {} },
      },
      slots: {
        'replacement-recovery': () => h('div', { 'data-testid': 'canvas-slot-d17-legacy' }, 'Canvas replacement banner'),
      },
    })
    expect(legacyWithReplacement.get('[data-host-seam="replacement-recovery"]').text()).toContain('Canvas replacement banner')
    expect(legacyWithReplacement.get('[data-testid="learn-canvas-start"]').exists()).toBe(true)
    legacyWithReplacement.unmount()

    const prereqCanvas = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.directIndependentApplication,
        prerequisiteRecovery: { active: true, payload: {} },
      },
      slots: {
        'prerequisite-recovery': () => h('div', { 'data-testid': 'canvas-slot-d16-active' }, 'Canvas prereq'),
      },
    })
    const section = prereqCanvas.get('[data-testid="learn-adaptive-canvas"]')
    expect(section.attributes('aria-labelledby')).toBeUndefined()
    expect(section.attributes('aria-label')).toBe('Session recovery')
    prereqCanvas.unmount()

    // Switching activity.id remounts SessionFlowPlayer cleanly
    const practiceWrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.beforeResponses,
      },
    })
    await practiceWrapper.get('[data-testid="learn-session-practice-input"]').setValue('Activity 1 draft')
    await practiceWrapper.setProps({
      canvas: { ...baseCanvas, activity: { ...baseCanvas.activity, id: 'act_canvas_d3_02' } },
    })
    await flushPromises()
    expect((practiceWrapper.get('[data-testid="learn-session-practice-input"]').element as HTMLTextAreaElement).value).toBe('')
    practiceWrapper.unmount()
  })

  it('preserves mounted Canvas player and draft across runtime replacementRecovery toggles (P1-2), resets sessionRevision on session switch (P1-3), and enters case on async initialApplicationGrant arrival (P2-2)', async () => {
    const FakeBanner = defineComponent({
      setup() {
        return () => h('div', { 'data-testid': 'canvas-d17-toggle' }, 'Canvas deferred replacement')
      },
    })

    const toggleWrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: baseCanvas,
        teachingProjection: fixtures.canvas.beforeResponses,
        replacementRecovery: { active: false, payload: {}, component: FakeBanner },
      },
    })
    const flowElBefore = toggleWrapper.get('[data-testid="learn-session-flow"]').element
    await toggleWrapper.get('[data-testid="learn-session-practice-input"]').setValue('Keep Canvas practice draft')

    await toggleWrapper.setProps({
      replacementRecovery: { active: true, payload: {}, component: FakeBanner },
    })
    await flushPromises()
    expect(toggleWrapper.get('[data-host-seam="replacement-recovery"]').text()).toContain('Canvas deferred replacement')
    expect(toggleWrapper.get('[data-testid="learn-session-flow"]').element).toBe(flowElBefore)
    expect((toggleWrapper.get('[data-testid="learn-session-practice-input"]').element as HTMLTextAreaElement).value).toBe('Keep Canvas practice draft')

    await toggleWrapper.setProps({
      replacementRecovery: { active: false, payload: {}, component: FakeBanner },
    })
    await flushPromises()
    expect(toggleWrapper.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(toggleWrapper.get('[data-testid="learn-session-flow"]').element).toBe(flowElBefore)
    toggleWrapper.unmount()

    // P2-2: Async initialApplicationGrant arriving after mount on Canvas threshold enters 'case' automatically
    const asyncGrantWrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: { ...baseCanvas, session: { ...baseCanvas.session, revision: 6 } },
        teachingProjection: fixtures.canvas.directIndependentApplication,
        initialApplicationGrant: null,
      },
    })
    expect(asyncGrantWrapper.get('[data-testid="learn-session-threshold"]').exists()).toBe(true)
    await asyncGrantWrapper.setProps({ initialApplicationGrant: canvasGrant })
    await flushPromises()
    expect(asyncGrantWrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)

    // P1-3: Switching studySessionId resets host sessionRevision cleanly to the new session's revision
    const commitPractice = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: FIXTURE_IDS.practiceSlotId },
      submissionId: FIXTURE_IDS.practiceSubmissionId,
      acceptedAt: 1_800_000_050_000,
      revision: 2,
      phase: 'accepted',
      bodyAvailability: 'available',
    })
    await asyncGrantWrapper.setProps({
      canvas: {
        ...baseCanvas,
        session: { ...baseCanvas.session, studySessionId: 'sess_canvas_new_02', revision: 1 },
      },
      teachingProjection: fixtures.canvas.beforeResponses,
      initialApplicationGrant: null,
      flowCommands: { commitFormativeResponse: commitPractice },
    })
    await flushPromises()
    await asyncGrantWrapper.get('[data-testid="learn-session-practice-input"]').setValue('New session practice response')
    await asyncGrantWrapper.get('[data-testid="learn-session-practice-commit"]').trigger('click')
    await flushPromises()
    expect(commitPractice).toHaveBeenCalledWith(expect.objectContaining({
      response: expect.objectContaining({ expectedRevision: 1 }),
    }))
    asyncGrantWrapper.unmount()
  })

  it('Bug 1b, 3a & 4 (Canvas): auto-starts ready Phase D Canvas session via startStudySession, advances sessionRevision, fetches withheld application prompt with flow canvas, and surfaces withheld worked example option', async () => {
    const baseProj = fixtures.canvas.directIndependentApplication
    if (baseProj.status !== 'available') throw new Error('Expected available canvas projection')

    const remainingSurfaces = baseProj.surfaces.filter(s => s.role !== 'independent_application_prompt' && s.role !== 'worked_example_body')
    const releasedClaimOrders = new Set(remainingSurfaces.flatMap(s => s.claimOrders))
    const d12CanvasProj = {
      ...baseProj,
      surfaces: remainingSurfaces,
      claims: baseProj.claims.filter(c => releasedClaimOrders.has(c.order)),
      withheldSurfaces: [
        ...baseProj.withheldSurfaces.filter(s => s.role !== 'independent_application_prompt' && s.role !== 'worked_example_body'),
        { role: 'independent_application_prompt' as const, releaseBoundary: 'after_practice_response' as const, reasonCode: 'not_delivered' as const },
        { role: 'worked_example_body' as const, releaseBoundary: 'after_prediction_response' as const, reasonCode: 'test_open' as const },
      ],
    }

    const secretCanvasPrompt = 'A 6 kg magnetic sled moving at 3 m/s couples with a 3 kg stationary sled.'
    let canvasCaseOpened = false
    const openIndependentApplication = vi.fn().mockImplementation(async () => {
      canvasCaseOpened = true
      return { ...canvasGrant, revision: 1 }
    })
    const readIndependentApplicationPrompt = vi.fn().mockImplementation(async () => {
      if (!canvasCaseOpened) {
        return { status: 'withheld', reasonCode: 'delivery_grant_required' }
      }
      return {
        status: 'available',
        studySessionId: FIXTURE_IDS.studySessionId,
        assessmentOpportunityId: canvasGrant.assessmentOpportunityId,
        deliveryGrantId: canvasGrant.deliveryGrantId,
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        phase: 'test_open',
        revision: 1,
        caseId: 'case_canvas_b',
        prompt: secretCanvasPrompt,
        promptDigest: 'sha256:canvas_prompt_digest_01',
      }
    })

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: { ...baseCanvas, status: 'ready', session: { ...baseCanvas.session, revision: 2 } },
        teachingProjection: d12CanvasProj,
        flowCommands: { openIndependentApplication, readIndependentApplicationPrompt },
      },
      attachTo: document.body,
    })
    await flushPromises()

    // Bug 4: startStudySession automatically called for ready Phase D Canvas session!
    expect(startMutation).toHaveBeenCalledTimes(1)
    expect(startMutation).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: baseCanvas.session.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
    }))
    // Zero pre-open prompt leakage
    expect(wrapper.text()).not.toContain(secretCanvasPrompt)

    // Opening case uses post-start sessionRevision (3) and canonical case ref, then loads prompt with flow: 'canvas'
    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()

    expect(openIndependentApplication).toHaveBeenCalledWith(expect.objectContaining({
      expectedSessionRevision: 3,
      candidateCaseRef: `case:${baseProj.sessionContentId}:${baseProj.contentRevision}`,
      flow: 'canvas',
    }))
    expect(readIndependentApplicationPrompt).toHaveBeenLastCalledWith({
      studySessionId: FIXTURE_IDS.studySessionId,
      assessmentOpportunityId: canvasGrant.assessmentOpportunityId,
      flow: 'canvas',
    })
    expect(wrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(secretCanvasPrompt)

    // Bug 3a: Help drawer exposes worked example option while withheld with reasonCode: 'test_open'
    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-help-pick-example"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('P3-8 & P3-9 (Canvas): guards startStudySession resolution after unmount and skips readIndependentApplicationPrompt during early Canvas study stages', async () => {
    let resolveDeferredStart!: (value: { sessionContentRevision: number }) => void
    startMutation.mockImplementationOnce(() => new Promise((resolve) => { resolveDeferredStart = resolve }))
    const earlyPromptReader = vi.fn()

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: { ...baseCanvas, status: 'ready', session: { ...baseCanvas.session, revision: 1 } },
        teachingProjection: fixtures.canvas.beforeResponses,
        flowCommands: { readIndependentApplicationPrompt: earlyPromptReader },
      },
      attachTo: document.body,
    })
    expect(startMutation).toHaveBeenCalledTimes(1)
    expect(earlyPromptReader).not.toHaveBeenCalled()

    // Unmount before startStudySession settles -> resolution must no-op cleanly without mutating or throwing
    wrapper.unmount()
    resolveDeferredStart({ sessionContentRevision: 1 })
    await flushPromises()
  })

  it('Stage B P1-3 (Canvas): refuses startStudySession assessment results without setting started or fabricating sessionRevision + 1', async () => {
    startMutation.mockResolvedValueOnce({
      status: 'assessment',
      assessment: { kind: 'blocked', reasonCode: 'check_required' },
      deliveryGrant: null,
    })
    const openIndependentApplication = vi.fn()

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: { ...baseCanvas, status: 'ready', session: { ...baseCanvas.session, revision: 2 } },
        teachingProjection: fixtures.canvas.directIndependentApplication,
        flowCommands: { openIndependentApplication },
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(startMutation).toHaveBeenCalledTimes(1)

    // Clicking Start Case retries startStudySession with the original revision (2, NOT fabricated 3!) and does not open the case while still assessment-blocked
    startMutation.mockResolvedValueOnce({
      status: 'assessment',
      assessment: { kind: 'unprepared', reasonCode: 'check_unprepared' },
      deliveryGrant: null,
    })
    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()

    expect(startMutation).toHaveBeenCalledTimes(2)
    expect(startMutation).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedSessionRevision: 2 }))
    expect(openIndependentApplication).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
