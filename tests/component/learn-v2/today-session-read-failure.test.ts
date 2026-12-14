import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { flushPromises } from '@vue/test-utils'
import { deniedRead, resetTeachingReads, teachingClient, teachingRead } from '../support/teaching-reads'
import { FIXTURE_IDS, buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})

const start = vi.fn()
const assist = vi.fn()
const submitAttempt = vi.fn()
const isOnline = ref(true)
const content = teachingRead('learnV2SessionContent:getSessionContent')

mockNuxtImport('useConvex', () => () => teachingClient)
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: ref(null) }))
mockNuxtImport('useConvexMutation', () => (reference: any) => {
  const name = getFunctionName(reference) ?? ''
  if (name.includes('startStudySession')) return { mutate: start }
  if (name.includes('recordAssistanceUse')) return { mutate: assist }
  return { mutate: vi.fn().mockResolvedValue({ status: 'recorded' }) }
})
mockNuxtImport('useConvexAction', () => (reference: any) => ({ mutate: getFunctionName(reference)?.includes('submitMasteryAttempt') ? submitAttempt : vi.fn() }))

const path = ['~', 'components', 'learn-v2', 'TodaySession.vue'].join('/')
const candidate = { studySessionId: 'session_1', sessionRevision: 1, contentRevision: 2, planRecordRevision: 3, blueprintRecordRevision: 4, objectiveTitle: 'Explain gravity', estimatedMinutes: 12, scheduledStartAt: 0, timezone: 'America/Toronto', reason: 'due', progress: { retained: 0, independent: 0, total: 1 } }
const blocks = ['retrieval', 'objective', 'cold_attempt', 'explanation', 'worked_example', 'faded_example', 'independent_application', 'confidence_teach_back'].map((kind, order) => ({ kind, order, content: `${kind} content` }))
const adaptivePresentation = { purpose: 'Read the supported explanation and continue.', reasonCode: 'accepted_evidence_explanation', requiredAction: { kind: 'continue', label: 'Continue' }, composition: { type: 'cited_explanation', testId: 'learn-primitive-cited-explanation', heading: 'Supported concept', explanation: 'The accepted evidence supports this explanation.' } }
const pausedHeadline = 'Paused while your check is open'

describe('LearnV2TodaySession with responses on', () => {
  beforeEach(() => {
    resetTeachingReads()
    start.mockReset().mockResolvedValue({ sessionContentRevision: 2 })
    assist.mockReset().mockResolvedValue({ revision: 3, assistance: { content: 'Server assistance' } })
    submitAttempt.mockReset()
    isOnline.value = true
  })
  async function mount() { const Comp = await import(path); return await mountSuspended(Comp.default, { props: { candidate } }) }
  async function startSession(wrapper: any) { await wrapper.find('[data-testid="learn-v2-start"]').trigger('click'); await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1)) }

  it('explains an open check, offers no retry and keeps Continue disabled', async () => {
    content.error.value = deniedRead('test_open')
    const wrapper = await mount(); await startSession(wrapper)
    const paused = wrapper.get('[data-testid="learn-v2-content-paused"]')
    expect(paused.attributes('role')).toBe('status')
    expect(paused.text()).toContain(pausedHeadline)
    expect(paused.find('svg').classes()).toContain('text-[var(--learn-attention)]')
    expect(wrapper.find('[data-testid="learn-v2-content-retry"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Preparing the supported material')
    expect(wrapper.get('[data-testid="learn-v2-continue"]').attributes('disabled')).toBeDefined()
  })

  it.each(['test_open', 'unavailable'] as const)('drops server-delivered hints and worked examples after %s', async (reason) => {
    content.data.value = { revision: 2, blocks, adaptivePresentation }
    const wrapper = await mount(); await startSession(wrapper)
    await vi.waitFor(() => expect(wrapper.text()).toContain('retrieval content'))
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-reveal"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-reveal-content"]').text()).toContain('Server assistance'))
    expect(wrapper.text()).toContain('explanation content')

    content.error.value = deniedRead(reason)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-content-paused"], [data-testid="learn-v2-content-error"]').exists()).toBe(true))
    expect(wrapper.find('[data-testid="learn-v2-reveal-content"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Server assistance')
    expect(wrapper.text()).not.toContain('explanation content')
    expect(wrapper.get('[data-testid="learn-v2-reveal"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="learn-v2-continue"]').attributes('disabled')).toBeDefined()
    content.error.value = null
    await nextTick()
    expect(wrapper.text()).not.toContain('Server assistance')
  })

  it('cancels an incomplete-verification submit backoff when the content is revoked', async () => {
    content.data.value = { revision: 2, blocks, adaptivePresentation }
    submitAttempt.mockResolvedValue({ status: 'blocked', code: 'verification_incomplete', message: 'The response could not be accepted.', retryable: true })
    const wrapper = await mount(); await startSession(wrapper)
    await vi.waitFor(() => expect(wrapper.text()).toContain('retrieval content'))
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your faded-practice response"]').setValue('faded response')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your transfer response"]').setValue('transfer answer')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Teach it back"]').setValue('teach')
    await wrapper.find('input[value="4"]').setValue()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await wrapper.get('[data-testid="learn-v2-submit"]').trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(submitAttempt).toHaveBeenCalledTimes(1)
      content.error.value = deniedRead('unavailable')
      await nextTick()
      await vi.advanceTimersByTimeAsync(60_000)
    }
    finally { vi.useRealTimers() }
    expect(submitAttempt).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="learn-v2-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-feedback"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('says plainly when disclosure is unknown', async () => {
    content.error.value = deniedRead('disclosure_unknown')
    const wrapper = await mount(); await startSession(wrapper)
    expect(wrapper.get('[data-testid="learn-v2-content-paused"]').text()).toContain('Can’t confirm your check status right now')
    expect(wrapper.find('[data-testid="learn-v2-content-retry"]').exists()).toBe(false)
  })

  it('rejects assistance begun before revocation even when the subscription recovers first', async () => {
    content.data.value = { revision: 2, blocks, adaptivePresentation }
    const result = Promise.withResolvers<unknown>()
    assist.mockReturnValue(result.promise)
    const wrapper = await mount(); await startSession(wrapper)
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.find('textarea[aria-label="Your prediction"]').setValue('prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-reveal"]').trigger('click')
    expect(assist).toHaveBeenCalledTimes(1)
    content.error.value = deniedRead('unavailable')
    await nextTick()
    content.error.value = null
    await nextTick()
    result.resolve({ revision: 3, assistance: { content: 'Revoked assistance' } })
    await flushPromises()
    expect(wrapper.text()).not.toContain('Revoked assistance')
    expect(wrapper.find('[data-testid="learn-v2-reveal-content"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('retries an unavailable read by subscribing again and recovers', async () => {
    content.error.value = deniedRead('unavailable')
    const wrapper = await mount(); await startSession(wrapper)
    expect(wrapper.get('[data-testid="learn-v2-content-error"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="learn-v2-content-error"]').text()).toContain('Could not load this part of your session.')
    const before = content.subscriptions
    content.error.value = null
    content.data.value = undefined
    await wrapper.get('[data-testid="learn-v2-content-retry"]').trigger('click')
    expect(content.subscriptions).toBe(before + 1)
    content.data.value = { revision: 2, blocks, adaptivePresentation }
    await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content'))
    expect(wrapper.find('[data-testid="learn-v2-content-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-continue"]').attributes('disabled')).toBeUndefined()
  })

  it('clears a stale network error when the live subscription later succeeds', async () => {
    content.error.value = new Error('Network request failed')
    const wrapper = await mount(); await startSession(wrapper)
    expect(wrapper.find('[data-testid="learn-v2-content-retry"]').exists()).toBe(true)
    content.error.value = null
    content.data.value = { revision: 2, blocks, adaptivePresentation }
    await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('retrieval content'))
    expect(wrapper.find('[data-testid="learn-v2-content-error"]').exists()).toBe(false)
  })

  it('P0-1: immediately clears retained Phase D teachingProjection when getSessionContent is revoked by an open check', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    content.data.value = {
      revision: 1,
      blocks: [],
      teachingProjection: fixtures.today.beforeResponses,
    }
    const Comp = await import(path)
    const wrapper = await mountSuspended(Comp.default, {
      props: {
        candidate: {
          ...candidate,
          studySessionId: FIXTURE_IDS.studySessionId,
          status: 'in_progress',
          sessionRevision: 2,
        },
      },
    })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true))

    // Revocation must synchronously drop retainedTodayProjection and unmount the Phase D player
    content.error.value = deniedRead('test_open')
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-content-paused"]').text()).toContain(pausedHeadline)
    wrapper.unmount()
  })

  it('Stage A Round 2 P1: clears retained Phase D teachingProjection when real useTeachingQuery settles to null on an active session', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    content.data.value = {
      revision: 1,
      blocks: [],
      teachingProjection: fixtures.today.beforeResponses,
    }
    const Comp = await import(path)
    const wrapper = await mountSuspended(Comp.default, {
      props: {
        candidate: {
          ...candidate,
          studySessionId: FIXTURE_IDS.studySessionId,
          status: 'in_progress',
          sessionRevision: 2,
        },
      },
    })
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true))

    // Settled null from server (e.g. evidence purged, folder deleted, void archived, invalid continuation) must fail closed immediately
    content.data.value = null
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
