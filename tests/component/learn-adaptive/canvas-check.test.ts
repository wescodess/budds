import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { getFunctionName } from 'convex/server'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, learnAcceptResponseRequestSchema, learnResponseIdempotencyKeySchema, learnResponseReceiptSchema } from '~~/shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, LEARN_V2_POST_SEAL_TEACHING_VERSION, learnAttemptHistorySchema, learnAuthorizePracticeAssistanceSchema, learnDeliveredAssessmentSchema, learnPostSealPracticeSchema, learnPostSealTeachingReferenceSchema, learnPostSealTeachingSchema, learnPracticeAssistanceAuthorizationSchema } from '~~/shared/learn-v2-assessment-disclosure'
import type { LearnAssessmentPhase } from '~~/shared/learn-v2-delayed-check'
import { LEARN_V2_PUBLIC_API_VERSION } from '~~/convex/lib/learnV2PublicContract'
import { serverAssessmentCanvas, serverCheckReceipt, serverSavedCheckCanvas } from '../support/canvas-check-projection'
import { adaptiveRecoveryCopy } from '~~/shared/learn-adaptive-recovery'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})

const assessmentData = shallowRef<unknown>(null)
const deliveryData = shallowRef<unknown>(null)
const workData = shallowRef<unknown>(null)
const resultData = shallowRef<Record<string, unknown> | null>(null)
const teachingData = shallowRef<unknown>(null)
const practiceWorkData = shallowRef<unknown>(null)
const subscriptions = vi.fn()
const isOnline = ref(true)
const attach = vi.fn()
const accept = vi.fn()
const acceptPractice = vi.fn()
const score = vi.fn()
const authorizePractice = vi.fn()
const openPracticeCommand = vi.fn()
const publishFeedbackCommand = vi.fn()
const recordAssistance = vi.fn()
const todayCommands = vi.fn()
const TODAY_ENDPOINTS = /:(getAssessmentState|getAssessment|grantAssessmentDelivery|acceptMasterySubmission|scoreMasterySubmission|authorizeAssistance|submitMasteryAttempt)$/

const oneShotQuery = vi.fn()
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvex', () => () => ({ query: oneShotQuery, mutation: vi.fn(), onUpdate: vi.fn(() => () => {}) }))
mockNuxtImport('useConvexQuery', () => (reference: never, args: unknown) => {
  const name = getFunctionName(reference) ?? ''
  subscriptions(name, args)
  return { data: name.includes('getPostSealTeaching') ? teachingData : name.includes('getResponseState') ? ((args as { target?: { responseSlotId?: string } } | undefined)?.target?.responseSlotId ? practiceWorkData : workData) : ref(null), pending: ref(false) }
})
mockNuxtImport('useConvexMutation', () => (reference: never) => {
  const name = getFunctionName(reference) ?? ''
  if (TODAY_ENDPOINTS.test(name)) return { mutate: todayCommands }
  return { mutate: name.includes('learnAdaptiveCanvas:attachReadySession') ? attach : name.includes('learnV2PostSealTeaching:openPractice') ? openPracticeCommand : name.includes('learnV2PostSealTeaching:publishFeedback') ? publishFeedbackCommand : name.includes('learnAdaptiveCanvas:submitCanvasResponse') ? accept : name.includes('acceptResponse') ? acceptPractice : name.includes('authorizePracticeAssistance') ? authorizePractice : name.includes('recordAssistanceUse') ? recordAssistance : vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: never) => {
  const name = getFunctionName(reference) ?? ''
  if (TODAY_ENDPOINTS.test(name)) return { mutate: todayCommands }
  return { mutate: name === 'learnAdaptive:submitResponse' ? score : vi.fn() }
})

const OPPORTUNITY = 'opportunity_1'
const SUBMISSION = 'submission_1'
const DRAFT_KEY = `learn-response:owner_1:thread_1:check:${OPPORTUNITY}`
const ANSWER = 'Enzyme B loses its shape at 85°C so the substrate no longer fits.'
const SCORE_CANARY = 73

type LiveAssessment = { phase: LearnAssessmentPhase, submissionId: string | null, revision: number, awaitingStart?: boolean }
const assessment = (phase: LearnAssessmentPhase, submissionId: string | null, revision: number, extra: { awaitingStart?: boolean } = {}): LiveAssessment => ({ phase, submissionId, revision, ...extra })
const ready = () => assessment('ready', null, 1, { awaitingStart: true })
const open = () => assessment('test_open', null, 2)
const sealed = (phase: LearnAssessmentPhase = 'scoring_pending') => assessment(phase, SUBMISSION, 3)
const scored = (phase: 'scored_pass' | 'scored_fail') => assessment(phase, SUBMISSION, 4)

const delivered = (overrides: Record<string, unknown> = {}) => learnDeliveredAssessmentSchema.parse({
  status: 'delivered', version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, assessmentOpportunityId: OPPORTUNITY, deliveryGrantId: 'grant_1',
  identity: { kind: 'measurement', itemId: 'item_1', itemRevision: 1, promptDigest: 'a'.repeat(64) }, phase: 'test_open',
  prompt: 'Explain why both results make sense.', declaredStimulus: 'Two enzymes are tested at 40°C and at 85°C.', instructions: 'Answer in your own words.',
  responseSpec: { kind: 'bounded_rubric', version: 'learn-v2.response-format.v1', maxCodeUnits: 12000 }, ...overrides,
})

const assistanceSnapshot = { policyVersion: 'learn-v2.assistance.session-wide.v1', state: 'unassisted', assistanceRevision: 0, substantiveHintUsedAt: null, answerRevealedAt: null, priorExposure: 'prospectively_unexposed', outsideHelp: 'unknown', pasteObserved: 'unknown', focusLossObserved: 'unknown', instrumentationVersion: 'learn-v2.instrumentation.unknown.v1', instrumentationProvenance: 'test' }
const validSnapshot = { policyVersion: 'learn-v2.assessment-validity.v1', status: 'valid', measurementEligible: true, masteryEligible: true, exclusionReasons: [] }

function workState(input: { body?: unknown, validity?: unknown, eligibility?: string } = {}) {
  const work = learnAttemptHistorySchema.parse({
    version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, submissionId: SUBMISSION, acceptedAt: 1_800_000_000_000, confidence: 4,
    assistanceSnapshot, validitySnapshot: input.validity ?? validSnapshot, currentEligibility: input.eligibility ?? 'eligible',
    body: input.body ?? { bodyAvailability: 'available', payload: { kind: 'text', text: ANSWER } },
    result: null,
  })
  return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'available', target: { assessmentOpportunityId: OPPORTUNITY }, revision: 3, state: 'accepted', work }
}
const result = (feedbackCodes: string[]) => ({ attemptId: 'attempt_1', scorePercent: SCORE_CANARY, thresholdPercent: 80, scoreCommittedAt: 1_800_000_100_000, feedbackCodes })

const acceptedReceipt = () => learnResponseReceiptSchema.parse({ kind: 'accepted', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, target: { assessmentOpportunityId: OPPORTUNITY }, submissionId: SUBMISSION, acceptedAt: 1_800_000_000_000, revision: 3, phase: 'submitted_sealed', bodyAvailability: 'available' })
const rejectedReceipt = (reasonCode: string) => learnResponseReceiptSchema.parse({ kind: 'rejected', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode })

const practice = { responseSlotId: 'slot_1', revision: 1, tier: 'T2' as const, prompt: 'Cod digestive enzymes work well at 4°C.' }
const feedback = { tier: 'T0' as const, text: 'You explained both results.', citations: [{ sourceRef: 'source_1', label: 'Biology notes' }] }
const lesson = { tier: 'T1' as const, paragraphs: ['Every enzyme has a range.'], citations: [{ sourceRef: 'source_1', label: 'Biology notes' }] }
const HINT = 'Think about habitat.'
const WORKED = 'Compare to a hot spring.'
const helpOpen = { remaining: 8, hint: { status: 'available' }, worked_example: { status: 'available' } }
function availabilityFor(input: { feedback?: unknown, lesson?: unknown, practice?: unknown }) {
  const practiceOn = input.practice !== null
  return { feedback: input.feedback ? 'available' : 'unavailable', practice: { status: practiceOn ? 'available' : 'not_opened' }, help: practiceOn ? helpOpen : null }
}
const teachingAvailable = (overrides: Record<string, unknown> = {}) => {
  const value = { feedback, lesson, practice, ...overrides }
  return learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY, availability: availabilityFor(value), ...value })
}
const unavailableTeaching = (reasonCode: string) => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode })
const teachingUnavailable = (reasonCode: string) => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode })
const helpAuthorized = (kind: 'hint' | 'worked_example', text: string, revision = 1, workedTier: 'T0' | 'T2' = 'T2') => learnPracticeAssistanceAuthorizationSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'authorized', assessmentOpportunityId: OPPORTUNITY, target: { responseSlotId: 'slot_1' }, revision, authorizationId: 'exposure_1', deliveredAt: 1_800_000_200_000, content: kind === 'hint' ? { kind, tier: 'T0', text } : { kind, tier: workedTier, text } })
const helpDenied = (reasonCode: string) => learnPracticeAssistanceAuthorizationSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'denied', reasonCode })
const canvas = (overrides: Record<string, unknown> = {}) => ({ ...serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'test_open' }), ...overrides })
type WorkFixture = { status: string, work: { body: { bodyAvailability: string, payload?: { kind: string, text?: string } }, currentEligibility: string } | null }

function liveProjection(): Record<string, unknown> {
  const state = assessmentData.value as LiveAssessment | null
  if (!state) return serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'test_open', delivered: false })
  const fixture = workData.value as WorkFixture | null
  const work = fixture?.status === 'available' ? fixture.work : null
  const answer = work?.body.bodyAvailability === 'available' && work.body.payload?.kind === 'text' ? work.body.payload.text ?? null : null
  if (resultData.value && (state.phase === 'scored_pass' || state.phase === 'scored_fail')) {
    return serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: state.phase, receipt: serverCheckReceipt({ reference: 'check_ref_1', state: 'result_ready',
      submissionId: state.submissionId ?? SUBMISSION, answer, confidence: 4, result: resultData.value, postSealOpportunityId: OPPORTUNITY, purpose: 'measurement_cold' }) })
  }
  const delivery = deliveryData.value as { status?: string, prompt?: string, declaredStimulus?: string, responseSpec?: { kind: string } } | null
  const awaitingStart = state.phase === 'ready' && state.awaitingStart === true
  const deliveredCheck = state.phase === 'test_open' ? delivery?.status === 'delivered' && delivery.responseSpec?.kind === 'bounded_rubric' : state.phase !== 'ready'
  return serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: state.phase, revision: state.revision, submissionId: state.submissionId,
    awaitingStart, delivered: deliveredCheck, prompt: delivery?.status === 'delivered' ? delivery.prompt : undefined, stimulus: delivery?.status === 'delivered' ? delivery.declaredStimulus : undefined,
    bodyAvailability: work?.body.bodyAvailability === 'available' ? 'available' : 'unavailable', currentEligibility: work?.currentEligibility ?? 'unknown' })
}

beforeAll(async () => {
  await import('~/components/learn-adaptive/ReadySessionCanvas.vue')
})

const wrappers: VueWrapper[] = []
const followers = new Set<VueWrapper>()
watch([assessmentData, deliveryData, workData, resultData], () => {
  for (const wrapper of followers) void wrapper.setProps({ canvas: liveProjection() } as never)
}, { flush: 'sync' })
async function mountCheck(props: Record<string, unknown> = {}) {
  const Comp = await import('~/components/learn-adaptive/ReadySessionCanvas.vue')
  const wrapper = await mountSuspended(Comp.default, { props: { canvas: liveProjection(), ...props } as never, attachTo: document.body })
  wrappers.push(wrapper)
  if (!('canvas' in props)) followers.add(wrapper)
  await nextTick()
  return wrapper
}
const receiptKind = (wrapper: VueWrapper) => wrapper.find('[data-testid="learn-canvas-check-receipt"]').attributes('data-receipt')

async function fillAnswer(wrapper: VueWrapper, text = ANSWER) {
  await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue(text)
  await wrapper.get('[data-testid="learn-canvas-check-confidence-3"]').setValue()
}
function acceptArgs(call = 0) { return accept.mock.calls[call]![0] as { threadId: string, activityId: string, studySessionId: string, expectedSessionRevision: number, expectedRevision: number, response: string, confidence: number, idempotencyKey: string } }

function expectNeutralUnavailableCard(wrapper: VueWrapper) {
  const card = wrapper.get('[data-testid="learn-canvas-check-unavailable"]')
  expect(card.get('h2').text()).toBe('Your check isn’t ready yet')
  expect(card.get('p').text()).toBe('This check isn’t available right now. Keep studying as usual.')
  expect(card.text()).not.toMatch(/Today|will show|replacement|another check|haven’t seen/i)
  expect(card.get('[data-testid="learn-canvas-check-leave"]').text()).toBe('Back to Learn')
}

describe('Canvas check', () => {
  beforeEach(() => {
    assessmentData.value = open()
    deliveryData.value = delivered()
    workData.value = null
    teachingData.value = teachingAvailable()
    practiceWorkData.value = null
    oneShotQuery.mockReset().mockResolvedValue(null)
    todayCommands.mockReset()
    resultData.value = null
    subscriptions.mockClear()
    isOnline.value = true
    attach.mockReset().mockResolvedValue({ kind: 'attached', threadId: 'thread_1', activityId: 'activity_1', replayed: false })
    accept.mockReset().mockResolvedValue(acceptedReceipt())
    acceptPractice.mockReset().mockResolvedValue(learnResponseReceiptSchema.parse({ kind: 'accepted', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, target: { responseSlotId: 'slot_1' }, submissionId: 'submission_2', acceptedAt: 1, revision: 2, phase: 'accepted', bodyAvailability: 'available' }))
    score.mockReset().mockResolvedValue({ kind: 'accepted', status: 'in_progress', replayed: false })
    authorizePractice.mockReset().mockImplementation(async (input: { kind: 'hint' | 'worked_example' }) => helpAuthorized(input.kind, input.kind === 'hint' ? HINT : WORKED))
    openPracticeCommand.mockReset().mockImplementation(async () => { teachingData.value = teachingAvailable(); return teachingData.value })
    publishFeedbackCommand.mockReset().mockImplementation(async () => teachingData.value)
    recordAssistance.mockReset()
    sessionStorage.clear()
  })
  afterEach(() => {
    while (wrappers.length) wrappers.pop()!.unmount()
    followers.clear()
    vi.unstubAllGlobals()
    const reads = [...subscriptions.mock.calls, ...oneShotQuery.mock.calls].map(([reference]) => typeof reference === 'string' ? reference : getFunctionName(reference as never) ?? '')
    expect(reads.filter(name => TODAY_ENDPOINTS.test(`:${name.split(':').pop()}`))).toEqual([])
    expect(todayCommands).not.toHaveBeenCalled()
  })

  describe('admission', () => {
    it.each(['cancelled', 'abandoned'] as const)('shows the same neutral card when an opened check is then %s', async (phase) => {
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-question"]').exists()).toBe(true)
      assessmentData.value = assessment(phase, null, 3)
      await nextTick()
      expectNeutralUnavailableCard(wrapper)
      expect(wrapper.find('[data-testid="learn-canvas-check-question"]').exists()).toBe(false)
    })

    it.each(['cancelled', 'abandoned'] as const)('moves focus from the answer to the unavailable heading when an open check is %s', async (phase) => {
      const wrapper = await mountCheck()
      ;(wrapper.get('[data-testid="learn-canvas-check-answer"]').element as HTMLTextAreaElement).focus()
      assessmentData.value = assessment(phase, null, 3)
      await flushPromises()
      const heading = wrapper.get('[data-testid="learn-canvas-check-unavailable"] h2')
      expect(heading.attributes('tabindex')).toBe('-1')
      await vi.waitFor(() => expect(document.activeElement).toBe(heading.element))
    })

    it.each(['cancelled', 'abandoned'] as const)('leaves focus outside the check alone when an open check is %s', async (phase) => {
      const wrapper = await mountCheck()
      const outside = document.createElement('button')
      document.body.appendChild(outside)
      outside.focus()
      assessmentData.value = assessment(phase, null, 3)
      await flushPromises()
      expectNeutralUnavailableCard(wrapper)
      expect(document.activeElement).toBe(outside)
      outside.remove()
    })

    it.each(['cancelled', 'abandoned', 'preparing'] as const)('shows the unavailable card and no question for a delivered check in %s', async (phase) => {
      assessmentData.value = assessment(phase, null, 2)
      const wrapper = await mountCheck()
      expectNeutralUnavailableCard(wrapper)
      expect(wrapper.find('[data-testid="learn-canvas-check-question"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-start"]').exists()).toBe(false)
      expect(todayCommands).not.toHaveBeenCalled()
      expect(wrapper.text()).not.toContain('Let’s rebuild')
    })

    it.each([
      ['a ready check the server will not start', () => assessment('ready', null, 1)],
      ['no assessment projection', () => null],
    ])('keeps the dev Canvas for %s', async (_name, value) => {
      assessmentData.value = value()
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(true)
    })

    it.each([
      ['an unapproved response format', { responseSpec: { kind: 'keyed', version: 'learn-v2.response-format.v1', maxSelections: 2 } }],
      ['no delivered prompt', { responsePrompt: null }],
      ['a blocked projection', { status: 'blocked' }],
    ])('fails closed on %s', async (_name, overrides) => {
      const wrapper = await mountCheck({ canvas: canvas(overrides) })
      expect(wrapper.find('[data-testid="learn-canvas-check-unavailable"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="learn-canvas-check-answer"]').exists()).toBe(false)
    })

    it('leaves through Back to Learn', async () => {
      assessmentData.value = assessment('cancelled', null, 2)
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-leave"]').trigger('click')
      expect(wrapper.emitted('leave')).toHaveLength(1)
    })

    it('renders the ordinary Canvas when no check is bound', async () => {
      const { assessment: _assessment, ...ordinary } = canvas({ status: 'started', activity: { ...canvas().activity, controls: undefined } })
      const wrapper = await mountCheck({ canvas: ordinary })
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(true)
    })
  })

  describe('entry and open check', () => {
    const awaiting = (overrides: Parameters<typeof serverAssessmentCanvas>[0] = { opportunityId: OPPORTUNITY, phase: 'ready' }) =>
      serverAssessmentCanvas({ ...overrides, awaitingStart: true })

    it('renders the approved entry card for a check awaiting its start', async () => {
      assessmentData.value = ready()
      deliveryData.value = null
      const projection = awaiting({ opportunityId: OPPORTUNITY, phase: 'ready', timing: 'about_a_week' })
      expect(projection.assessment).toMatchObject({ reasonCode: 'awaiting_start' })
      expect(projection.assessment).not.toHaveProperty('observations')
      const wrapper = await mountCheck({ canvas: projection })
      const entry = wrapper.get('[data-testid="learn-canvas-check-entry"]')
      expect(entry.get('h2').text()).toBe('A check on last week’s work')
      expect(entry.get('[data-testid="learn-canvas-check-start"]').text()).toBe('Start check')
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(false)
    })

    it('starts through the Canvas attach with a generated key, then renders the delivered check', async () => {
      const wrapper = await mountCheck({ canvas: awaiting() })
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce())
      const request = attach.mock.calls[0]![0] as { studySessionId: string, expectedSessionRevision: number, idempotencyKey: string }
      expect(request).toEqual({ studySessionId: 'session_1', expectedSessionRevision: 2, idempotencyKey: request.idempotencyKey,
        assessmentOpportunityId: OPPORTUNITY })
      expect(learnResponseIdempotencyKeySchema.parse(request.idempotencyKey)).toBe(request.idempotencyKey)
      expect(todayCommands).not.toHaveBeenCalled()
      await wrapper.setProps({ canvas: canvas() })
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Your question'))
      expect(wrapper.get('[data-testid="learn-canvas-check-question"]').text()).toContain('Two enzymes are tested')
      expect(wrapper.get('[data-testid="learn-canvas-check-question"]').text()).toContain('Explain why both results make sense.')
    })

    it('keeps the Start focus intent while the projection catches up, then focuses the question', async () => {
      const wrapper = await mountCheck({ canvas: awaiting() })
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce())
      await flushPromises()
      await wrapper.setProps({ canvas: awaiting() })
      expect(wrapper.find('[data-testid="learn-canvas-check-entry"]').exists()).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 0))
      await wrapper.setProps({ canvas: canvas() })
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Your question'))
    })

    it('does not move focus to the question when it opens without a Start', async () => {
      const wrapper = await mountCheck({ canvas: canvas({ status: 'blocked' }) })
      await wrapper.setProps({ canvas: canvas() })
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-question"]').exists()).toBe(true)
      expect(document.activeElement?.textContent).not.toBe('Your question')
    })

    it('keeps Start and its key after an ambiguous failure', async () => {
      assessmentData.value = ready()
      attach.mockRejectedValueOnce(new Error('network'))
      const wrapper = await mountCheck({ canvas: awaiting() })
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-start-error"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="learn-canvas-check-start-error"]').text()).toBe('Could not start this session. Try again.')
      expect(wrapper.text()).not.toContain('This check isn’t available right now.')
      expect(wrapper.text()).toContain('You’ll get one question')
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(2))
      expect(attach.mock.calls[1]![0].idempotencyKey).toBe(attach.mock.calls[0]![0].idempotencyKey)
    })

    it.each(['outside_window', 'canvas_not_admitted', 'session_unavailable'])('treats a %s refusal as final for this view, leaving a way out', async (reasonCode) => {
      assessmentData.value = ready()
      attach.mockResolvedValueOnce({ kind: 'not_admitted', reasonCode, observations: 'no_observations' })
      const wrapper = await mountCheck({ canvas: awaiting() })
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-start-error"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="learn-canvas-check-start-error"]').text()).toBe('This check isn’t available right now.')
      expect(wrapper.text()).not.toContain('Try again')
      expect(wrapper.text()).not.toContain('You’ll get one question')
      expect(wrapper.get('[data-testid="learn-canvas-check-entry"] h2').text()).toBe('A check on this topic')
      expect(wrapper.find('[data-testid="learn-canvas-check-start"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-entry"] [data-testid="learn-canvas-check-leave"]').text()).toBe('Back to Learn')
      expect(wrapper.text()).not.toContain(reasonCode)
      await wrapper.setProps({ canvas: awaiting() })
      expect(wrapper.find('[data-testid="learn-canvas-check-start"]').exists()).toBe(false)
      expect(attach).toHaveBeenCalledOnce()
      await wrapper.get('[data-testid="learn-canvas-check-leave"]').trigger('click')
      expect(wrapper.emitted('leave')).toHaveLength(1)
    })

    it('moves focus to the entry heading when a refused Start removes the focused button', async () => {
      assessmentData.value = ready()
      attach.mockResolvedValueOnce({ kind: 'not_admitted', reasonCode: 'outside_window', observations: 'no_observations' })
      const wrapper = await mountCheck({ canvas: awaiting() })
      const startButton = wrapper.get('[data-testid="learn-canvas-check-start"]')
      ;(startButton.element as HTMLButtonElement).focus()
      await startButton.trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-start"]').exists()).toBe(false))
      const heading = wrapper.get('[data-testid="learn-canvas-check-entry"] h2')
      await vi.waitFor(() => expect(document.activeElement).toBe(heading.element))
      expect(heading.attributes('tabindex')).toBe('-1')
      expect(wrapper.get('[data-testid="learn-canvas-check-start-error"]').attributes('role')).toBe('alert')
    })

    it('lets the awaiting-start check take precedence over the blocked projection around it', async () => {
      assessmentData.value = ready()
      deliveryData.value = null
      const projection = awaiting()
      const recovery = adaptiveRecoveryCopy('blocked')
      expect(projection).toMatchObject({ status: 'blocked', recoveryState: 'blocked', recovery, activity: { evidenceScope: { integrityState: 'blocked' }, primitive: null } })
      expect(projection.assessment).toMatchObject({ reasonCode: 'awaiting_start' })
      expect(projection.assessment).not.toHaveProperty('observations')
      const wrapper = await mountCheck({ canvas: projection })
      expect(wrapper.find('[data-testid="learn-canvas-check-entry"]').exists()).toBe(true)
      for (const text of [recovery.title, recovery.body]) expect(wrapper.text()).not.toContain(text)
      const actions = wrapper.findAll('button, a').filter(node => node.text().trim() === recovery.action)
      expect(actions.map(node => node.attributes('data-testid'))).toEqual(['learn-canvas-check-leave'])
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas-fallback-action"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-activity-fallback"]').exists()).toBe(false)
    })

    it('gives a Canvas-native check awaiting its start the entry card without Today timing', async () => {
      assessmentData.value = ready()
      deliveryData.value = null
      const projection = awaiting({ opportunityId: OPPORTUNITY, phase: 'ready', timing: null, purpose: 'measurement_delayed' })
      expect(projection.assessment).not.toHaveProperty('checkTiming')
      const wrapper = await mountCheck({ canvas: projection })
      expect(wrapper.get('[data-testid="learn-canvas-check-entry"] h2').text()).toBe('A check on an earlier topic')
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce())
    })

    it('keeps the dev Canvas for a not-admitted check and never attaches', async () => {
      assessmentData.value = ready()
      const projection = serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', delivered: false })
      expect(projection.assessment).toMatchObject({ reasonCode: 'not_admitted', observations: 'no_observations' })
      const wrapper = await mountCheck({ canvas: projection })
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(true)
      expect(attach).not.toHaveBeenCalled()
    })

    it('hides every help, Why, Evidence and activity control while the check is open', async () => {
      const wrapper = await mountCheck()
      expect(wrapper.text()).toContain('Hints, examples, sources and chat come back after you submit.')
      for (const testId of ['learn-canvas-hint', 'learn-canvas-reveal', 'learn-canvas-source-1', 'learn-canvas-check-hint', 'learn-canvas-check-worked-example']) {
        expect(wrapper.find(`[data-testid="${testId}"]`).exists()).toBe(false)
      }
      expect(wrapper.text()).not.toContain(canvas().activity.controls.reasonText.text)
      expect(wrapper.text()).not.toContain(canvas().activity.purpose)
      expect(wrapper.text()).not.toContain('Answer in your own words.')
      expect(recordAssistance).not.toHaveBeenCalled()
      expect(authorizePractice).not.toHaveBeenCalled()
      expect(todayCommands).not.toHaveBeenCalled()
    })

    it('never renders practice, feedback or a lesson before the answer is sealed', async () => {
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain(practice.prompt)
      expect(wrapper.text()).not.toContain(feedback.text)
      expect(wrapper.text()).not.toContain(lesson.paragraphs[0])
    })

    it('ties validation errors to fields, focuses the first, and sends nothing', async () => {
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-answer-error"]').text()).toBe('Write your answer before you submit.')
      expect(wrapper.get('[data-testid="learn-canvas-check-confidence-error"]').text()).toBe('Choose how sure you are.')
      const field = wrapper.get('[data-testid="learn-canvas-check-answer"]')
      expect(field.attributes('aria-invalid')).toBe('true')
      expect(field.attributes('aria-describedby')).toBe(wrapper.get('[data-testid="learn-canvas-check-answer-error"]').attributes('id'))
      expect(document.activeElement).toBe(field.element)
      expect(accept).not.toHaveBeenCalled()
    })

    it('marks every confidence choice when confidence is missing', async () => {
      const wrapper = await mountCheck()
      const borders = () => [1, 2, 3, 4, 5].map(value => wrapper.get(`[data-testid="learn-canvas-check-confidence-${value}"]`).element.nextElementSibling!.classList)
      expect(borders().every(list => list.contains('border-input') && !list.contains('border-destructive'))).toBe(true)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await flushPromises()
      expect(borders().every(list => list.contains('border-destructive') && !list.contains('border-input'))).toBe(true)
    })

    it('maps a server confidence rejection to the same field error and rotates the key', async () => {
      accept.mockResolvedValueOnce(rejectedReceipt('confidence_required'))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-confidence-error"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(2))
      expect(acceptArgs(1).idempotencyKey).not.toBe(acceptArgs(0).idempotencyKey)
    })

    it('does not submit offline and keeps the answer editable', async () => {
      isOnline.value = false
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await flushPromises()
      expect(accept).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="learn-canvas-check-submit-error"]').attributes('role')).toBe('alert')
      expect(wrapper.get('[data-testid="learn-canvas-check-submit-error"]').text()).toContain('You’re offline.')
      expect((wrapper.get('[data-testid="learn-canvas-check-answer"]').element as HTMLTextAreaElement).value).toBe(ANSWER)
    })
  })

  describe('header eyebrow', () => {
    it('names the open check', async () => {
      assessmentData.value = open()
      deliveryData.value = delivered()
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-open"]').exists()).toBe(true))
      expect(wrapper.get('header p').text()).toBe('Check · understand')
    })

    it.each([
      ['ready', () => ready()],
      ['scoring_pending', () => sealed('scoring_pending')],
      ['scored_fail', () => scored('scored_fail')],
    ])('stays Void in %s', async (_name, value) => {
      assessmentData.value = value()
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.get('header p').text()).toBe('Void · understand')
    })
  })

  describe('keys and acceptance', () => {
    it('submits once through the Canvas command with the projection revisions and a URL-safe key', async () => {
      const wrapper = await mountCheck({ canvas: canvas({ thread: { ...canvas().thread, revision: 7 } }) })
      await fillAnswer(wrapper, `  ${ANSWER}  `)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
      const request = acceptArgs()
      expect(request).toEqual({ threadId: 'thread_1', activityId: 'activity_1', studySessionId: 'session_1', expectedSessionRevision: 2, expectedRevision: 7,
        response: ANSWER, confidence: 3, idempotencyKey: request.idempotencyKey, assessmentOpportunityId: OPPORTUNITY })
      expect(learnResponseIdempotencyKeySchema.safeParse(request.idempotencyKey).success).toBe(true)
      expect(todayCommands).not.toHaveBeenCalled()
    })

    it('reuses the same key after an ambiguous failure with an unchanged answer', async () => {
      accept.mockRejectedValueOnce(new Error('network'))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-submit-error"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="learn-canvas-check-submit-error"]').text()).toContain('Your answer wasn’t submitted')
      expect(wrapper.get('[data-testid="learn-canvas-check-submit-error"]').text()).toContain('It’s still here on this device. Submit again.')
      expect(wrapper.get('[data-testid="learn-canvas-check-submit"]').attributes('disabled')).toBeUndefined()
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(2))
      expect(acceptArgs(1).idempotencyKey).toBe(acceptArgs(0).idempotencyKey)
    })

    it('rotates the key when the answer changes after a failure', async () => {
      accept.mockRejectedValueOnce(new Error('network'))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-submit-error"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue(`${ANSWER} More.`)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(2))
      expect(acceptArgs(1).idempotencyKey).not.toBe(acceptArgs(0).idempotencyKey)
    })

    it('recovers the canonical receipt on a cross-key replay without a second acceptance or an error', async () => {
      accept.mockResolvedValueOnce(rejectedReceipt('already_accepted'))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper, 'A later attempt from another tab.')
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
      expect(wrapper.find('[data-testid="learn-canvas-check-submit-error"]').exists()).toBe(false)
      assessmentData.value = sealed()
      workData.value = workState()
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('saved'))
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).not.toContain('A later attempt')
      expect(accept).toHaveBeenCalledOnce()
    })

    it('shows the receipt only after the server returns a submission ID', async () => {
      let release!: (value: unknown) => void
      accept.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-submit"]').text()).toContain('Submitting…')
      release(acceptedReceipt())
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('saved'))
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Answer saved'))
      expect(wrapper.text()).toContain('Answer saved and locked')
    })

    it('does not treat a staged activity status as an accepted submission', async () => {
      const wrapper = await mountCheck({ canvas: canvas({ status: 'submitted', savedResponse: { response: 'Staged copy.', confidence: 2 } }) })
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-open"]').exists()).toBe(true)
      expect(wrapper.text()).not.toContain('Staged copy.')
    })

    it('does not show a receipt for a non-sealing acceptance phase', async () => {
      accept.mockResolvedValueOnce(learnResponseReceiptSchema.parse({ ...acceptedReceipt(), phase: 'accepted' }))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-submit-error"]').exists()).toBe(true))
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"]').exists()).toBe(false)
    })
  })

  describe('incomplete verification', () => {
    const retryable = () => learnResponseReceiptSchema.parse({ kind: 'retryable', version: LEARN_V2_RESPONSE_CONTRACT_VERSION, reasonCode: 'verification_incomplete' })
    const submitButton = (wrapper: VueWrapper) => wrapper.get('[data-testid="learn-canvas-check-submit"]')
    const submitError = (wrapper: VueWrapper) => wrapper.find('[data-testid="learn-canvas-check-submit-error"]')
    function release(wrapper: VueWrapper) {
      wrappers.splice(wrappers.indexOf(wrapper), 1)
      followers.delete(wrapper)
      wrapper.unmount()
    }
    async function withFakeTimers(run: () => Promise<void>) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try { await run() }
      finally { vi.useRealTimers() }
    }

    it('retries automatically with the same key and payload until the answer seals', async () => {
      accept.mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(accept).toHaveBeenCalledTimes(1)
        expect(submitButton(wrapper).text()).toContain('Submitting…')
        expect(submitError(wrapper).exists()).toBe(false)
        await vi.advanceTimersByTimeAsync(499)
        expect(accept).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(accept).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(1_500)
        expect(accept).toHaveBeenCalledTimes(3)
      })
      expect(acceptArgs(1)).toEqual(acceptArgs(0))
      expect(acceptArgs(2)).toEqual(acceptArgs(0))
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('saved'))
      expect(submitError(wrapper).exists()).toBe(false)
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
    })

    it('settles on the submit-again row after bounded retries and reuses the key for a manual retry', async () => {
      accept.mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(submitButton(wrapper).attributes('aria-disabled')).toBe('true')
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(accept).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(500 + 1_500 + 4_000)
        expect(accept).toHaveBeenCalledTimes(4)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(accept).toHaveBeenCalledTimes(4)
      })
      expect(new Set(accept.mock.calls.map(([args]) => JSON.stringify(args))).size).toBe(1)
      expect(submitError(wrapper).attributes('role')).toBe('alert')
      expect(submitError(wrapper).text()).toContain('Your answer wasn’t submitted')
      expect(submitError(wrapper).text()).toContain('It’s still here on this device. Submit again.')
      expect(wrapper.text()).not.toContain('changed in another session')
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"]').exists()).toBe(false)
      expect((wrapper.get('[data-testid="learn-canvas-check-answer"]').element as HTMLTextAreaElement).value).toBe(ANSWER)
      expect(submitButton(wrapper).attributes('aria-disabled')).toBeUndefined()
      expect(score).not.toHaveBeenCalled()
      await submitButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(5))
      expect(acceptArgs(4)).toEqual(acceptArgs(0))
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('saved'))
    })

    it('rotates the key when the answer changes after retries run out', async () => {
      accept.mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(6_000)
      })
      await vi.waitFor(() => expect(submitError(wrapper).exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue(`${ANSWER} More.`)
      await submitButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(5))
      expect(acceptArgs(4).idempotencyKey).not.toBe(acceptArgs(0).idempotencyKey)
    })

    it('stops retrying while offline and keeps the key for the learner to submit again', async () => {
      accept.mockResolvedValueOnce(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        isOnline.value = false
        await nextTick()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(accept).toHaveBeenCalledTimes(1)
        expect(submitError(wrapper).text()).toContain('You’re offline.')
        isOnline.value = true
        await nextTick()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(accept).toHaveBeenCalledTimes(1)
      })
      await submitButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(2))
      expect(acceptArgs(1)).toEqual(acceptArgs(0))
    })

    it('cancels the backoff when the check is sealed elsewhere without unmounting', async () => {
      accept.mockResolvedValue(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(accept).toHaveBeenCalledTimes(1)
        assessmentData.value = sealed()
        workData.value = workState()
        await nextTick()
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(accept).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('saved'))
      expect(submitError(wrapper).exists()).toBe(false)
    })

    it('retries an incomplete practice submit with the same key, then keeps it for a manual retry', async () => {
      acceptPractice.mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable())
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await withFakeTimers(async () => {
        await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(acceptPractice).toHaveBeenCalledTimes(1)
        expect(wrapper.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(false)
        await vi.advanceTimersByTimeAsync(500 + 1_500 + 4_000)
        expect(acceptPractice).toHaveBeenCalledTimes(4)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(acceptPractice).toHaveBeenCalledTimes(4)
      })
      expect(new Set(acceptPractice.mock.calls.map(([args]) => JSON.stringify(args))).size).toBe(1)
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-error"]').text()).toBe('Submission did not confirm. Your draft remains here. Retry submission to reconcile it.')
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(acceptPractice).toHaveBeenCalledTimes(5))
      expect(acceptPractice.mock.calls[4]![0]).toEqual(acceptPractice.mock.calls[0]![0])
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-practice-saved"]').text()).toBe('Response submitted.'))
    })

    it('rotates the practice key when the practice answer changes after retries run out', async () => {
      acceptPractice.mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable()).mockResolvedValueOnce(retryable())
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await withFakeTimers(async () => {
        await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
        await vi.advanceTimersByTimeAsync(6_000)
      })
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat and temperature set the range.')
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(acceptPractice).toHaveBeenCalledTimes(5))
      expect(acceptPractice.mock.calls[4]![0].idempotencyKey).not.toBe(acceptPractice.mock.calls[0]![0].idempotencyKey)
    })

    it('cancels a practice backoff on unmount', async () => {
      acceptPractice.mockResolvedValue(retryable())
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await withFakeTimers(async () => {
        await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        release(wrapper)
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(acceptPractice).toHaveBeenCalledTimes(1)
    })

    it('cancels the backoff on unmount without another submit or score', async () => {
      accept.mockResolvedValue(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(accept).toHaveBeenCalledTimes(1)
        release(wrapper)
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(accept).toHaveBeenCalledTimes(1)
      expect(score).not.toHaveBeenCalled()
    })

    it.each([['incomplete', retryable], ['sealed', acceptedReceipt]] as const)('fires no command after unmount when an in-flight submit resolves %s', async (_name, outcome) => {
      let finish!: (value: unknown) => void
      accept.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue(retryable())
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await withFakeTimers(async () => {
        await submitButton(wrapper).trigger('click')
        await vi.advanceTimersByTimeAsync(0)
        expect(accept).toHaveBeenCalledTimes(1)
        release(wrapper)
        finish(outcome())
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(accept).toHaveBeenCalledTimes(1)
      expect(score).not.toHaveBeenCalled()
    })
  })

  describe('scoring recovery', () => {
    it('starts scoring the saved submission once, with a stable URL-safe key', async () => {
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
      expect(score.mock.calls[0]![0]).toEqual({ threadId: 'thread_1', activityId: 'activity_1', submissionId: SUBMISSION, idempotencyKey: `adaptive-canvas-check-score-${SUBMISSION}` })
      assessmentData.value = sealed('submitted_sealed')
      await flushPromises()
      expect(score).toHaveBeenCalledOnce()
    })

    it('resumes scoring a saved answer left unscored after a refresh', async () => {
      assessmentData.value = sealed('submitted_sealed')
      workData.value = workState()
      await mountCheck()
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
    })

    it('shows the waiting line with the processing colour and no retry or guess', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('saved')
      const status = wrapper.get('[data-testid="learn-canvas-check-receipt-status"]')
      expect(status.text()).toContain('Getting your result. It will appear here.')
      expect(status.get('svg').classes()).toContain('text-[var(--learn-attention)]')
      expect(status.get('svg').classes()).toContain('animate-spin')
      expect(wrapper.find('[data-testid="learn-canvas-check-retry-score"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Passed')
      expect(wrapper.text()).not.toContain('Not yet')
      expect(score).not.toHaveBeenCalled()
    })

    it('retries a failed score against the same submission and key', async () => {
      assessmentData.value = sealed('retryable_failure')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('scoring_failed')
      expect(wrapper.text()).toContain('This wasn’t your answer’s fault. Your answer is saved.')
      expect(wrapper.find('[data-testid="learn-canvas-check-answer"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-retry-score"]').trigger('click')
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
      await wrapper.get('[data-testid="learn-canvas-check-retry-score"]').trigger('click')
      await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(2))
      expect(score.mock.calls[1]![0]).toEqual(score.mock.calls[0]![0])
      expect(score.mock.calls[0]![0].submissionId).toBe(SUBMISSION)
    })

    it('offers a retry when the score request itself fails', async () => {
      score.mockRejectedValueOnce(new Error('network'))
      assessmentData.value = sealed('submitted_sealed')
      workData.value = workState()
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('scoring_failed'))
      expect(wrapper.find('[data-testid="learn-canvas-check-retry-score"]').exists()).toBe(true)
    })

    it.each([
      ['blocked', { kind: 'blocked', code: 'retryable_failure', message: 'm', retryable: true }],
      ['denied', { kind: 'denied', code: 'adaptive_submission_unavailable', message: 'm', retryable: false }],
    ])('offers a retry when Canvas scoring is %s', async (_name, value) => {
      score.mockResolvedValueOnce(value)
      assessmentData.value = sealed('submitted_sealed')
      workData.value = workState()
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(receiptKind(wrapper)).toBe('scoring_failed'))
      expect(score.mock.calls[0]![0]).toMatchObject({ threadId: 'thread_1', activityId: 'activity_1', submissionId: SUBMISSION })
    })

    it('has no retry and no guess for an unconfirmed result', async () => {
      assessmentData.value = sealed('reconciliation_required')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('unconfirmed')
      expect(wrapper.text()).toContain('We couldn’t confirm your result')
      expect(wrapper.text()).toContain('Budds won’t guess.')
      expect(wrapper.find('[data-testid="learn-canvas-check-retry-score"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Passed')
      expect(score).not.toHaveBeenCalled()
    })

    it('says a check will not count without implying a result', async () => {
      assessmentData.value = sealed('invalid')
      workData.value = workState({ validity: { policyVersion: 'p', status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['evidence_unavailable'] }, eligibility: 'excluded' })
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('invalid')
      expect(wrapper.text()).toContain('A source this question relied on changed')
      expect(wrapper.text()).toContain('It won’t count for or against you.')
      expect(wrapper.text()).not.toContain('Passed')
    })

    it('does not name a source change when the check is invalid for another reason', async () => {
      assessmentData.value = sealed('invalid')
      workData.value = workState({ validity: { policyVersion: 'p', status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['assisted'] }, eligibility: 'excluded' })
      const wrapper = await mountCheck()
      expect(wrapper.text()).toContain('This check won’t count')
      expect(wrapper.text()).not.toContain('A source this question relied on changed')
    })
  })

  describe('results and later teaching', () => {
    it('leads with Passed, then the learner answer, then cited feedback, and never a score', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const wrapper = await mountCheck()
      expect((workData.value as { work: { result: unknown } }).work.result).toBeNull()
      expect(receiptKind(wrapper)).toBe('passed')
      const heading = wrapper.get('[data-testid="learn-canvas-check-receipt"] h2')
      expect(heading.text()).toBe('Passed: you still had it')
      const answerNode = wrapper.get('[data-testid="learn-canvas-check-your-answer"]').element
      const feedbackNode = wrapper.get('[data-testid="learn-canvas-check-feedback"]').element
      expect(heading.element.compareDocumentPosition(answerNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(answerNode.compareDocumentPosition(feedbackNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(wrapper.get('button[aria-label="Source 1: Biology notes"]').text()).toBe('1')
      expect(wrapper.html()).not.toContain(String(SCORE_CANARY))
      expect(wrapper.html()).not.toContain('thresholdPercent')
      expect(wrapper.find('[data-testid="learn-canvas-check-continue"]').text()).toContain('Continue to today’s session')
      expect(wrapper.find('[data-testid="learn-canvas-check-lesson"]').exists()).toBe(false)
    })

    it.each([
      ['feedback badge', 'scored_pass', 'pass', '[data-testid="learn-canvas-check-feedback"] button[aria-label="Source 1: Biology notes"]'],
      ['lesson badge', 'scored_fail', 'needs_review', '[data-testid="learn-canvas-check-lesson"] button[aria-label="Source 1: Biology notes"]'],
      ['source label', 'scored_pass', 'pass', 'button:not([aria-label])'],
    ])('asks for a %s citation through the post-seal reference, never generic evidence', async (_name, phase, code, selector) => {
      assessmentData.value = scored(phase as 'scored_pass' | 'scored_fail')
      resultData.value = result([code])
      workData.value = workState()
      const wrapper = await mountCheck()
      const button = wrapper.findAll(selector).find(node => node.text() === '1' || node.text() === 'Biology notes')!
      await button.trigger('click')
      expect(wrapper.emitted('inspectEvidence')).toBeUndefined()
      const [origin, request] = wrapper.emitted('inspectCitation')![0] as [HTMLButtonElement, unknown]
      expect(origin).toBe(button.element)
      expect(request).toEqual({ postSealReference: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: OPPORTUNITY }, sourceRef: 'source_1' })
    })

    it('treats teaching withheld for want of citations as feedback unavailable, keeping practice and help', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice, availability: { feedback: 'unavailable', practice: { status: 'available' }, help: helpOpen } })
      const wrapper = await mountCheck()
      await flushPromises()
      expect(receiptKind(wrapper)).toBe('not_yet')
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-lesson"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(false)
      expect(wrapper.find('button[aria-label^="Source"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice-answer"]').exists()).toBe(true))
      expect(wrapper.find('[data-testid="learn-canvas-check-hint"]').exists() || wrapper.find('[data-testid="learn-canvas-check-worked-example"]').exists()).toBe(true)
    })

    it('adds the cited lesson and a practice case after a valid miss', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('not_yet')
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"] h2').text()).toBe('Not yet: part of this slipped')
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"]').text()).toContain('That’s common, and it’s why we check.')
      expect(wrapper.text()).not.toContain('after a week')
      expect(wrapper.get('[data-testid="learn-canvas-check-lesson"]').text()).toContain('Every enzyme has a range.')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-try-practice"]').trigger('click')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true)
    })

    it.each([
      ['an assisted result', ['pass', 'assisted_result'], {}],
      ['an excluded result', ['pass', 'excluded_result'], {}],
      ['an excluded snapshot', ['pass'], { validity: { policyVersion: 'p', status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['assisted'] } }],
    ])('does not claim a pass for %s', async (_name, codes, overrides) => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(codes as string[])
      workData.value = workState(overrides)
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('invalid')
      expect(wrapper.text()).not.toContain('you still had it')
      expect(wrapper.text()).not.toContain(feedback.text)
    })

    it.each([
      ['a result the phase contradicts', scored('scored_pass'), result(['needs_review'])],
      ['a scored projection without a receipt result', scored('scored_pass'), null],
      ['a receipt for another submission than the answer record', assessment('scored_pass', 'submission_2', 4), result(['pass'])],
    ])('shows the unconfirmed state for %s', async (_name, state, value) => {
      assessmentData.value = state
      resultData.value = value as Record<string, unknown> | null
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('unconfirmed')
      expect(wrapper.text()).not.toContain('you still had it')
    })

    it('withholds feedback and lessons while the result is pending', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.text()).not.toContain(feedback.text)
      expect(wrapper.text()).not.toContain(lesson.paragraphs[0])
    })

    it('omits a purged answer rather than showing an empty one', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState({ body: { bodyAvailability: 'purged', reasonCode: 'evidence_unavailable', purgedAt: 1 } })
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-saved-answer"]').exists()).toBe(false)
    })
  })

  describe('practice on a different case', () => {
    it('opens below the receipt while the result is pending and never asks for confidence', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      const practiceCard = wrapper.get('[data-testid="learn-canvas-check-practice"]')
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"]').element.compareDocumentPosition(practiceCard.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(practiceCard.text()).not.toContain('How sure are you?')
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(acceptPractice).toHaveBeenCalledOnce())
      const request = learnAcceptResponseRequestSchema.parse(acceptPractice.mock.calls[0]![0])
      expect(request.response).toEqual({ target: { responseSlotId: 'slot_1' }, expectedRevision: 1, payload: { kind: 'text', text: 'Habitat sets the range.' } })
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-practice-saved"]').text()).toBe('Response submitted.'))
    })

    const expectOutlinedSubmit = (wrapper: VueWrapper) => {
      const submit = wrapper.get('[data-testid="learn-canvas-check-practice-submit"]')
      expect(submit.text()).toBe('Submit answer')
      expect(submit.classes()).toEqual(expect.arrayContaining(['border', 'border-border', 'bg-background', 'text-foreground']))
      expect(submit.classes()).not.toContain('bg-primary')
    }

    it('uses the outlined Submit answer while the result is pending', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expectOutlinedSubmit(wrapper)
      expect(wrapper.findAll('[data-testid="learn-canvas-check-practice"] button.bg-primary')).toHaveLength(0)
    })

    it('never shows two filled buttons when practice sits under a result', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      teachingData.value = teachingAvailable()
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-try-practice"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-try-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expectOutlinedSubmit(wrapper)
      expect(wrapper.findAll('button.bg-primary:not([aria-label^="Source"])')).toHaveLength(0)
    })

    it('asks for a practice answer instead of sending an empty one', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-missing"]').text()).toBe('Write your answer before you submit.')
      expect(acceptPractice).not.toHaveBeenCalled()
    })

    it('reuses the practice key on an ambiguous failure', async () => {
      acceptPractice.mockRejectedValueOnce(new Error('network'))
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(acceptPractice).toHaveBeenCalledTimes(2))
      expect(acceptPractice.mock.calls[1]![0].idempotencyKey).toBe(acceptPractice.mock.calls[0]![0].idempotencyKey)
    })

    it.each(['retryable_failure', 'reconciliation_required', 'invalid'] as const)('stays collapsed behind Continue practising in %s', async (phase) => {
      assessmentData.value = sealed(phase)
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true)
    })

    it('is not offered when the post-seal teaching read refuses the check', async () => {
      assessmentData.value = sealed('scoring_pending')
      teachingData.value = teachingUnavailable('unavailable')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
    })

    it('offers help whenever practice is available, with no content held by the client', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-hint"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="learn-canvas-check-worked-example"]').exists()).toBe(true)
      expect(wrapper.html()).not.toContain(HINT)
      expect(wrapper.html()).not.toContain(WORKED)
      expect(authorizePractice).not.toHaveBeenCalled()
      expect(learnPostSealPracticeSchema.safeParse({ ...practice, hint: HINT }).success).toBe(false)
      expect(learnPostSealPracticeSchema.safeParse({ ...practice, workedExample: WORKED }).success).toBe(false)
    })

    it('shows help text only from the authorized response, targeting the practice slot', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(HINT))
      const request = learnAuthorizePracticeAssistanceSchema.parse(authorizePractice.mock.calls[0]![0])
      expect(request).toMatchObject({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: OPPORTUNITY, target: { responseSlotId: 'slot_1' }, expectedRevision: 1, kind: 'hint' })
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED))
      expect(authorizePractice.mock.calls[1]![0]).toMatchObject({ kind: 'worked_example' })
      expect(authorizePractice.mock.calls[1]![0].idempotencyKey).not.toBe(authorizePractice.mock.calls[0]![0].idempotencyKey)
      expect(todayCommands).not.toHaveBeenCalled()
      expect(recordAssistance).not.toHaveBeenCalled()
    })

    it.each(['test_open', 'disabled', 'not_sealed', 'unavailable', 'evidence_unavailable', 'disclosure_unknown'])('shows the approved line and no content when help is denied for %s', async (reasonCode) => {
      authorizePractice.mockReset().mockResolvedValue(helpDenied(reasonCode))
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance-denied"]').text()).toBe('Could not load support. Try again.'))
      expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(false)
      expect(wrapper.html()).not.toContain(WORKED)
      expect(recordAssistance).not.toHaveBeenCalled()
    })

    it('reuses one help key per kind and revision across an ambiguous failure', async () => {
      authorizePractice.mockRejectedValueOnce(new Error('network'))
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(true))
      expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(false)
      expect(authorizePractice.mock.calls[1]![0]).toEqual(authorizePractice.mock.calls[0]![0])
    })

    it('uses a fresh help key after a definite denial or a new slot revision', async () => {
      authorizePractice.mockResolvedValueOnce(helpDenied('disabled'))
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(authorizePractice).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(true))
      expect(authorizePractice.mock.calls[1]![0].idempotencyKey).not.toBe(authorizePractice.mock.calls[0]![0].idempotencyKey)
      teachingData.value = teachingAvailable({ practice: { ...practice, revision: 2 } })
      await nextTick()
      authorizePractice.mockResolvedValueOnce(helpAuthorized('hint', HINT, 2))
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(authorizePractice).toHaveBeenCalledTimes(3))
      expect(authorizePractice.mock.calls[2]![0]).toMatchObject({ expectedRevision: 2 })
      expect(authorizePractice.mock.calls[2]![0].idempotencyKey).not.toBe(authorizePractice.mock.calls[1]![0].idempotencyKey)
    })
  })

  describe('post-seal teaching read', () => {
    const teachingCalls = () => subscriptions.mock.calls.filter(([name]) => String(name).includes('getPostSealTeaching'))

    it.each([
      ['loading', () => assessment('scoring_pending', null, 3)],
      ['not admitted', () => null],
      ['ready', ready],
      ['test_open', open],
      ['invalid without an accepted answer', () => assessment('invalid', null, 2)],
      ['cancelled', () => assessment('cancelled', null, 2)],
      ['abandoned', () => assessment('abandoned', null, 2)],
    ])('does not subscribe or render teaching in %s', async (_name, state) => {
      assessmentData.value = state()
      const wrapper = await mountCheck()
      expect(teachingCalls()).toHaveLength(0)
      expect(wrapper.text()).not.toContain(feedback.text)
      expect(wrapper.text()).not.toContain(lesson.paragraphs[0])
      expect(wrapper.text()).not.toContain(practice.prompt)
    })

    it('stays unsubscribed while an accepted receipt is still awaited', async () => {
      let release!: (value: unknown) => void
      accept.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await flushPromises()
      expect(teachingCalls()).toHaveLength(0)
      release(acceptedReceipt())
      await vi.waitFor(() => expect(teachingCalls()).toHaveLength(1))
      expect(learnPostSealTeachingReferenceSchema.parse(teachingCalls()[0]![1])).toEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: OPPORTUNITY })
    })

    it('reads the same teaching on a refresh of a sealed check', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(teachingCalls()).toHaveLength(1)
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-prompt"]').text()).toBe(practice.prompt)
    })

    it.each(['disabled', 'unavailable', 'not_sealed', 'test_open', 'evidence_unavailable', 'disclosure_unknown'])('keeps the receipt and shows no teaching sections for %s', async (reasonCode) => {
      teachingData.value = teachingUnavailable(reasonCode)
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"] h2').text()).toBe('Not yet: part of this slipped')
      expect(wrapper.get('[data-testid="learn-canvas-check-your-answer"]').text()).toBe(ANSWER)
      for (const testId of ['feedback', 'lesson', 'practice', 'practice-collapsed', 'try-practice']) expect(wrapper.find(`[data-testid="learn-canvas-check-${testId}"]`).exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Feedback on your answer')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    })

    it('keeps the waiting receipt when the read has not arrived or is unavailable', async () => {
      teachingData.value = null
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('saved')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      teachingData.value = teachingUnavailable('test_open')
      await nextTick()
      expect(receiptKind(wrapper)).toBe('saved')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
    })

    it('renders only the sections the server returned', async () => {
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('passed')
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-your-answer"]').text()).toBe(ANSWER)
    })

    it('keeps practice reachable after a miss with no lesson', async () => {
      teachingData.value = teachingAvailable({ lesson: null })
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true)
    })

    it.each([
      ['no lesson in the teaching read', () => teachingAvailable({ lesson: null, practice: null })],
      ['no teaching at all', () => teachingUnavailable('unavailable')],
    ])('offers Back to Today on the result card with %s', async (_name, teaching) => {
      teachingData.value = teaching()
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      const leave = wrapper.get('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]')
      expect(leave.text()).toBe('Back to Today')
      await leave.trigger('click')
      expect(wrapper.emitted('today')).toHaveLength(1)
      expect(wrapper.emitted('leave')).toBeUndefined()
    })

    it('keeps Back to Today off the result card while a lesson exists or the read is pending', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      const onCard = () => wrapper.find('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]').exists()
      expect(onCard()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-lesson"] [data-testid="learn-canvas-check-leave"]').text()).toBe('Back to Today')
      teachingData.value = null
      await nextTick()
      expect(onCard()).toBe(false)
    })

    it('ignores teaching fields passed on the binding', async () => {
      teachingData.value = teachingUnavailable('disabled')
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const wrapper = await mountCheck({ canvas: canvas({ assessment: { ...canvas().assessment, laterTeaching: { feedback: { text: 'Binding canary', citations: [] }, practice: { prompt: 'Binding canary' } } } }) })
      expect(wrapper.text()).not.toContain('Binding canary')
    })

    it('carries the tier through the composable without rendering it', async () => {
      const [{ useCanvasCheck }, { canvasCheckBinding }] = await Promise.all([import('~/composables/useCanvasCheck'), import('~/utils/learn-canvas-check')])
      let check!: ReturnType<typeof useCanvasCheck>
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const probe = await mountSuspended(defineComponent({ setup() {
        check = useCanvasCheck({ ownerId: 'owner_1', threadId: 'thread_1', binding: () => canvasCheckBinding(liveProjection() as never)!, isOnline })
        return () => h('div')
      } }))
      wrappers.push(probe)
      expect(check.feedback.value?.tier).toBe('T0')
      expect(check.lesson.value?.tier).toBe('T1')
      expect(check.practice.value?.tier).toBe('T2')
      expect(Object.keys(check.practice.value!)).not.toEqual(expect.arrayContaining(['hint']))
      await check.requestAssistance('worked_example')
      expect(check.assistance.value).toEqual({ kind: 'worked_example', tier: 'T2', text: WORKED })
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-try-practice"]').trigger('click')
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(true))
      expect(wrapper.text()).not.toMatch(/\bT[012]\b/)
    })
  })

  describe('post-seal runtime states', () => {
    const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: OPPORTUNITY }
    const runtime = (input: { feedbackState: string, practiceState: Record<string, unknown>, help?: unknown, feedback?: unknown, lesson?: unknown, practice?: unknown }) => learnPostSealTeachingSchema.parse({
      version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
      feedback: input.feedback ?? null, lesson: input.lesson ?? null, practice: input.practice ?? null,
      availability: { feedback: input.feedbackState, practice: input.practiceState, help: input.help ?? null },
    })
    const notOpened = (feedbackState = 'scoring_pending', extra: Record<string, unknown> = {}) => runtime({ feedbackState, practiceState: { status: 'not_opened' }, ...extra })
    const withHelp = (help: unknown) => runtime({ feedbackState: 'scoring_pending', practiceState: { status: 'available' }, practice, help })

    it('opens practice once below a pending receipt, with the reference only and no confidence', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = notOpened()
      openPracticeCommand.mockImplementation(async () => {
        teachingData.value = runtime({ feedbackState: 'scoring_pending', practiceState: { status: 'available' }, practice, help: helpOpen })
        return teachingData.value
      })
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(openPracticeCommand).toHaveBeenCalledOnce()
      expect(learnPostSealTeachingReferenceSchema.parse(openPracticeCommand.mock.calls[0]![0])).toEqual(reference)
      expect(publishFeedbackCommand).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="learn-canvas-check-practice"]').text()).not.toContain('How sure are you?')
      expect(receiptKind(wrapper)).toBe('saved')
      teachingData.value = { ...(teachingData.value as object) }
      await flushPromises()
      expect(openPracticeCommand).toHaveBeenCalledOnce()
    })

    it('waits for the learner before opening practice after a recovery receipt', async () => {
      assessmentData.value = sealed('reconciliation_required')
      workData.value = workState()
      teachingData.value = notOpened()
      const wrapper = await mountCheck()
      await flushPromises()
      expect(openPracticeCommand).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(openPracticeCommand).toHaveBeenCalledOnce()
      expect(receiptKind(wrapper)).toBe('unconfirmed')
    })

    it('keeps the practice row and says so when opening practice fails, then retries on request', async () => {
      assessmentData.value = sealed('retryable_failure')
      workData.value = workState()
      teachingData.value = notOpened()
      openPracticeCommand.mockRejectedValueOnce(new Error('network'))
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-open-error"]').text()).toBe('Could not load support. Try again.')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(openPracticeCommand).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-open-error"]').exists()).toBe(false)
    })

    it('opens practice from the lesson after a valid miss', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      teachingData.value = notOpened('available', { feedback, lesson })
      const wrapper = await mountCheck()
      await flushPromises()
      expect(openPracticeCommand).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="learn-canvas-check-try-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(openPracticeCommand).toHaveBeenCalledOnce()
    })

    it('offers no practice when the server says practice is unavailable', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = runtime({ feedbackState: 'scoring_pending', practiceState: { status: 'unavailable', reasonCode: 'test_open' } })
      const wrapper = await mountCheck()
      await flushPromises()
      expect(openPracticeCommand).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-collapsed"]').exists()).toBe(false)
      expect(receiptKind(wrapper)).toBe('saved')
    })

    it('retries publication only while feedback is publishing, and never opens practice for it', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      teachingData.value = notOpened('feedback_publishing')
      publishFeedbackCommand.mockImplementation(async () => {
        teachingData.value = notOpened('available', { feedback })
        return teachingData.value
      })
      const wrapper = await mountCheck()
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"] h2').text()).toBe('Passed: you still had it')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(true))
      expect(publishFeedbackCommand).toHaveBeenCalledOnce()
      expect(learnPostSealTeachingReferenceSchema.parse(publishFeedbackCommand.mock.calls[0]![0])).toEqual(reference)
      expect(openPracticeCommand).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(false)
    })

    it('shows the processing line under the answer while publishing, and holds Back to Today until it settles', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      teachingData.value = notOpened('feedback_publishing')
      publishFeedbackCommand.mockRejectedValueOnce(new Error('network')).mockImplementation(async () => teachingData.value)
      const wrapper = await mountCheck()
      await flushPromises()
      const line = wrapper.get('[data-testid="learn-canvas-check-feedback-publishing"]')
      expect(line.text()).toBe('Getting feedback on your answer.')
      expect(line.attributes('role')).toBe('status')
      expect(line.get('svg').classes()).toEqual(expect.arrayContaining(['animate-spin', 'motion-reduce:animate-none', 'text-[var(--learn-attention)]']))
      expect(wrapper.get('[data-testid="learn-canvas-check-your-answer"]').element.compareDocumentPosition(line.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]').exists()).toBe(false)
      expect(publishFeedbackCommand).toHaveBeenCalledOnce()
      isOnline.value = false
      await nextTick()
      isOnline.value = true
      await flushPromises()
      expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
      expect(openPracticeCommand).not.toHaveBeenCalled()
      teachingData.value = notOpened('unavailable')
      await nextTick()
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]').exists()).toBe(true)
    })

    it('shows only the help the server says it can give', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = withHelp({ remaining: 8, hint: { status: 'unavailable', reasonCode: 'unavailable' }, worked_example: { status: 'available' } })
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-hint"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-worked-example"]').attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="learn-canvas-check-help-limit"]').exists()).toBe(false)
    })

    it('replays delivered help on request', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = withHelp({ remaining: 7, hint: { status: 'unavailable', reasonCode: 'unavailable' }, worked_example: { status: 'delivered' } })
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED))
      expect(learnAuthorizePracticeAssistanceSchema.parse(authorizePractice.mock.calls[0]![0]).kind).toBe('worked_example')
    })

    it('shows the help limit honestly from the read, with the limited control disabled', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = withHelp({ remaining: 0, hint: { status: 'unavailable', reasonCode: 'help_limit_reached' }, worked_example: { status: 'delivered' } })
      const wrapper = await mountCheck()
      expect(wrapper.get('[data-testid="learn-canvas-check-hint"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="learn-canvas-check-worked-example"]').attributes('disabled')).toBeUndefined()
      const limit = wrapper.get('[data-testid="learn-canvas-check-help-limit"]')
      expect(limit.text()).toBe('You’ve used all the help for this practice case.')
      expect(limit.attributes('role')).toBe('status')
      expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(false)
    })

    it('treats a help_limit_reached denial as the limit, not an error', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = withHelp(helpOpen)
      authorizePractice.mockResolvedValueOnce(helpDenied('help_limit_reached'))
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-help-limit"]').exists()).toBe(true))
      expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(false)
    })

    it('shows no help controls when the read carries no help state', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = withHelp(null)
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="learn-canvas-check-hint"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-worked-example"]').exists()).toBe(false)
    })

    it('releases nothing from an outer unavailable read and never shows scores', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      teachingData.value = teachingUnavailable('test_open')
      const wrapper = await mountCheck()
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-lesson"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-collapsed"]').exists()).toBe(false)
      expect(openPracticeCommand).not.toHaveBeenCalled()
      expect(publishFeedbackCommand).not.toHaveBeenCalled()
      expect(wrapper.html()).not.toContain(String(SCORE_CANARY))
      expect(wrapper.text()).not.toMatch(/rubric|criteri|score|mastery|delayed|retained/i)
    })
  })

  describe('server projections', () => {
    const subscribed = (name: string) => subscriptions.mock.calls.some(([called]) => String(called).includes(name))

    it.each([
      ['closed', 'invalid', 'This check won’t count'],
      ['result_unconfirmed', 'unconfirmed', 'We couldn’t confirm your result'],
    ] as const)('renders a %s recovery receipt from checkReceipt alone, with its saved answer', async (state, kind, title) => {
      teachingData.value = unavailableTeaching('test_open')
      const receipt = serverCheckReceipt({ reference: 'check_ref_1', state, answer: ANSWER, confidence: 4 })
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'invalid', receipt }) })
      expect(receiptKind(wrapper)).toBe(kind)
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt"] h2').text()).toBe(title)
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(false)
      expect(subscribed('getAssessmentState')).toBe(false)
      expect(subscribed('getResponseState')).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-retry-score"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
    })

    it('names a source change on a closed receipt only when the server withheld the body for evidence', async () => {
      const bySource = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'invalid', receipt: serverCheckReceipt({ reference: 'r', state: 'closed', bodyReason: 'evidence_unavailable' }) }) })
      expect(bySource.text()).toContain('A source this question relied on changed')
      expect(bySource.find('[data-testid="learn-canvas-check-saved-answer"]').exists()).toBe(false)
      const other = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'invalid', receipt: serverCheckReceipt({ reference: 'r2', state: 'closed', answer: ANSWER }) }) })
      expect(other.text()).not.toContain('A source this question relied on changed')
    })

    it('follows the check state when a saved projection still carries its assessment', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = null
      const receipt = serverCheckReceipt({ reference: 'check_ref_1', state: 'saved_scoring', answer: ANSWER, confidence: 3 })
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'scoring_pending', receipt }) })
      expect(receiptKind(wrapper)).toBe('saved')
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      expect(subscribed('getResponseState')).toBe(true)
      expect(subscribed('getAssessmentState')).toBe(false)
    })

    it('drops the locally held answer once the server withdraws the saved body', async () => {
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
      assessmentData.value = sealed('scoring_pending')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      workData.value = workState({ body: { bodyAvailability: 'purged', reasonCode: 'evidence_unavailable', purgedAt: 1 } })
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-saved-answer"]').exists()).toBe(false)
      expect(wrapper.html()).not.toContain(ANSWER)
      workData.value = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable', reasonCodes: ['evidence_unavailable'] }
      await flushPromises()
      expect(wrapper.html()).not.toContain(ANSWER)
    })

    it('keeps a practice draft across a remount and an ambiguous failure, then clears it once accepted', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const practiceKey = `learn-response:owner_1:thread_1:practice:${OPPORTUNITY}`
      const first = await mountCheck()
      await first.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await nextTick()
      expect(JSON.parse(sessionStorage.getItem(practiceKey)!).response).toBe('Habitat sets the range.')
      first.unmount()
      wrappers.splice(wrappers.indexOf(first), 1)
      const second = await mountCheck()
      await nextTick()
      expect((second.get('[data-testid="learn-canvas-check-practice-answer"]').element as HTMLTextAreaElement).value).toBe('Habitat sets the range.')
      acceptPractice.mockRejectedValueOnce(new Error('network'))
      await second.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(second.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(true))
      expect(JSON.parse(sessionStorage.getItem(practiceKey)!).response).toBe('Habitat sets the range.')
      await second.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(second.find('[data-testid="learn-canvas-check-practice-saved"]').exists()).toBe(true))
      expect(sessionStorage.getItem(practiceKey)).toBeNull()
    })

    const practiceSlotState = (state: 'open' | 'accepted') => ({
      version: LEARN_V2_PUBLIC_API_VERSION, status: 'available', target: { responseSlotId: 'slot_1' }, revision: state === 'accepted' ? 2 : 1, state,
      work: state === 'accepted' ? learnAttemptHistorySchema.parse({ version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, submissionId: 'submission_2', acceptedAt: 1_800_000_300_000,
        assistanceSnapshot, validitySnapshot: validSnapshot, currentEligibility: 'eligible', body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Habitat sets the range.' } }, result: null }) : null,
    })
    const practiceKey = `learn-response:owner_1:thread_1:practice:${OPPORTUNITY}`

    it('shows an accepted practice answer as saved after a remount, with no form and no stored draft', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      sessionStorage.setItem(practiceKey, JSON.stringify({ response: 'Habitat sets the range.', confidence: null, savedAt: Date.now() }))
      practiceWorkData.value = practiceSlotState('accepted')
      const wrapper = await mountCheck()
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-saved"]').text()).toBe('Response submitted.')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-answer"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-submit"]').exists()).toBe(false)
      expect(sessionStorage.getItem(practiceKey)).toBeNull()
      const reads = subscriptions.mock.calls.filter(([name, args]) => String(name).includes('getResponseState') && (args as { target?: { responseSlotId?: string } })?.target?.responseSlotId)
      expect(reads[0]![1]).toEqual({ version: LEARN_V2_PUBLIC_API_VERSION, target: { responseSlotId: 'slot_1' } })
      expect(acceptPractice).not.toHaveBeenCalled()
    })

    it('converges on the server’s acceptance after an ambiguous practice submit, before and after a refresh', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      practiceWorkData.value = practiceSlotState('open')
      acceptPractice.mockRejectedValueOnce(new Error('network'))
      const first = await mountCheck()
      await first.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await first.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(first.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(true))
      practiceWorkData.value = practiceSlotState('accepted')
      await flushPromises()
      expect(first.get('[data-testid="learn-canvas-check-practice-saved"]').exists()).toBe(true)
      expect(first.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(false)
      expect(sessionStorage.getItem(practiceKey)).toBeNull()
      first.unmount()
      wrappers.splice(wrappers.indexOf(first), 1)
      const second = await mountCheck()
      await flushPromises()
      expect(second.get('[data-testid="learn-canvas-check-practice-saved"]').exists()).toBe(true)
      expect(second.find('[data-testid="learn-canvas-check-practice-answer"]').exists()).toBe(false)
      expect(acceptPractice).toHaveBeenCalledOnce()
    })

    it('treats an already-accepted practice answer as saved, not as an error', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      practiceWorkData.value = practiceSlotState('open')
      acceptPractice.mockResolvedValueOnce(rejectedReceipt('already_accepted'))
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice-saved"]').exists()).toBe(true))
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-error"]').exists()).toBe(false)
      expect(sessionStorage.getItem(practiceKey)).toBeNull()
    })

    it.each([
      ['result_unconfirmed', 'reconciliation_required'],
      ['closed', 'invalid'],
    ] as const)('clears a stale check draft when a %s receipt confirms the answer was accepted', async (state, phase) => {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ response: ANSWER, confidence: 3, savedAt: Date.now() }))
      teachingData.value = unavailableTeaching('test_open')
      const receipt = serverCheckReceipt({ reference: 'check_ref_1', state, answer: ANSWER, confidence: 3, postSealOpportunityId: OPPORTUNITY })
      const projection = serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase, receipt })
      expect(projection).not.toHaveProperty('assessment')
      const wrapper = await mountCheck({ canvas: projection })
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-receipt"]').exists()).toBe(true)
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull()
    })

    it('drops delivered help once its authorization is withdrawn', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      authorizePractice.mockResolvedValueOnce(helpAuthorized('worked_example', WORKED)).mockResolvedValueOnce(helpDenied('evidence_unavailable'))
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED))
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance-denied"]').exists()).toBe(true))
      expect(wrapper.html()).not.toContain(WORKED)
    })

    it('shows cached help only for the slot and revision it was authorized for', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED))
      teachingData.value = teachingAvailable({ feedback: null, lesson: null, practice: { ...practice, revision: 2 } })
      await flushPromises()
      expect(wrapper.html()).not.toContain(WORKED)
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED)
      const withdrawn = teachingAvailable({ feedback: null, lesson: null }) as { availability: Record<string, unknown> }
      teachingData.value = { ...withdrawn, availability: { ...withdrawn.availability, help: { remaining: 7, hint: { status: 'available' }, worked_example: { status: 'unavailable', reasonCode: 'evidence_unavailable' } } } }
      await flushPromises()
      expect(wrapper.html()).not.toContain(WORKED)
    })

    it('offers the practice retry once practice can open again after a definite refusal, without retrying by itself', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const notOpened = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' }, help: null } })
      teachingData.value = notOpened()
      openPracticeCommand.mockImplementationOnce(async () => {
        teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
          feedback: null, lesson: null, practice: null, availability: { feedback: 'scoring_pending', practice: { status: 'unavailable', reasonCode: 'test_open' }, help: null } })
        return teachingData.value
      })
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(openPracticeCommand).toHaveBeenCalledOnce())
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-collapsed"]').exists()).toBe(false)
      teachingData.value = notOpened()
      await flushPromises()
      expect(openPracticeCommand).toHaveBeenCalledOnce()
      const row = wrapper.get('[data-testid="learn-canvas-check-practice-collapsed"]')
      expect(row.get('[data-testid="learn-canvas-check-practice-open-error"]').text()).toBe('Could not load support. Try again.')
      await row.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(openPracticeCommand).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-open-error"]').exists()).toBe(false)
    })

    it('keeps an open practice answer through the switch from pending to a passed result', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Habitat sets the range.')
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      teachingData.value = teachingAvailable({ lesson: null })
      await flushPromises()
      expect(receiptKind(wrapper)).toBe('passed')
      const field = wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').element as HTMLTextAreaElement
      expect(field.value).toBe('Habitat sets the range.')
      expect(JSON.parse(sessionStorage.getItem(`learn-response:owner_1:thread_1:practice:${OPPORTUNITY}`)!).response).toBe('Habitat sets the range.')
      expect(wrapper.findAll('button').filter(button => button.classes().includes('bg-primary') && button.classes().includes('rounded-xl'))).toHaveLength(1)
      teachingData.value = teachingAvailable({ lesson: null, practice: null })
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-answer"]').exists()).toBe(false)
    })

    it('retries publication once authority returns after a denial, without looping', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const publishing = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' }, help: null } })
      teachingData.value = publishing()
      publishFeedbackCommand
        .mockImplementationOnce(async () => { teachingData.value = unavailableTeaching('test_open'); return teachingData.value })
        .mockImplementationOnce(async () => { teachingData.value = teachingAvailable({ lesson: null, practice: null }); return teachingData.value })
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(publishFeedbackCommand).toHaveBeenCalledOnce())
      await flushPromises()
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(false)
      teachingData.value = publishing()
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(true))
      expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
      expect(openPracticeCommand).not.toHaveBeenCalled()
    })

    it('stops retrying publication after a bounded number of attempts', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const publishing = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' }, help: null } })
      teachingData.value = publishing()
      publishFeedbackCommand.mockImplementation(async () => unavailableTeaching('test_open'))
      await mountCheck()
      for (let round = 0; round < 5; round++) {
        await flushPromises()
        teachingData.value = unavailableTeaching('test_open')
        await flushPromises()
        teachingData.value = publishing()
      }
      await flushPromises()
      expect(publishFeedbackCommand).toHaveBeenCalledTimes(3)
    })

    it('sends Today actions to Today and Learn exits to Learn', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      const passed = await mountCheck()
      await passed.get('[data-testid="learn-canvas-check-continue"]').trigger('click')
      expect(passed.emitted('today')).toHaveLength(1)
      expect(passed.emitted('leave')).toBeUndefined()
      assessmentData.value = ready()
      const entry = await mountCheck({ canvas: serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', awaitingStart: true }) })
      await entry.get('[data-testid="learn-canvas-check-leave"]').trigger('click')
      expect(entry.emitted('leave')).toHaveLength(1)
      expect(entry.emitted('today')).toBeUndefined()
    })

    const publishingRead = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
      feedback: null, lesson: null, practice: null, availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' }, help: null } })
    const deferred = <T>() => {
      let resolve!: (value: T) => void
      let reject!: (cause: unknown) => void
      const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
      return { promise, resolve, reject }
    }

    it('recovers publication that returned to publishing while a request was in flight, within the bound', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      teachingData.value = publishingRead()
      const first = deferred<unknown>()
      publishFeedbackCommand.mockImplementationOnce(() => first.promise).mockImplementation(async () => teachingData.value)
      const wrapper = await mountCheck()
      await vi.waitFor(() => expect(publishFeedbackCommand).toHaveBeenCalledOnce())
      teachingData.value = unavailableTeaching('test_open')
      await flushPromises()
      teachingData.value = publishingRead()
      await flushPromises()
      expect(publishFeedbackCommand).toHaveBeenCalledOnce()
      first.resolve(unavailableTeaching('test_open'))
      await vi.waitFor(() => expect(publishFeedbackCommand).toHaveBeenCalledTimes(2))
      await flushPromises()
      expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
      for (let round = 0; round < 4; round++) {
        teachingData.value = unavailableTeaching('test_open')
        await flushPromises()
        teachingData.value = publishingRead()
        await flushPromises()
      }
      expect(publishFeedbackCommand).toHaveBeenCalledTimes(3)
      expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-feedback-unavailable"]').text()).toBe('Feedback isn’t available right now.')
    })

    it('scores a sealed answer whose phase arrived while another command was busy', async () => {
      const pending = deferred<unknown>()
      accept.mockImplementationOnce(() => pending.promise)
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
      assessmentData.value = assessment('submitted_sealed', SUBMISSION, 3)
      await flushPromises()
      expect(score).not.toHaveBeenCalled()
      pending.reject(new Error('network'))
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
      expect(score.mock.calls[0]![0]).toMatchObject({ threadId: 'thread_1', activityId: 'activity_1', submissionId: SUBMISSION })
    })

    it('still makes its one automatic practice opening after a manual opening settles', async () => {
      assessmentData.value = sealed('reconciliation_required')
      workData.value = workState()
      const notOpened = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' }, help: null } })
      teachingData.value = notOpened()
      const manual = deferred<unknown>()
      openPracticeCommand.mockImplementationOnce(() => manual.promise)
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(openPracticeCommand).toHaveBeenCalledOnce())
      assessmentData.value = sealed('scoring_pending')
      await flushPromises()
      expect(openPracticeCommand).toHaveBeenCalledOnce()
      manual.resolve(unavailableTeaching('test_open'))
      await vi.waitFor(() => expect(openPracticeCommand).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      await flushPromises()
      expect(openPracticeCommand).toHaveBeenCalledTimes(2)
    })

    it('keeps focus in practice input when a result arrives, and announces it', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      const wrapper = await mountCheck()
      const field = wrapper.get('[data-testid="learn-canvas-check-practice-answer"]')
      ;(field.element as HTMLTextAreaElement).focus()
      await field.setValue('Habitat sets')
      expect(document.activeElement).toBe(field.element)
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      teachingData.value = teachingAvailable({ lesson: null })
      await flushPromises()
      await nextTick()
      expect(receiptKind(wrapper)).toBe('passed')
      expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').element)
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe('Passed: you still had it')
    })

    it('moves focus to an arriving result when nothing in the check has focus', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      ;(document.activeElement as HTMLElement | null)?.blur()
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Not yet: part of this slipped'))
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe('Not yet: part of this slipped')
    })

    it.each([
      ['about_a_week', 'A check on last week’s work'],
      ['about_a_month', 'A check on work from about a month ago'],
      ['this_session', 'A check on this topic'],
      ['earlier', 'A check on an earlier topic'],
      ['retained', 'A check on an earlier topic'],
      ['a_future_class', 'A check on an earlier topic'],
    ])('heads the entry from the server timing %s', async (timing, heading) => {
      assessmentData.value = ready()
      deliveryData.value = null
      const base = serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', awaitingStart: true })
      const projection = { ...base, assessment: { ...base.assessment, checkTiming: { version: 'learn-v2.canvas-check-timing.v1', timing } } }
      const wrapper = await mountCheck({ canvas: projection })
      const entry = wrapper.get('[data-testid="learn-canvas-check-entry"]')
      const title = entry.get('h2')
      expect(title.text()).toBe(heading)
      expect(entry.attributes('aria-labelledby')).toBe(title.attributes('id'))
    })

    it.each([
      ['an ordinary application check', () => serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'test_open', timing: null, purpose: null })],
      ['a not-admitted projection that carries a measurement purpose', () => serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', timing: null, delivered: false })],
      ['a receipt without a measurement purpose', () => serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'invalid', receipt: serverCheckReceipt({ reference: 'r', state: 'closed', answer: ANSWER, purpose: null, timing: null, postSealOpportunityId: null }) })],
    ])('keeps the dev Canvas for %s and reads no check state', async (_name, projection) => {
      const wrapper = await mountCheck({ canvas: projection() })
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(true)
      expect(wrapper.text()).not.toMatch(/A check on/)
      expect(subscribed('getAssessmentState')).toBe(false)
      expect(subscribed('getPostSealTeaching')).toBe(false)
    })

    it.each(['measurement_cold', 'measurement_delayed', 'retained_transfer'] as const)('gives a Canvas-native %s check the check experience without Today timing', async (purpose) => {
      const projection = serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'test_open', timing: null, purpose })
      expect(projection.assessment).not.toHaveProperty('checkTiming')
      const wrapper = await mountCheck({ canvas: projection })
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="learn-canvas-check-question"]').text()).toContain('Explain why both results make sense.')
      expect(wrapper.text()).not.toMatch(/measurement|retained|transfer|cold|delayed/i)
    })

    it.each([
      ['no timing', null],
      ['malformed timing', { version: 'learn-v2.canvas-check-timing.v0', timing: 'about_a_week' }],
    ])('uses the generic heading for a measurement check with %s', async (_name, checkTiming) => {
      assessmentData.value = ready()
      deliveryData.value = null
      const base = serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', timing: null, awaitingStart: true })
      const wrapper = await mountCheck({ canvas: { ...base, assessment: checkTiming ? { ...base.assessment, checkTiming } : base.assessment } })
      const entry = wrapper.get('[data-testid="learn-canvas-check-entry"]')
      expect(entry.get('h2').text()).toBe('A check on an earlier topic')
      expect(entry.attributes('aria-labelledby')).toBe(entry.get('h2').attributes('id'))
    })

    it.each([
      ['saved_scoring', 'saved'],
      ['result_unconfirmed', 'unconfirmed'],
      ['closed', 'invalid'],
    ] as const)('renders a frozen-cohort %s receipt after rollback as a check, with no post-seal reads', async (state, kind) => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = null
      teachingData.value = null
      const receipt = serverCheckReceipt({ reference: 'frozen_ref', state, answer: ANSWER, confidence: 3, timing: null, postSealOpportunityId: null })
      expect(receipt).not.toHaveProperty('checkTiming')
      expect(receipt).not.toHaveProperty('postSealReference')
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'scoring_pending', receipt }) })
      expect(wrapper.find('[data-testid="learn-canvas-check"]').exists()).toBe(true)
      expect(receiptKind(wrapper)).toBe(kind)
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      if (state !== 'saved_scoring') {
        expect(subscribed('getAssessmentState')).toBe(false)
        expect(subscribed('getPostSealTeaching')).toBe(false)
      }
    })

    it('opens practice from an unconfirmed receipt through its post-seal reference only', async () => {
      const receipt = serverCheckReceipt({ reference: 'check_ref_9', state: 'result_unconfirmed', answer: ANSWER, confidence: 4, postSealOpportunityId: 'opportunity_9' })
      teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: 'opportunity_9',
        feedback: null, lesson: null, practice: null, availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' }, help: null } })
      openPracticeCommand.mockImplementation(async () => {
        teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: 'opportunity_9',
          feedback: null, lesson: null, practice, availability: { feedback: 'scoring_pending', practice: { status: 'available' }, help: helpOpen } })
        return teachingData.value
      })
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: 'opportunity_9', phase: 'reconciliation_required', receipt }) })
      expect(receiptKind(wrapper)).toBe('unconfirmed')
      const reads = subscriptions.mock.calls.filter(([name]) => String(name).includes('getPostSealTeaching')).map(([, args]) => args)
      expect(reads.map(args => learnPostSealTeachingReferenceSchema.parse(args))).toContainEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: 'opportunity_9' })
      expect(openPracticeCommand).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(true))
      expect(learnPostSealTeachingReferenceSchema.parse(openPracticeCommand.mock.calls[0]![0])).toEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: 'opportunity_9' })
      expect(wrapper.get('[data-testid="learn-canvas-check-practice"]').text()).not.toContain('How sure are you?')
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(authorizePractice).toHaveBeenCalledOnce())
      expect(learnAuthorizePracticeAssistanceSchema.parse(authorizePractice.mock.calls[0]![0])).toMatchObject({ assessmentOpportunityId: 'opportunity_9', target: { responseSlotId: 'slot_1' } })
      expect(subscribed('getAssessmentState')).toBe(false)
      expect(wrapper.text()).not.toContain('Passed')
    })

    it.each([
      ['the read is unavailable', () => unavailableTeaching('evidence_unavailable')],
      ['practice is unavailable', () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: 'opportunity_9',
        feedback: null, lesson: null, practice: null, availability: { feedback: 'unavailable', practice: { status: 'unavailable', reasonCode: 'disclosure_unknown' }, help: null } })],
    ])('offers no practice on a closed receipt when %s', async (_name, read) => {
      teachingData.value = read()
      const receipt = serverCheckReceipt({ reference: 'check_ref_9', state: 'closed', answer: ANSWER, postSealOpportunityId: 'opportunity_9' })
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: 'opportunity_9', phase: 'invalid', receipt }) })
      await flushPromises()
      expect(receiptKind(wrapper)).toBe('invalid')
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-collapsed"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice"]').exists()).toBe(false)
      expect(openPracticeCommand).not.toHaveBeenCalled()
    })

    it('makes no post-seal reads for a receipt without a post-seal reference', async () => {
      const receipt = serverCheckReceipt({ reference: 'check_ref_9', state: 'result_unconfirmed', answer: ANSWER, postSealOpportunityId: null })
      const wrapper = await mountCheck({ canvas: serverSavedCheckCanvas({ opportunityId: 'opportunity_9', phase: 'reconciliation_required', receipt }) })
      expect(receiptKind(wrapper)).toBe('unconfirmed')
      expect(subscribed('getPostSealTeaching')).toBe(false)
      expect(wrapper.find('[data-testid="learn-canvas-check-practice-collapsed"]').exists()).toBe(false)
    })
  })

  describe('status text and citations', () => {
    it('names the waiting state in foreground text beside the warning spinner', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      const line = wrapper.get('[data-testid="learn-canvas-check-receipt-status"] > div')
      expect(line.text()).toBe('Getting your result. It will appear here.')
      expect(line.classes()).toContain('text-foreground')
      expect(line.classes()).not.toContain('text-muted-foreground')
      expect(line.get('svg').classes()).toContain('text-[var(--learn-attention)]')
    })

    it('names feedback publishing in foreground text beside the warning spinner', async () => {
      assessmentData.value = scored('scored_pass')
      resultData.value = result(['pass'])
      workData.value = workState()
      teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' }, help: null } })
      publishFeedbackCommand.mockImplementation(async () => teachingData.value)
      const wrapper = await mountCheck()
      const line = wrapper.get('[data-testid="learn-canvas-check-feedback-publishing"]')
      expect(line.classes()).toContain('text-foreground')
      expect(line.classes()).not.toContain('text-muted-foreground')
      expect(line.get('svg').classes()).toContain('text-[var(--learn-attention)]')
    })

    it('keeps each first citation badge attached to the word before it', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const extra = { sourceRef: 'source_2', label: 'Lab handout' }
      teachingData.value = teachingAvailable({ feedback: { ...feedback, text: 'You explained both results.  ', citations: [feedback.citations[0], extra] }, lesson: { ...lesson, citations: [lesson.citations[0], extra] } })
      const wrapper = await mountCheck()
      const paragraph = wrapper.get('[data-testid="learn-canvas-check-feedback"]')
      const joined = paragraph.get('span.whitespace-nowrap')
      expect(joined.text()).toBe('results.1')
      expect(joined.get('button').attributes('aria-label')).toBe('Source 1: Biology notes')
      expect(paragraph.findAll('button').map(button => button.attributes('aria-label'))).toEqual(['Source 1: Biology notes', 'Source 2: Lab handout'])
      expect(paragraph.text()).toBe('You explained both results.12')
      const lessonJoined = wrapper.get('[data-testid="learn-canvas-check-lesson"] span.whitespace-nowrap')
      expect(lessonJoined.text()).toBe('range.1')
      expect(wrapper.get('[data-testid="learn-canvas-check-lesson"]').text()).toContain('Every enzyme has a range.12')
    })
  })

  describe('stable identity and stale command responses', () => {
    const later = <T>() => {
      let resolve!: (value: T) => void
      let reject!: (cause: unknown) => void
      const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
      return { promise, resolve, reject }
    }
    const savedProjection = (state: 'saved_scoring' | 'result_unconfirmed' | 'closed', options: { postSeal?: string | null, opportunityId?: string, reference?: string, submissionId?: string } = {}) => {
      const opportunityId = options.opportunityId ?? OPPORTUNITY
      const receipt = serverCheckReceipt({ reference: options.reference ?? 'check_ref_1', state, answer: ANSWER, confidence: 4, submissionId: options.submissionId ?? SUBMISSION,
        postSealOpportunityId: options.postSeal === undefined ? opportunityId : options.postSeal })
      return serverSavedCheckCanvas({ opportunityId, phase: state === 'saved_scoring' ? 'scoring_pending' : state === 'closed' ? 'invalid' : 'reconciliation_required', receipt })
    }

    it('keeps the check mounted with practice, draft and focus through saved_scoring, receipt-only unconfirmed and closed projections', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      const wrapper = await mountCheck({ canvas: savedProjection('saved_scoring') })
      const check = wrapper.get('[data-testid="learn-canvas-check"]').element
      const field = wrapper.get('[data-testid="learn-canvas-check-practice-answer"]')
      ;(field.element as HTMLTextAreaElement).focus()
      await field.setValue('Habitat sets the range')
      const reads = () => subscriptions.mock.calls.filter(([name]) => String(name).includes('getAssessmentState')).length
      const before = reads()
      for (const state of ['result_unconfirmed', 'closed'] as const) {
        const projection = savedProjection(state)
        expect(projection).not.toHaveProperty('assessment')
        await wrapper.setProps({ canvas: projection })
        await flushPromises()
        expect(wrapper.get('[data-testid="learn-canvas-check"]').element).toBe(check)
        const current = wrapper.get('[data-testid="learn-canvas-check-practice-answer"]')
        expect(current.element).toBe(field.element)
        expect((current.element as HTMLTextAreaElement).value).toBe('Habitat sets the range')
        expect(document.activeElement).toBe(field.element)
      }
      expect(receiptKind(wrapper)).toBe('invalid')
      expect(reads()).toBe(before)
    })

    it.each([
      ['result_unconfirmed', 'We couldn’t confirm your result', 'opportunity_1'],
      ['result_unconfirmed', 'We couldn’t confirm your result', null],
      ['closed', 'This check won’t count', 'opportunity_1'],
      ['closed', 'This check won’t count', null],
    ] as const)('lands a live check that jumps straight to a %s receipt on the announced receipt and clears its draft (%#)', async (state, title, postSeal) => {
      teachingData.value = unavailableTeaching('test_open')
      const wrapper = await mountCheck()
      const check = wrapper.get('[data-testid="learn-canvas-check"]').element
      const field = wrapper.get('[data-testid="learn-canvas-check-answer"]')
      ;(field.element as HTMLTextAreaElement).focus()
      await field.setValue('Half an answer')
      await nextTick()
      expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull()
      oneShotQuery.mockResolvedValue(workState({ body: { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }, validity: { policyVersion: 'p', status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['evidence_unavailable'] }, eligibility: 'excluded' }))
      const projection = savedProjection(state, { postSeal })
      expect(projection).not.toHaveProperty('assessment')
      await wrapper.setProps({ canvas: projection })
      await flushPromises()
      expect(receiptKind(wrapper)).toBe(state === 'closed' ? 'invalid' : 'unconfirmed')
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe(title))
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe(title)
      await vi.waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull())
      expect(wrapper.get('[data-testid="learn-canvas-check"]').element).toBe(check)
      expect(oneShotQuery).not.toHaveBeenCalled()
    })

    it('keys check identity on checkReference alone across live, awaiting-start, saved, legacy receipt-only, and replacement transitions', async () => {
      const [{ useStableCheckIdentity }, { bindCanvasCheckProjection }] = await Promise.all([
        import('~/composables/useCanvasCheck'),
        import('~/utils/learn-canvas-check'),
      ])
      const current = shallowRef<ReturnType<typeof bindCanvasCheckProjection>>(
        bindCanvasCheckProjection(serverAssessmentCanvas({ opportunityId: OPPORTUNITY, checkReference: 'check_ref_1', phase: 'ready', awaitingStart: true })),
      )
      let identity!: ReturnType<typeof useStableCheckIdentity>
      const probe = await mountSuspended(defineComponent({ setup() {
        identity = useStableCheckIdentity(() => current.value)
        return () => h('div')
      } }))
      wrappers.push(probe)
      const initial = identity.value
      expect(initial).toBe('reference:check_ref_1')

      current.value = bindCanvasCheckProjection(serverAssessmentCanvas({ opportunityId: OPPORTUNITY, checkReference: 'check_ref_1', phase: 'test_open' }))
      expect(identity.value).toBe(initial)

      current.value = bindCanvasCheckProjection(savedProjection('saved_scoring', { postSeal: null, reference: 'check_ref_1' }))
      expect(identity.value).toBe(initial)

      for (const state of ['result_unconfirmed', 'closed'] as const) {
        current.value = bindCanvasCheckProjection(serverAssessmentCanvas({ opportunityId: OPPORTUNITY, checkReference: 'check_ref_1', phase: 'test_open' }))
        expect(identity.value).toBe(initial)
        const legacyReceiptOnly = savedProjection(state, { postSeal: null, reference: 'check_ref_1' })
        expect(legacyReceiptOnly).not.toHaveProperty('assessment')
        expect(legacyReceiptOnly.checkReceipt).not.toHaveProperty('postSealReference')
        current.value = bindCanvasCheckProjection(legacyReceiptOnly)
        expect(identity.value).toBe(initial)
      }

      current.value = bindCanvasCheckProjection(savedProjection('result_unconfirmed', { postSeal: null, opportunityId: 'opportunity_2', reference: 'check_ref_2', submissionId: 'submission_2' }))
      expect(identity.value).toBe('reference:check_ref_2')
      expect(identity.value).not.toBe(initial)

      current.value = null
      expect(identity.value).toBeNull()
    })

    it('clears the prior check draft on remount when a replacement check arrives after server acceptance', async () => {
      const wrapper = await mountCheck()
      const check = wrapper.get('[data-testid="learn-canvas-check"]').element
      await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue('Half an answer')
      await nextTick()
      expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull()
      oneShotQuery.mockResolvedValue(workState({ body: { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }, validity: { policyVersion: 'p', status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['evidence_unavailable'] }, eligibility: 'excluded' }))
      await wrapper.setProps({ canvas: savedProjection('result_unconfirmed', { postSeal: null, opportunityId: 'opportunity_2', reference: 'check_ref_2', submissionId: 'submission_2' }) })
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check"]').element).not.toBe(check)
      await vi.waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull())
      expect(getFunctionName(oneShotQuery.mock.calls[0]![0])).toBe('learnV2Responses:getResponseState')
      expect(oneShotQuery).toHaveBeenCalledWith(expect.anything(), { version: LEARN_V2_PUBLIC_API_VERSION, target: { assessmentOpportunityId: OPPORTUNITY } })
    })

    it('keeps an unsubmitted draft when a remount finds the check still open on the server', async () => {
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue('Half an answer')
      await nextTick()
      oneShotQuery.mockResolvedValue({ version: LEARN_V2_PUBLIC_API_VERSION, status: 'available', target: { assessmentOpportunityId: OPPORTUNITY }, revision: 2, state: 'open', work: null })
      await wrapper.setProps({ canvas: savedProjection('result_unconfirmed', { postSeal: null, opportunityId: 'opportunity_2', reference: 'check_ref_2', submissionId: 'submission_2' }) })
      await flushPromises()
      await vi.waitFor(() => expect(oneShotQuery).toHaveBeenCalled())
      await flushPromises()
      expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!).response).toBe('Half an answer')
    })

    it('keeps a frozen receipt mounted through its reference and submission, and remounts for a replacement check', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck({ canvas: savedProjection('saved_scoring', { postSeal: null }) })
      const check = wrapper.get('[data-testid="learn-canvas-check"]').element
      await wrapper.setProps({ canvas: savedProjection('result_unconfirmed', { postSeal: null }) })
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check"]').element).toBe(check)
      expect(receiptKind(wrapper)).toBe('unconfirmed')
      await wrapper.setProps({ canvas: savedProjection('result_unconfirmed', { postSeal: null, opportunityId: 'opportunity_2', reference: 'check_ref_2', submissionId: 'submission_2' }) })
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-canvas-check"]').element).not.toBe(check)
    })

    it('ignores a late Start refusal once the projection has moved on', async () => {
      assessmentData.value = ready()
      deliveryData.value = null
      const pending = later<unknown>()
      attach.mockImplementationOnce(() => pending.promise)
      const wrapper = await mountCheck({ canvas: serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', awaitingStart: true }) })
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce())
      const moved = serverAssessmentCanvas({ opportunityId: OPPORTUNITY, phase: 'ready', awaitingStart: true })
      await wrapper.setProps({ canvas: { ...moved, session: { ...moved.session, revision: 3 } } })
      await flushPromises()
      pending.resolve({ kind: 'not_admitted', reasonCode: 'session_unavailable', observations: 'no_observations' })
      await flushPromises()
      expect(wrapper.text()).not.toContain('This check isn’t available right now.')
      expect(wrapper.get('[data-testid="learn-canvas-check-start"]').exists()).toBe(true)
      await wrapper.get('[data-testid="learn-canvas-check-start"]').trigger('click')
      await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(2))
      expect(attach.mock.calls[1]![0]).toMatchObject({ expectedSessionRevision: 3 })
    })

    it('keeps submit and score failures from overwriting a sealed or advanced server state', async () => {
      const [{ useCanvasCheck }, { canvasCheckBinding }] = await Promise.all([import('~/composables/useCanvasCheck'), import('~/utils/learn-canvas-check')])
      let check!: ReturnType<typeof useCanvasCheck>
      const pending = later<unknown>()
      accept.mockImplementationOnce(() => pending.promise)
      const probe = await mountSuspended(defineComponent({ setup() {
        check = useCanvasCheck({ ownerId: 'owner_1', threadId: 'thread_1', binding: () => canvasCheckBinding(liveProjection() as never)!, isOnline })
        return () => h('div')
      } }))
      wrappers.push(probe)
      check.answer.value = ANSWER
      check.confidence.value = 3
      const submitted = check.submit()
      await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
      assessmentData.value = sealed('scoring_pending')
      await flushPromises()
      pending.reject(new Error('network'))
      await submitted
      expect(check.submitFailure.value).toBeNull()

      const scoring = later<unknown>()
      score.mockImplementationOnce(() => scoring.promise)
      assessmentData.value = assessment('submitted_sealed', SUBMISSION, 3)
      await vi.waitFor(() => expect(score).toHaveBeenCalledOnce())
      assessmentData.value = sealed('scoring_pending')
      await flushPromises()
      scoring.resolve({ kind: 'denied', code: 'adaptive_submission_unavailable', message: 'Canvas scoring is unavailable.', retryable: false })
      await flushPromises()
      expect(check.view.value).toMatchObject({ kind: 'receipt', receipt: 'saved' })
    })

    it('ignores a late practice-opening refusal once the server shows practice open', async () => {
      const [{ useCanvasCheck }, { canvasCheckBinding }] = await Promise.all([import('~/composables/useCanvasCheck'), import('~/utils/learn-canvas-check')])
      let check!: ReturnType<typeof useCanvasCheck>
      assessmentData.value = sealed('reconciliation_required')
      workData.value = workState()
      teachingData.value = learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
        feedback: null, lesson: null, practice: null, availability: { feedback: 'scoring_pending', practice: { status: 'not_opened' }, help: null } })
      const pending = later<unknown>()
      openPracticeCommand.mockImplementationOnce(() => pending.promise)
      const probe = await mountSuspended(defineComponent({ setup() {
        check = useCanvasCheck({ ownerId: 'owner_1', threadId: 'thread_1', binding: () => canvasCheckBinding(liveProjection() as never)!, isOnline })
        return () => h('div')
      } }))
      wrappers.push(probe)
      await flushPromises()
      const opening = check.openPractice()
      await vi.waitFor(() => expect(openPracticeCommand).toHaveBeenCalledOnce())
      teachingData.value = teachingAvailable({ feedback: null, lesson: null })
      await flushPromises()
      pending.resolve(unavailableTeaching('test_open'))
      expect(await opening).toBe(true)
      expect(check.practiceOpenFailed.value).toBe(false)
      expect(check.practice.value).not.toBeNull()
    })
  })

  describe('content labels', () => {
    const label = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-testid="learn-canvas-check-${name}-label"]`)
    const expectForegroundLabel = (wrapper: VueWrapper, name: string, text: string) => {
      expect(label(wrapper, name).text().replace(/\s+/g, ' ')).toBe(text)
      expect(label(wrapper, name).classes()).toContain('text-foreground')
      expect(label(wrapper, name).classes().some(name => name.includes('learn-attention') || name.includes('destructive') || name.includes('primary') || name.includes('green'))).toBe(false)
    }
    const expectNoCodes = (wrapper: VueWrapper) => expect(wrapper.text()).not.toMatch(/\bT[012]\b/)
    async function mountResult(phase: 'scored_pass' | 'scored_fail', teaching: Record<string, unknown>) {
      teachingData.value = teachingAvailable(teaching)
      assessmentData.value = scored(phase)
      resultData.value = result([phase === 'scored_pass' ? 'pass' : 'needs_review'])
      workData.value = workState()
      return await mountCheck()
    }
    async function mountPractice(tier: 'T0' | 'T2') {
      teachingData.value = teachingAvailable({ feedback: null, lesson: null, practice: { ...practice, tier } })
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      return await mountCheck()
    }

    it('adds the web label to the feedback caption as its own element', async () => {
      const wrapper = await mountResult('scored_pass', { feedback: { ...feedback, tier: 'T1' } })
      expectForegroundLabel(wrapper, 'feedback', 'from the web, not yet verified')
      expect(wrapper.get('[data-testid="learn-canvas-check-feedback-caption"]').text()).toBe('Feedback on your answer · from the web, not yet verified')
      const feedbackText = wrapper.get('[data-testid="learn-canvas-check-feedback"]')
      expect(feedbackText.text()).not.toContain('from the web')
      expect(label(wrapper, 'feedback').element.compareDocumentPosition(feedbackText.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expectNoCodes(wrapper)
    })

    it('shows no mark on source-checked feedback', async () => {
      const wrapper = await mountResult('scored_pass', { feedback: { ...feedback, tier: 'T0' } })
      expect(label(wrapper, 'feedback').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-feedback-caption"]').text()).toBe('Feedback on your answer')
      expectNoCodes(wrapper)
    })

    it('labels a web lesson above its text', async () => {
      const wrapper = await mountResult('scored_fail', { lesson: { ...lesson, tier: 'T1' } })
      expectForegroundLabel(wrapper, 'lesson', 'From the web, not yet verified')
      const card = wrapper.get('[data-testid="learn-canvas-check-lesson"]')
      expect(card.findAll('p').find(node => node.text().startsWith('Every enzyme'))!.text()).not.toContain('From the web')
      expect(label(wrapper, 'lesson').element.compareDocumentPosition(card.findAll('p').find(node => node.text().startsWith('Every enzyme'))!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expectNoCodes(wrapper)
    })

    it('shows no mark on a source-checked lesson', async () => {
      const wrapper = await mountResult('scored_fail', { lesson: { ...lesson, tier: 'T0' } })
      expect(label(wrapper, 'lesson').exists()).toBe(false)
      expectNoCodes(wrapper)
    })

    it('labels a Budds-written practice prompt above its text', async () => {
      const wrapper = await mountPractice('T2')
      expectForegroundLabel(wrapper, 'practice', 'Written by Budds, not source-checked')
      const prompt = wrapper.get('[data-testid="learn-canvas-check-practice-prompt"]')
      expect(prompt.text()).toBe(practice.prompt)
      expect(prompt.classes()).toContain('mt-2')
      expect(label(wrapper, 'practice').get('span').classes()).toContain('whitespace-nowrap')
      expect(label(wrapper, 'practice').element.compareDocumentPosition(prompt.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expectNoCodes(wrapper)
    })

    it('shows no mark on a source-checked practice prompt', async () => {
      const wrapper = await mountPractice('T0')
      expect(label(wrapper, 'practice').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-practice-prompt"]').classes()).toContain('mt-4')
      expectNoCodes(wrapper)
    })

    it('labels a Budds-written worked example only once it arrives', async () => {
      const wrapper = await mountPractice('T0')
      expect(label(wrapper, 'worked').exists()).toBe(false)
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(true))
      expectForegroundLabel(wrapper, 'worked', 'Worked example · written by Budds, not source-checked')
      expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(WORKED)
      expect(label(wrapper, 'practice').exists()).toBe(false)
      expectNoCodes(wrapper)
    })

    it('shows no mark on a source-checked worked example', async () => {
      authorizePractice.mockReset().mockResolvedValue(helpAuthorized('worked_example', WORKED, 1, 'T0'))
      const wrapper = await mountPractice('T0')
      await wrapper.get('[data-testid="learn-canvas-check-worked-example"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-assistance"]').exists()).toBe(true))
      expect(label(wrapper, 'worked').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').classes()).not.toContain('mt-1')
      expectNoCodes(wrapper)
    })

    it('shows no mark on a hint, even under a Budds-written prompt', async () => {
      const wrapper = await mountPractice('T2')
      await wrapper.get('[data-testid="learn-canvas-check-hint"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-canvas-check-assistance"]').text()).toBe(HINT))
      expect(label(wrapper, 'worked').exists()).toBe(false)
      expectForegroundLabel(wrapper, 'practice', 'Written by Budds, not source-checked')
      expectNoCodes(wrapper)
    })

    it('reads the labels from the server tier, not from the check result', async () => {
      const wrapper = await mountResult('scored_fail', { feedback: { ...feedback, tier: 'T0' }, lesson: { ...lesson, tier: 'T1' } })
      expect(label(wrapper, 'feedback').exists()).toBe(false)
      expect(label(wrapper, 'lesson').exists()).toBe(true)
    })
  })

  describe('refresh and draft buffer', () => {
    it('restores the same question and draft with a neutral notice', async () => {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ response: 'Half an answer', confidence: 2, savedAt: Date.now() }))
      const wrapper = await mountCheck()
      await nextTick()
      const notice = wrapper.get('[data-testid="learn-canvas-check-restored"]')
      expect(notice.attributes('role')).toBe('status')
      expect(notice.attributes('data-tone')).toBe('neutral')
      expect(notice.text()).toContain('Same check, same question')
      expect((wrapper.get('[data-testid="learn-canvas-check-answer"]').element as HTMLTextAreaElement).value).toBe('Half an answer')
      expect((wrapper.get('[data-testid="learn-canvas-check-confidence-2"]').element as HTMLInputElement).checked).toBe(true)
      expect(wrapper.get('[data-testid="learn-canvas-check-question"]').text()).toContain('Explain why both results make sense.')
      expect(todayCommands).not.toHaveBeenCalled()
    })

    it('shows no restored notice without a stored draft', async () => {
      const wrapper = await mountCheck()
      expect(wrapper.find('[data-testid="learn-canvas-check-restored"]').exists()).toBe(false)
    })

    it('buffers the draft under an owner-scoped key cleared by sign-out', async () => {
      const wrapper = await mountCheck()
      await wrapper.get('[data-testid="learn-canvas-check-answer"]').setValue('In progress')
      await nextTick()
      expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!).response).toBe('In progress')
      expect(DRAFT_KEY.startsWith('learn-response:')).toBe(true)
    })

    it('clears the draft on authoritative acceptance', async () => {
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await nextTick()
      expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull()
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull())
    })

    it('keeps the draft when the submission is rejected', async () => {
      accept.mockResolvedValueOnce(rejectedReceipt('stale_revision'))
      const wrapper = await mountCheck()
      await fillAnswer(wrapper)
      await nextTick()
      await wrapper.get('[data-testid="learn-canvas-check-submit"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check-submit-error"]').exists()).toBe(true))
      expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull()
    })

    it('clears a stale draft when the server already holds the sealed answer', async () => {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ response: 'Old draft', confidence: 2, savedAt: Date.now() }))
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull()
      expect(wrapper.get('[data-testid="learn-canvas-check-saved-answer"]').text()).toContain(ANSWER)
      expect(wrapper.text()).not.toContain('Old draft')
    })

    it('shows the loading state while a sealed projection has not named its answer yet', async () => {
      assessmentData.value = assessment('scoring_pending', null, 3)
      const wrapper = await mountCheck()
      expect(wrapper.get('[data-testid="learn-canvas-check-loading"]').attributes('role')).toBe('status')
      expect(wrapper.find('[data-testid="learn-canvas-check-open"]').exists()).toBe(false)
    })
  })

  describe('arriving at a result and settling feedback', () => {
    const closedProjection = () => serverSavedCheckCanvas({ opportunityId: OPPORTUNITY, phase: 'invalid',
      receipt: serverCheckReceipt({ reference: 'check_ref_1', state: 'closed', answer: ANSWER, confidence: 4, submissionId: SUBMISSION, postSealOpportunityId: OPPORTUNITY }) })
    const publishingRead = () => learnPostSealTeachingSchema.parse({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'available', assessmentOpportunityId: OPPORTUNITY,
      feedback: null, lesson: null, practice: null, availability: { feedback: 'feedback_publishing', practice: { status: 'not_opened' }, help: null } })
    const announcers = (text: string) => [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].filter(element => element.textContent?.includes(text))

    it.each([
      ['passed', 'Passed: you still had it'],
      ['not_yet', 'Not yet: part of this slipped'],
      ['invalid', 'This check won’t count'],
    ] as const)('focuses and announces a %s receipt the check opens on, once', async (kind, title) => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      workData.value = workState()
      let props: Record<string, unknown> = {}
      if (kind === 'invalid') {
        teachingData.value = unavailableTeaching('test_open')
        props = { canvas: closedProjection() }
      }
      else {
        assessmentData.value = scored(kind === 'passed' ? 'scored_pass' : 'scored_fail')
        resultData.value = result([kind === 'passed' ? 'pass' : 'needs_review'])
      }
      const wrapper = await mountCheck(props)
      expect(receiptKind(wrapper)).toBe(kind)
      const heading = wrapper.get('[data-testid="learn-canvas-check-receipt"] h2')
      expect(heading.text()).toBe(title)
      await vi.waitFor(() => expect(document.activeElement).toBe(heading.element))
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe(title)
      expect(announcers(title)).toHaveLength(1)
      expect(wrapper.get('[data-testid="learn-canvas-check-receipt-status"]').attributes('role')).toBeUndefined()
    })

    it('leaves focus alone when arriving on a saved receipt', async () => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      await flushPromises()
      expect(receiptKind(wrapper)).toBe('saved')
      expect(document.activeElement).toBe(document.body)
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe('')
    })

    it('announces a receipt that changes in place exactly once, from the notice region', async () => {
      assessmentData.value = sealed('scoring_pending')
      workData.value = workState()
      const wrapper = await mountCheck()
      expect(receiptKind(wrapper)).toBe('saved')
      assessmentData.value = sealed('retryable_failure')
      await flushPromises()
      expect(receiptKind(wrapper)).toBe('scoring_failed')
      expect(wrapper.get('p.sr-only[aria-live="polite"]').text()).toBe('Scoring stopped before it finished')
      expect(announcers('Scoring stopped before it finished')).toHaveLength(1)
    })

    async function mountWithHeldPublish() {
      let release!: () => void
      publishFeedbackCommand.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(teachingData.value) }))
      const wrapper = await mountCheck()
      await flushPromises()
      expect(publishFeedbackCommand).toHaveBeenCalledOnce()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      return { wrapper, release }
    }

    it('settles feedback that stays publishing after three attempts to a plain line, and lets Not yet go back to Today', async () => {
      try {
        assessmentData.value = scored('scored_fail')
        resultData.value = result(['needs_review'])
        workData.value = workState()
        teachingData.value = publishingRead()
        publishFeedbackCommand.mockImplementation(async () => teachingData.value)
        const { wrapper, release } = await mountWithHeldPublish()
        expect(wrapper.get('[data-testid="learn-canvas-check-feedback-publishing"]').text()).toBe('Getting feedback on your answer.')
        expect(wrapper.find('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]').exists()).toBe(false)
        release()
        await flushPromises()
        await vi.advanceTimersByTimeAsync(2000)
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(4000)
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(3)
        await flushPromises()
        expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(false)
        const line = wrapper.get('[data-testid="learn-canvas-check-feedback-unavailable"]')
        expect(line.text()).toBe('Feedback isn’t available right now.')
        expect(line.attributes('role')).toBe('status')
        expect(line.find('svg').exists()).toBe(false)
        const back = wrapper.get('[data-testid="learn-canvas-check-receipt"] [data-testid="learn-canvas-check-leave"]')
        expect(back.text()).toBe('Back to Today')
        await back.trigger('click')
        expect(wrapper.emitted('today')).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(3)
        teachingData.value = teachingAvailable({ practice: null })
        await flushPromises()
        expect(wrapper.find('[data-testid="learn-canvas-check-feedback-unavailable"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="learn-canvas-check-lesson"]').exists()).toBe(true)
      }
      finally { vi.useRealTimers() }
    })

    it('stops retrying publication once it settles, without spending the remaining attempts', async () => {
      try {
        assessmentData.value = scored('scored_pass')
        resultData.value = result(['pass'])
        workData.value = workState()
        teachingData.value = publishingRead()
        publishFeedbackCommand.mockImplementation(async () => {
          teachingData.value = teachingAvailable({ lesson: null, practice: null })
          return teachingData.value
        })
        const { wrapper, release } = await mountWithHeldPublish()
        release()
        await flushPromises()
        await vi.advanceTimersByTimeAsync(2000)
        await flushPromises()
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
        expect(wrapper.find('[data-testid="learn-canvas-check-feedback"]').exists()).toBe(true)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
      }
      finally { vi.useRealTimers() }
    })

    it('never schedules or sends publication after the check unmounts with a request in flight', async () => {
      try {
        assessmentData.value = scored('scored_pass')
        resultData.value = result(['pass'])
        workData.value = workState()
        teachingData.value = publishingRead()
        publishFeedbackCommand.mockImplementation(async () => teachingData.value)
        const { wrapper, release } = await mountWithHeldPublish()
        wrappers.splice(wrappers.indexOf(wrapper), 1)
        followers.delete(wrapper)
        wrapper.unmount()
        release()
        await flushPromises()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(publishFeedbackCommand).toHaveBeenCalledOnce()
      }
      finally { vi.useRealTimers() }
    })

    it('drops a pending publication retry when the learner goes offline, and resumes once back online', async () => {
      try {
        assessmentData.value = scored('scored_pass')
        resultData.value = result(['pass'])
        workData.value = workState()
        teachingData.value = publishingRead()
        publishFeedbackCommand.mockImplementation(async () => teachingData.value)
        const { wrapper, release } = await mountWithHeldPublish()
        release()
        await flushPromises()
        expect(vi.getTimerCount()).toBe(1)
        isOnline.value = false
        await flushPromises()
        expect(vi.getTimerCount()).toBe(0)
        await vi.advanceTimersByTimeAsync(10_000)
        expect(publishFeedbackCommand).toHaveBeenCalledOnce()
        expect(wrapper.find('[data-testid="learn-canvas-check-feedback-publishing"]').exists()).toBe(true)
        isOnline.value = true
        await flushPromises()
        expect(publishFeedbackCommand).toHaveBeenCalledTimes(2)
      }
      finally { vi.useRealTimers() }
    })

    it('keeps inline citation markers at the 24px inline target size', async () => {
      assessmentData.value = scored('scored_fail')
      resultData.value = result(['needs_review'])
      workData.value = workState()
      const wrapper = await mountCheck()
      const marker = wrapper.get('[data-testid="learn-canvas-check-feedback"] button')
      expect(marker.classes()).toEqual(expect.arrayContaining(['h-6', 'min-w-6']))
    })
  })
})
