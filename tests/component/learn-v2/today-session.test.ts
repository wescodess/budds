import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'

const capabilities = vi.hoisted(() => ({ responses: true }) as Record<string, boolean>)
vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  Object.assign(capabilities, actual.LEARN_MEASUREMENT_CAPABILITIES)
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: capabilities }
})

const start = vi.fn()
const recordMeaningfulStart = vi.fn()
const assist = vi.fn()
const submit = vi.fn()
const content = ref<any>(null)
const contentError = ref<Error | null>(null)
const isOnline = ref(true)

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: ref(null) }))

mockNuxtImport('useConvexMutation', () => (reference: any) => {
  const name = getFunctionName(reference) ?? ''
  if (name.includes('startStudySession')) return { mutate: start }
  if (name.includes('recordMeaningfulActivityStarted')) return { mutate: recordMeaningfulStart }
  if (name.includes('recordAssistanceUse')) return { mutate: assist }
  return { mutate: vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: any) => ({ mutate: getFunctionName(reference)?.includes('submitMasteryAttempt') ? submit : vi.fn() }))
mockNuxtImport('useConvexQuery', () => (reference: any) => getFunctionName(reference)?.includes('getSessionContent') ? { data: content, error: contentError } : { data: ref(null) })

function ownSessionMount<T extends { unmount: () => void }>(create: (check: () => void) => Promise<T>): Promise<T> {
  let finished = false
  let wrapper: T | undefined
  const check = () => { if (finished) throw new Error('Session fixture finished') }
  const finish = () => { finished = true; wrapper?.unmount(); wrapper = undefined }
  onTestFinished(finish)
  return create(check).then(mounted => {
    if (finished) { mounted.unmount(); check() }
    wrapper = mounted
    return mounted
  })
}

const path = ['~', 'components', 'learn-v2', 'TodaySession.vue'].join('/')

beforeAll(async () => { await import(path) })

const candidate = { studySessionId: 'session_1', sessionRevision: 1, contentRevision: 2, planRecordRevision: 3, blueprintRecordRevision: 4, objectiveTitle: 'Explain gravity', estimatedMinutes: 12, scheduledStartAt: 0, timezone: 'America/Toronto', reason: 'due', progress: { retained: 0, independent: 0, total: 1 } }
const blocks = ['retrieval', 'objective', 'cold_attempt', 'explanation', 'worked_example', 'faded_example', 'independent_application', 'confidence_teach_back'].map((kind, order) => ({ kind, order, content: `${kind} content` }))
const adaptivePresentation = { purpose: 'Read the supported explanation and continue.', reasonCode: 'accepted_evidence_explanation', requiredAction: { kind: 'continue', label: 'Continue' }, composition: { type: 'cited_explanation', testId: 'learn-primitive-cited-explanation', heading: 'Supported concept', explanation: 'The accepted evidence supports this explanation.' } }

describe('LearnV2TodaySession', () => {
  beforeEach(() => {
    start.mockReset().mockResolvedValue({ sessionContentRevision: 2 })
    recordMeaningfulStart.mockReset().mockResolvedValue({ status: 'recorded', replayed: false })
    assist.mockReset().mockResolvedValue({ revision: 3, assistance: { content: 'Server assistance' } })
    submit.mockReset().mockResolvedValue({ status: 'completed', scorePercent: 80, state: 'independent', nextReviewAt: Date.UTC(2026, 8, 24, 13), feedback: { criterionResults: [{ key: 'accuracy', label: 'Accuracy', awarded: true, message: 'Accuracy: criterion met.' }], misconceptionFeedback: [] } })
    content.value = { revision: 2, blocks, adaptivePresentation }
    contentError.value = null
    isOnline.value = true
  })
  function mount(address?: { assessmentOpportunityId?: string }) {
    return ownSessionMount(async check => {
      const Comp = await import(path)
      check()
      return mountSuspended(Comp.default, { props: { candidate: { ...candidate, ...address } }, route: '/login' })
    })
  }
  async function startSession(wrapper: any) { await wrapper.find('[data-testid="learn-v2-start"]').trigger('click'); await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1)) }
  async function reachConfidence(wrapper: any) {
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your faded-practice response"]').setValue('faded response')
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your transfer response"]').setValue('transfer answer')
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
  }

  it('offers exactly one initial primary Start action', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('button').filter((button: any) => button.text() === 'Start')).toHaveLength(1)
    expect(wrapper.find('[data-testid="learn-v2-phase-retrieval"]').exists()).toBe(false)
  })
  it('keeps the learner oriented with a quiet session path, evidence context, and a safe leave intent', async () => {
    const wrapper = await mount()
    expect(wrapper.get('[data-testid="learn-v2-session-path"]').attributes('aria-label')).toContain('Session progress')
    expect(wrapper.get('[data-testid="learn-v2-evidence-context"]').text()).toContain('evidence')
    expect(wrapper.get('[data-testid="learn-v2-session-reason"]').text()).toContain(candidate.reason)
    await wrapper.get('[data-testid="learn-v2-leave"]').trigger('click')
    expect(wrapper.emitted('leave')).toHaveLength(1)

    await startSession(wrapper)
    expect(wrapper.get('[data-testid="learn-v2-current-stage"]').text()).toContain('Retrieve')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-v2-assistance-consequence"]').text()).toContain('guided')
  })
  it('names the Leave button by its visible text and gives it and each disclosure summary the 44px action height', async () => {
    const wrapper = await mount()
    const leave = wrapper.get('[data-testid="learn-v2-leave"]')
    expect(leave.attributes('aria-label')).toBeUndefined()
    expect(leave.attributes('aria-labelledby')).toBeUndefined()
    const labels = leave.findAll('span').map((span: any) => ({ text: span.text(), classes: span.classes() }))
    expect(labels).toEqual([
      { text: 'Back to workspace', classes: ['hidden', 'sm:inline'] },
      { text: 'Leave', classes: ['sm:hidden'] },
    ])
    expect(leave.get('svg').attributes('aria-hidden')).toBe('true')
    expect(leave.classes()).toContain('min-h-11')
    for (const id of ['learn-v2-evidence-context', 'learn-v2-accessibility-preferences']) {
      expect(wrapper.get(`[data-testid="${id}"] summary`).classes()).toContain('min-h-11')
    }
  })

  it('draws the Leave and disclosure focus rings with the Learn focus token', async () => {
    const wrapper = await mount()
    for (const selector of ['[data-testid="learn-v2-leave"]', '[data-testid="learn-v2-evidence-context"] summary', '[data-testid="learn-v2-accessibility-preferences"] summary']) {
      const classes = wrapper.get(selector).classes()
      expect(classes, selector).toContain('focus-visible:ring-[var(--learn-focus-ring)]')
      expect(classes, selector).not.toContain('focus-visible:ring-ring')
    }
  })
  it('acknowledges first value only after supported content is rendered', async () => {
    content.value = null
    const wrapper = await mount(); await startSession(wrapper)
    expect(recordMeaningfulStart).not.toHaveBeenCalled()
    content.value = { revision: 2, blocks, adaptivePresentation }
    await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content'))
    expect(wrapper.get('[data-testid="learn-v2-adaptive-context"]').text()).toContain(adaptivePresentation.purpose)
    expect(wrapper.get('[data-testid="learn-v2-adaptive-context"]').text()).toContain('accepted evidence explanation')
    expect(wrapper.get('[data-testid="learn-primitive-cited-explanation"]').text()).toContain(adaptivePresentation.composition.explanation)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(1))
    expect(recordMeaningfulStart).toHaveBeenCalledWith({ studySessionId: candidate.studySessionId, expectedContentRevision: 2 })
  })
  it('retries a transient render acknowledgement without blocking learning', async () => {
    for (let attempt = 0; attempt < 5; attempt++) recordMeaningfulStart.mockRejectedValueOnce(new Error('temporary network failure'))
    recordMeaningfulStart.mockResolvedValueOnce({ status: 'recorded', replayed: false })
    const wrapper = await mount(); await startSession(wrapper)
    expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content')
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(6), { timeout: 2_000 })
  })
  it('backs off persistent acknowledgement failures', async () => {
    recordMeaningfulStart.mockRejectedValue(new Error('temporary network failure'))
    const transient = await mount(); await startSession(transient)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(5), { timeout: 1_000 })
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(recordMeaningfulStart).toHaveBeenCalledTimes(5)
  })
  it('stops acknowledgement retries on terminal authority errors', async () => {
    recordMeaningfulStart.mockRejectedValue(new Error('Adaptive activity is not ready'))
    const terminal = await mount(); await startSession(terminal)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(recordMeaningfulStart).toHaveBeenCalledTimes(1)
  })
  it('retries after progression and submit remove the original operable control', async () => {
    let rejectFirst!: (cause: Error) => void
    recordMeaningfulStart.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject })).mockResolvedValueOnce({ status: 'recorded', replayed: false })
    const wrapper = await mount(); await startSession(wrapper)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(1))
    await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach')
    await wrapper.find('input[value="4"]').setValue()
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-feedback"]').exists()).toBe(true))
    rejectFirst(new Error('late acknowledgement response'))
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(2))
  })
  it('retries render acknowledgement with the authoritative revision after assistance wins the race', async () => {
    let rejectFirst!: (cause: Error) => void
    recordMeaningfulStart.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject })).mockResolvedValueOnce({ status: 'recorded', replayed: false })
    const wrapper = await mount(); await startSession(wrapper)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(1))
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('[data-testid="learn-v2-reveal"]').trigger('click')
    await vi.waitFor(() => expect(assist).toHaveBeenCalledTimes(1))
    rejectFirst(new Error('session revision conflict'))
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(2))
    expect(recordMeaningfulStart).toHaveBeenLastCalledWith({ studySessionId: candidate.studySessionId, expectedContentRevision: 2 })
  })
  it('applies motion, contrast, and untimed-session preferences to rendering', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('12 minutes')
    await wrapper.get('[data-testid="learn-v2-reduce-motion"]').setValue(true)
    await wrapper.get('[data-testid="learn-v2-enhanced-contrast"]').setValue(true)
    await wrapper.get('[data-testid="learn-v2-hide-time"]').setValue(true)
    const session = wrapper.get('[data-testid="learn-v2-session"]')
    expect(session.classes()).toContain('learn-v2-reduced-motion')
    expect(session.classes()).toContain('learn-v2-enhanced-contrast')
    expect(wrapper.text()).not.toContain('12 minutes')
  })
  it('keeps server-scored sessions unavailable offline without queuing an attempt', async () => {
    isOnline.value = false
    const wrapper = await mount()
    const startButton = wrapper.find('[data-testid="learn-v2-start"]')
    expect((startButton.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="learn-v2-offline-notice"]').text()).toContain('Server-scored sessions require a connection')
    await startButton.trigger('click')
    expect(start).not.toHaveBeenCalled()
  })
  it('progressively discloses the canonical phase order after start', async () => {
    const wrapper = await mount(); await startSession(wrapper)
    for (const phase of ['retrieval', 'prediction', 'teaching', 'fading', 'transfer', 'confidence']) {
      expect(wrapper.find(`[data-testid="learn-v2-phase-${phase}"]`).exists()).toBe(true)
      if (phase === 'prediction') await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
      if (phase === 'fading') await wrapper.find('textarea[aria-label="Your faded-practice response"]').setValue('practice')
      if (phase === 'transfer') await wrapper.find('textarea[aria-label="Your transfer response"]').setValue('transfer')
      if (phase !== 'confidence') await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    }
  })
  it('requires prediction, response, and confidence before progressing or submitting', async () => {
    const wrapper = await mount(); await startSession(wrapper)
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    expect((wrapper.find('[data-testid="learn-v2-continue"]').element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('guess'); await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click'); await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    expect((wrapper.find('[data-testid="learn-v2-continue"]').element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('textarea[aria-label="Your faded-practice response"]').setValue('practice'); await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    expect((wrapper.find('[data-testid="learn-v2-continue"]').element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('textarea[aria-label="Your transfer response"]').setValue('transfer'); await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    expect((wrapper.find('[data-testid="learn-v2-submit"]').element as HTMLButtonElement).disabled).toBe(true)
  })
  it.each(['ordinary session', 'granted check', 'advertised check'] as const)('obtains reveal and hint for a %s using returned revisions and binding', async mode => {
    const address = mode === 'ordinary session' ? {} : { assessmentOpportunityId: 'opportunity_1' }
    if (mode === 'granted check') start.mockResolvedValueOnce({ status: 'assessment', sessionContentRevision: 2, deliveryGrant: { status: 'granted', ...address } })
    const advertised = mode === 'advertised check' ? address : {}
    const wrapper = await mount(advertised); await startSession(wrapper)
    expect(start).toHaveBeenCalledWith({ studySessionId: candidate.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 2,
      idempotencyKey: expect.any(String), ...advertised })
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click'); await wrapper.find('textarea[aria-label="Your prediction"]').setValue('guess'); await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('[data-testid="learn-v2-reveal"]').trigger('click')
    await vi.waitFor(() => expect(assist).toHaveBeenCalledWith({ studySessionId: candidate.studySessionId, kind: 'answer_reveal', expectedSessionRevision: 2, ...address }))
    await wrapper.find('[data-testid="learn-v2-continue"]').trigger('click'); await wrapper.find('[data-testid="learn-v2-hint"]').trigger('click')
    await vi.waitFor(() => expect(assist).toHaveBeenLastCalledWith({ studySessionId: candidate.studySessionId, kind: 'substantive_hint', expectedSessionRevision: 3, ...address }))
  })
  it('guards duplicate starts and submits while requests are pending', async () => {
    let resolve!: (value: any) => void; start.mockImplementation(() => new Promise(r => { resolve = r }))
    const wrapper = await mount(); const button = wrapper.find('[data-testid="learn-v2-start"]'); await button.trigger('click'); await button.trigger('click'); expect(start).toHaveBeenCalledTimes(1); resolve({ sessionContentRevision: 2 })
  })
  it('renders pending scoring and retries with the same request key', async () => {
    submit.mockResolvedValueOnce({ status: 'in_progress', replayed: false }).mockResolvedValueOnce({ status: 'completed', scorePercent: 80, state: 'independent' })
    const wrapper = await mount(); await startSession(wrapper); await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach'); await wrapper.find('input[value="4"]').setValue(); await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-score-pending"]').exists()).toBe(true)); const first = submit.mock.calls[0]![0].idempotencyKey
    isOnline.value = false; await wrapper.vm.$nextTick()
    expect((wrapper.find('[data-testid="learn-v2-score-retry"]').element as HTMLButtonElement).disabled).toBe(true)
    isOnline.value = true; await wrapper.vm.$nextTick(); await wrapper.find('[data-testid="learn-v2-score-retry"]').trigger('click')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2)); expect(submit.mock.calls[1]![0].idempotencyKey).toBe(first)
  })
  it('retries an incomplete verification with the same request, then reports a retryable error without feedback', async () => {
    const incomplete = { status: 'blocked', code: 'verification_incomplete', message: 'The response could not be accepted.', retryable: true }
    submit.mockReset().mockResolvedValueOnce(incomplete).mockResolvedValueOnce(incomplete).mockResolvedValueOnce(incomplete).mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce({ status: 'completed', scorePercent: 80, state: 'independent' })
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await startSession(wrapper); await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach'); await wrapper.find('input[value="4"]').setValue()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(submit).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(500 + 1_500 + 4_000)
      expect(submit).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(submit).toHaveBeenCalledTimes(4)
    }
    finally { vi.useRealTimers() }
    expect(new Set(submit.mock.calls.map(([args]) => JSON.stringify(args))).size).toBe(1)
    expect(wrapper.get('[data-testid="learn-v2-error"]').text()).toBe('Could not submit your response. Try again.')
    expect(wrapper.get('[data-testid="learn-v2-error"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-testid="learn-v2-feedback"]').exists()).toBe(false)
    expect(wrapper.emitted('completed')).toBeUndefined()
    expect(wrapper.text()).not.toContain('Score:')
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Score: 80%'))
    expect(submit.mock.calls[4]![0]).toEqual(submit.mock.calls[0]![0])
  })
  async function reachSubmit(wrapper: any, value = '4') {
    await startSession(wrapper); await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach'); await wrapper.find(`input[value="${value}"]`).setValue()
  }
  async function exhaustIncomplete(wrapper: any) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
      await vi.advanceTimersByTimeAsync(500 + 1_500 + 4_000)
    }
    finally { vi.useRealTimers() }
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-error"]').exists()).toBe(true))
  }
  const incompleteResult = { status: 'blocked', code: 'verification_incomplete', message: 'The response could not be accepted.', retryable: true }
  it.each([
    ['non-retryable blocked', { status: 'blocked', code: 'adaptive_gate_unavailable', message: 'Adaptive scoring is unavailable.', retryable: false }, true],
    ['denied', { status: 'denied', code: 'adaptive_activity_authority_unavailable', message: 'Adaptive scoring is unavailable.', retryable: false }, true],
    ['invalid', { status: 'invalid', code: 'unavailable', message: 'The response could not be accepted.', retryable: false }, true],
    ['retryable blocked', { status: 'blocked', code: 'adaptive_concurrency_cap', message: 'Adaptive scoring is unavailable.', retryable: true }, false],
  ] as const)('keeps a result that is %s out of feedback and offers a retry', async (_name, outcome, rotates) => {
    submit.mockReset().mockResolvedValueOnce(outcome).mockResolvedValueOnce({ status: 'completed', scorePercent: 80, state: 'independent' })
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await reachSubmit(wrapper)
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-error"]').exists()).toBe(true))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-v2-error"]').text()).toBe('Could not submit your response. Try again.')
    expect(wrapper.get('[data-testid="learn-v2-error"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-testid="learn-v2-feedback"]').exists()).toBe(false)
    expect(wrapper.emitted('completed')).toBeUndefined()
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
    expect(submit.mock.calls[1]![0].idempotencyKey === submit.mock.calls[0]![0].idempotencyKey).toBe(!rotates)
    await vi.waitFor(() => expect(wrapper.text()).toContain('Score: 80%'))
    expect(wrapper.emitted('completed')).toHaveLength(1)
  })
  it.each([
    ['scoring_pending', false], ['retryable_failure', true], ['reconciliation_required', false], ['invalid', false], ['disabled', false], ['unavailable', false],
    ['provider_outcome_requires_reconciliation', false],
  ] as const)('keeps the key and offers Retry scoring when a saved response returns blocked %s', async (code, retryable) => {
    submit.mockReset().mockResolvedValueOnce({ status: 'blocked', code, message: 'Scoring is pending.', retryable })
      .mockResolvedValueOnce({ status: 'completed', scorePercent: 80, state: 'independent' })
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await reachSubmit(wrapper)
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-score-pending"]').exists()).toBe(true))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="learn-v2-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-feedback"]').exists()).toBe(false)
    expect(wrapper.emitted('completed')).toBeUndefined()
    await wrapper.find('[data-testid="learn-v2-score-retry"]').trigger('click')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
    expect(submit.mock.calls[1]![0]).toEqual(submit.mock.calls[0]![0])
    await vi.waitFor(() => expect(wrapper.text()).toContain('Score: 80%'))
    expect(wrapper.emitted('completed')).toHaveLength(1)
  })
  it('rotates the request key when confidence changes after incomplete-verification retries run out', async () => {
    submit.mockReset().mockResolvedValueOnce(incompleteResult).mockResolvedValueOnce(incompleteResult).mockResolvedValueOnce(incompleteResult).mockResolvedValueOnce(incompleteResult)
      .mockResolvedValueOnce({ status: 'completed', scorePercent: 80, state: 'independent' })
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await reachSubmit(wrapper)
    await exhaustIncomplete(wrapper)
    expect(submit).toHaveBeenCalledTimes(4)
    await wrapper.find('input[value="2"]').setValue()
    await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(5))
    expect(submit.mock.calls[4]![0]).toMatchObject({ confidence: 2 })
    expect(submit.mock.calls[4]![0].idempotencyKey).not.toBe(submit.mock.calls[0]![0].idempotencyKey)
  })
  it('cancels an incomplete-verification backoff when the session changes', async () => {
    submit.mockReset().mockResolvedValue(incompleteResult)
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await reachSubmit(wrapper)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(submit).toHaveBeenCalledTimes(1)
      await wrapper.setProps({ candidate: { ...candidate, assessmentOpportunityId: 'opportunity_1', studySessionId: 'session_2' } })
      await vi.advanceTimersByTimeAsync(60_000)
    }
    finally { vi.useRealTimers() }
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="learn-v2-error"]').exists()).toBe(false)
  })
  it('cancels an incomplete-verification backoff on unmount', async () => {
    submit.mockReset().mockResolvedValue({ status: 'blocked', code: 'verification_incomplete', message: 'The response could not be accepted.', retryable: true })
    const wrapper = await mount({ assessmentOpportunityId: 'opportunity_1' }); await startSession(wrapper); await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach'); await wrapper.find('input[value="4"]').setValue()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      wrapper.unmount()
      await vi.advanceTimersByTimeAsync(60_000)
    }
    finally { vi.useRealTimers() }
    expect(submit).toHaveBeenCalledTimes(1)
  })
  it('announces and displays server feedback and next review without rendering rubric criterionResults (#833)', async () => {
    submit.mockReset().mockResolvedValue({
      status: 'completed',
      scorePercent: 80,
      state: 'independent',
      nextReviewAt: Date.UTC(2026, 8, 24, 13),
      feedback: {
        criterionResults: [
          { key: 'accuracy', label: 'Accuracy rubric description', awarded: true, message: 'Accuracy rubric description: criterion met.' },
          { key: 'edge', label: 'Hidden boundary criterion', awarded: false, message: 'Hidden boundary criterion: not yet demonstrated.' },
        ],
        misconceptionFeedback: [
          { tag: 'missing_required_step', message: 'A required step is missing from the explanation.' },
        ],
      },
    })
    const wrapper = await mount(); await startSession(wrapper); await reachConfidence(wrapper)
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach'); await wrapper.find('input[value="5"]').setValue(); await wrapper.find('[data-testid="learn-v2-submit"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Score: 80%'))
    const feedbackPanel = wrapper.get('[data-testid="learn-v2-feedback"]')
    const feedbackText = feedbackPanel.text()
    expect(feedbackText).toContain('Score: 80%')
    expect(feedbackText).toContain('independent')
    expect(feedbackText).toContain('A required step is missing from the explanation.')
    expect(feedbackText).not.toContain('Accuracy rubric description')
    expect(feedbackText).not.toContain('Hidden boundary criterion')
    expect(feedbackText).not.toContain('criterion met')
    expect(feedbackText).not.toContain('not yet')
    const reflectionCaption = feedbackPanel.get('p')
    expect(reflectionCaption.text()).toBe('Session reflection')
    expect(reflectionCaption.classes()).toContain('text-muted-foreground')
    expect(reflectionCaption.classes()).not.toContain('text-primary')
    const misconceptionList = feedbackPanel.get('ul')
    expect(misconceptionList.classes()).toContain('text-foreground')
    expect(misconceptionList.classes()).not.toContain('text-amber-100')
    const nextReviewButton = feedbackPanel.get('[data-testid="learn-v2-next-review"]')
    expect(nextReviewButton.classes()).toContain('focus-visible:ring-[var(--learn-focus-ring)]')
    expect(nextReviewButton.classes()).not.toContain('focus-visible:ring-ring')
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ response: 'transfer answer' }))
    expect(wrapper.find('[data-testid="learn-v2-live"]').attributes('aria-live')).toBe('polite')
    await nextReviewButton.trigger('click')
    expect(wrapper.find('[data-testid="learn-v2-next-review-panel"]').text()).not.toContain('No further review')
  })

  it('matches dev while responses are off: a stale query error never hides content that later arrives', async () => {
    capabilities.responses = false
    try {
      content.value = null
      contentError.value = new Error('SSR query failed')
      const wrapper = await mount(); await startSession(wrapper)
      expect(wrapper.text()).toContain('Preparing the supported material')
      content.value = { revision: 2, blocks, adaptivePresentation }
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content'))
      expect(contentError.value).not.toBeNull()
      expect(wrapper.find('[data-testid="learn-v2-content-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-content-paused"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-v2-continue"]').attributes('disabled')).toBeUndefined()
    }
    finally {
      capabilities.responses = true
    }
  })

  it('ignores denial-shaped errors while responses are off', async () => {
    capabilities.responses = false
    try {
      content.value = { revision: 2, blocks, adaptivePresentation }
      contentError.value = Object.assign(new Error('denied'), { data: { admission: { status: 'denied', reasonCode: 'test_open' } } })
      const wrapper = await mount(); await startSession(wrapper)
      expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content')
      expect(wrapper.find('[data-testid="learn-v2-content-paused"]').exists()).toBe(false)
    }
    finally {
      capabilities.responses = true
    }
  })

  it('fixture teardown prevents a prior retry from reaching the next mock', async () => {
    let release!: () => void
    recordMeaningfulStart.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      release = () => reject(new Error('late fixture acknowledgement'))
    }))
    onTestFinished(async () => {
      recordMeaningfulStart.mockReset().mockResolvedValue({ status: 'recorded', replayed: false })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        release()
        await vi.advanceTimersByTimeAsync(75)
        expect(recordMeaningfulStart).not.toHaveBeenCalled()
      }
      finally {
        vi.useRealTimers()
      }
    })
    const wrapper = await mount()
    await startSession(wrapper)
    await vi.waitFor(() => expect(recordMeaningfulStart).toHaveBeenCalledTimes(1))
  })

  it('surfaces a structured TeachingMutationDenied refusal without revealing assistance or advancing revision', async () => {
    assist.mockResolvedValueOnce({
      admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'test_open' },
      value: null,
    })
    const wrapper = await mount()
    await startSession(wrapper)
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-hint"]').trigger('click')
    await vi.waitFor(() => expect(assist).toHaveBeenCalledTimes(1))
    expect(wrapper.get('[role="alert"]').text()).toContain('This is paused while you have a check open. Finish the check, then come back.')
    expect(wrapper.find('[data-testid="learn-v2-hint-content"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Server assistance')
    // Retry still sends the un-advanced revision (2, set by startStudySession).
    await wrapper.get('[data-testid="learn-v2-hint"]').trigger('click')
    await vi.waitFor(() => expect(assist).toHaveBeenCalledTimes(2))
    expect(assist).toHaveBeenLastCalledWith(expect.objectContaining({ expectedSessionRevision: 2 }))
  })

})


describe('Session fixture ownership', () => {
  it('unmounts a late predecessor without continuing into the successor', () => {
    const nextTestWork = vi.fn()
    let release!: (wrapper: { unmount: () => void }) => void
    const pending = new Promise<{ unmount: () => void }>(resolve => { release = resolve })
    onTestFinished(async () => {
      const unmount = vi.fn()
      release({ unmount })
      await expect(result).rejects.toEqual(new Error('Session fixture finished'))
      expect(unmount).toHaveBeenCalledTimes(1)
      expect(nextTestWork).not.toHaveBeenCalled()
    })
    const result = ownSessionMount(() => pending).then(nextTestWork)
  })
})
