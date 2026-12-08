import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, provide, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { makeFunctionReference } from 'convex/server'
import LearnDeepLinkRecovery from '~/components/learn/LearnDeepLinkRecovery.vue'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import {
  classifyLearnDeepLinkError,
  isConvexIdValidationError,
  isInvalidLearnDeepLinkParam,
  resolveLearnDeepLinkState,
} from '~/utils/learn-deep-link-recovery'

describe('learn deep-link recovery classifier', () => {
  it('flags empty or whitespace route parameters as invalid', () => {
    expect(isInvalidLearnDeepLinkParam('')).toBe(true)
    expect(isInvalidLearnDeepLinkParam('   ')).toBe(true)
    expect(isInvalidLearnDeepLinkParam(null)).toBe(true)
    expect(isInvalidLearnDeepLinkParam(undefined)).toBe(true)
    expect(isInvalidLearnDeepLinkParam('void_1')).toBe(false)
  })

  it.each([
    [
      'real Convex v.id mismatch on learningVoidId',
      new Error('[CONVEX Q(learnV2Journey:getMission)] Server Error\nArgumentValidationError: Value does not match validator.\nPath: .learningVoidId\nValue: "k57course123"\nValidator: v.union(v.id("learningVoids"), v.null())'),
    ],
    [
      'real Convex wrong-table ID message',
      new Error('ArgumentValidationError: Found ID from table "courses", which does not match the table name in validator v.id("learningVoids")'),
    ],
    [
      'real Convex undecodable ID message',
      new Error('ArgumentValidationError: Unable to decode ID "not-a-valid-id"'),
    ],
    [
      'real Convex v.id mismatch on threadId',
      new Error('ArgumentValidationError: Value does not match validator.\nPath: .threadId\nValue: "k57learningvoid"\nValidator: v.id("learningThreads")'),
    ],
    [
      'real Convex v.id mismatch on studySessionId',
      new Error('ArgumentValidationError: Value does not match validator.\nPath: .studySessionId\nValue: "bad-session"\nValidator: v.id("studySessions")'),
    ],
    [
      'convex-test table ID validator error',
      new Error('Validator error: Expected ID for table "learningThreads", got `not-an-id`'),
    ],
    [
      'convex-test union(id, null) validator error',
      new Error('Validator error: Expected one of id, null, got `"0000000000000000000010001courses"`'),
    ],
    [
      'convex-test db.get wrong-table error',
      new Error('Invalid argument `id`, expected ID in table \'learningVoids\' but got ID in table \'courses\''),
    ],
  ])('classifies %s as terminal unavailable', (_label, error) => {
    expect(isConvexIdValidationError(error)).toBe(true)
    expect(classifyLearnDeepLinkError(error)).toBe('unavailable')
  })

  it.each([
    ['network drop', new Error('Network request failed')],
    ['server 500', new Error('Internal Server Error (500)')],
    ['production-redacted Convex mission error', new Error('[CONVEX Q(learnV2Journey:getMission)] [Request ID: req_abc123] Server Error\nCalled by client')],
    ['production-redacted Convex adaptive thread error', new Error('[CONVEX Q(learnAdaptive:getThread)] [Request ID: req_def456] Server Error\nCalled by client')],
    ['timeout', new Error('Request timed out')],
    ['websocket disconnect', new Error('WebSocket closed before response')],
    ['unrelated ArgumentValidationError without ID validator', new Error('ArgumentValidationError: Object is missing required field `timezone`')],
  ])('classifies transient %s as retryable error', (_label, error) => {
    expect(isConvexIdValidationError(error)).toBe(false)
    expect(classifyLearnDeepLinkError(error)).toBe('error')
  })

  it('returns null when there is no error', () => {
    expect(classifyLearnDeepLinkError(null)).toBeNull()
    expect(classifyLearnDeepLinkError(undefined)).toBeNull()
  })

  it('resolves route states without hanging in loading on errors or settled nulls', () => {
    expect(resolveLearnDeepLinkState({ pending: false, hasRecord: true })).toBe('ready')
    expect(resolveLearnDeepLinkState({ pending: true, hasRecord: false, invalidParam: true })).toBe('unavailable')
    expect(resolveLearnDeepLinkState({ pending: true, hasRecord: false, pauseDenied: true })).toBe('paused')
    expect(resolveLearnDeepLinkState({
      pending: true,
      hasRecord: false,
      error: new Error('Validator error: Expected ID for table "learningVoids", got `bad`'),
    })).toBe('unavailable')
    expect(resolveLearnDeepLinkState({
      pending: true,
      hasRecord: false,
      error: new Error('Temporary disconnect'),
    })).toBe('error')
    expect(resolveLearnDeepLinkState({ pending: true, hasRecord: false })).toBe('loading')
    expect(resolveLearnDeepLinkState({ pending: false, hasRecord: false })).toBe('unavailable')
  })
})

describe('LearnDeepLinkRecovery component', () => {
  it('renders the approved non-disclosing terminal unavailable state', async () => {
    const wrapper = await mountSuspended(LearnDeepLinkRecovery, {
      props: { mode: 'unavailable' },
    })

    expect(wrapper.attributes('data-recovery-mode')).toBe('unavailable')
    expect(wrapper.text()).toContain('Learn')

    const region = wrapper.get('[role="status"]')
    expect(region.attributes('data-tone')).toBe('neutral')
    const heading = region.get('h1')
    expect(heading.text()).toBe('This study link isn’t available')
    expect(region.attributes('aria-labelledby')).toBe(heading.attributes('id'))
    expect(region.text()).toContain('This link can’t be opened from your account. Head back to Learn to open your study spaces.')
    expect(wrapper.text()).toContain('Your study spaces in Learn aren’t affected.')

    const backLink = wrapper.get('[data-testid="learn-deep-link-back-to-learn"]')
    expect(backLink.attributes('href')).toBe('/app/learn')
    expect(backLink.text()).toContain('Back to Learn')
    expect(backLink.classes()).toContain('min-h-11')
    expect(backLink.classes()).not.toContain('focus-visible:outline-none')
    expect(backLink.classes()).toEqual(expect.arrayContaining([
      'focus-visible:outline-2',
      'focus-visible:outline-transparent',
      'focus-visible:outline-offset-2',
    ]))
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/\b(thread|mission|course|table|convex|validator)\b/i)
    wrapper.unmount()
  })

  it('renders the approved transient error state with retry and Learn exit', async () => {
    const wrapper = await mountSuspended(LearnDeepLinkRecovery, {
      props: { mode: 'error' },
    })

    expect(wrapper.attributes('data-recovery-mode')).toBe('error')
    const region = wrapper.get('[role="alert"]')
    const heading = region.get('h1')
    expect(heading.text()).toBe('Couldn’t load this study link')
    expect(region.attributes('aria-labelledby')).toBe(heading.attributes('id'))
    expect(region.text()).toContain('Something interrupted the connection while opening this page. Try again, or return to Learn.')
    expect(wrapper.text()).toContain('Your saved progress stays intact while the connection recovers.')

    const retryButton = wrapper.get('[data-testid="learn-deep-link-retry"]')
    expect(retryButton.attributes('type')).toBe('button')
    expect(retryButton.text()).toContain('Try again')
    expect(retryButton.classes()).toContain('min-h-11')
    expect(retryButton.classes()).not.toContain('focus-visible:outline-none')
    expect(retryButton.classes()).toEqual(expect.arrayContaining([
      'focus-visible:outline-2',
      'focus-visible:outline-transparent',
      'focus-visible:outline-offset-2',
    ]))
    await retryButton.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)

    const backLink = wrapper.get('[data-testid="learn-deep-link-back-to-learn"]')
    expect(backLink.attributes('href')).toBe('/app/learn')
    expect(backLink.text()).toBe('Back to Learn')
    expect(backLink.classes()).toContain('min-h-11')
    expect(backLink.classes()).not.toContain('focus-visible:outline-none')
    expect(backLink.classes()).toEqual(expect.arrayContaining([
      'focus-visible:outline-2',
      'focus-visible:outline-transparent',
      'focus-visible:outline-offset-2',
    ]))

    await wrapper.setProps({ retrying: true })
    expect((retryButton.element as HTMLButtonElement).disabled).toBe(true)
    expect(retryButton.text()).toContain('Checking link…')
    wrapper.unmount()
  })
})

describe('useLearnDeepLinkQuery with real Convex client injection', () => {
  it('settles onError callbacks, respects enabled, and re-subscribes on refresh', async () => {
    const queryRef = makeFunctionReference<'query'>('learnV2Journey:getMission')
    const enabled = ref(false)
    const args = ref({ learningVoidId: 'bad-id' })
    const unsubscribes: Array<ReturnType<typeof vi.fn>> = []
    let lastHandlers: { onValue: (value: unknown) => void, onError?: (err: Error) => void } | null = null
    const onUpdate = vi.fn((_query, _args, onValue: (value: unknown) => void, onError?: (err: Error) => void) => {
      lastHandlers = { onValue, onError }
      const unsub = vi.fn()
      unsubscribes.push(unsub)
      return unsub
    })

    let result!: ReturnType<typeof useLearnDeepLinkQuery>
    const Harness = defineComponent({
      setup() {
        provide(CONVEX_INJECTION_KEY, { onUpdate } as never)
        const Child = defineComponent({
          setup() {
            result = useLearnDeepLinkQuery(queryRef, args, { enabled })
            return () => h('div')
          },
        })
        return () => h(Child)
      },
    })

    const wrapper = await mountSuspended(Harness)
    expect(onUpdate).not.toHaveBeenCalled()
    expect(result.pending.value).toBe(false)

    enabled.value = true
    await nextTick()
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(result.pending.value).toBe(true)

    lastHandlers!.onError?.(new Error('Network interrupted'))
    await nextTick()
    expect(result.pending.value).toBe(false)
    expect(result.status.value).toBe('error')
    expect(result.error.value?.message).toBe('Network interrupted')

    await result.refresh()
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledTimes(2)
    expect(result.pending.value).toBe(true)
    expect(result.error.value).toBeNull()

    lastHandlers!.onValue({ learningVoid: { _id: 'void_1' } })
    await nextTick()
    expect(result.pending.value).toBe(false)
    expect(result.status.value).toBe('success')
    expect(result.data.value).toEqual({ learningVoid: { _id: 'void_1' } })

    wrapper.unmount()
    expect(unsubscribes[1]).toHaveBeenCalledTimes(1)
  })
})
