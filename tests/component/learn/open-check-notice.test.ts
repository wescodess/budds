import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import {
  normalizeOpenCheckDestination,
  safeOpenCheckHref,
  sanitizeOpenCheckTopicLabel,
} from '#shared/learn-open-check-destination'
import OpenCheckNotice from '~/components/learn/OpenCheckNotice.vue'
import TeachingLoadingState from '~/components/learn/TeachingLoadingState.vue'
import type { TeachingReadFailure } from '~/composables/useTeachingQuery'

describe('open-check destination validation', () => {
  it('accepts same-origin /app/learn and /app/learn/... routes', () => {
    expect(safeOpenCheckHref('/app/learn')).toBe('/app/learn')
    expect(safeOpenCheckHref('/app/learn/void/thread_1?check=chk_123')).toBe('/app/learn/void/thread_1?check=chk_123')
    expect(safeOpenCheckHref('/app/learn/void/thread_1?check=chk_123#prompt')).toBe('/app/learn/void/thread_1?check=chk_123#prompt')
  })

  it.each([
    '',
    'https://evil.example/app/learn/void/thread_1',
    '//evil.example/app/learn/void/thread_1',
    '/app/learn-evil/void/thread_1',
    '/app/learn\\evil',
    '/app/learn/%2f..%2fadmin',
    '/app/learn/%5Cadmin',
    '/app/learn/void/thread_1\u0000',
    '/app/learn/void/thread_1\r\nX',
    '/app/learn/void/thread_1\u007F',
    '/../app/learn',
    '/app/folders/123',
    null,
    undefined,
    42,
  ])('rejects unsafe or out-of-scope href: %j', (href) => {
    expect(safeOpenCheckHref(href)).toBeNull()
  })

  it('sanitizes learner-safe topic labels and drops empty strings', () => {
    expect(sanitizeOpenCheckTopicLabel('  Enzymes   and\ntemperature  ')).toBe('Enzymes and temperature')
    expect(sanitizeOpenCheckTopicLabel('   \t\r\n  ')).toBeNull()
    expect(sanitizeOpenCheckTopicLabel(null)).toBeNull()
    expect(normalizeOpenCheckDestination({ href: '/app/learn-evil', topicLabel: 'Topic' })).toBeNull()
    expect(normalizeOpenCheckDestination({ href: '/app/learn/void/t1?check=c1', topicLabel: '  ' })).toEqual({
      href: '/app/learn/void/t1?check=c1',
    })
  })
})

describe('OpenCheckNotice', () => {
  const withDestination: TeachingReadFailure = {
    reason: 'test_open',
    retryable: false,
    revoked: true,
    message: null,
    checkDestination: {
      href: '/app/learn/void/thread_1?check=chk_1',
      topicLabel: 'Enzymes and temperature',
    },
  }

  const withoutDestination: TeachingReadFailure = {
    reason: 'test_open',
    retryable: false,
    revoked: true,
    message: null,
  }

  const invalidDestination: TeachingReadFailure = {
    reason: 'test_open',
    retryable: false,
    revoked: true,
    message: null,
    checkDestination: {
      href: '/app/learn-evil/check',
      topicLabel: 'Should not appear',
    },
  }

  const disclosureUnknown: TeachingReadFailure = {
    reason: 'disclosure_unknown',
    retryable: false,
    revoked: true,
    message: null,
  }

  it('renders State 1 on page density with primary CTA, attention icon, optional topic, and no retry button', async () => {
    const wrapper = await mountSuspended(OpenCheckNotice, {
      props: { failure: withDestination, density: 'page' },
    })
    expect(wrapper.attributes('role')).toBe('status')
    expect(wrapper.attributes('data-open-check-state')).toBe('test_open_destination')
    expect(wrapper.text()).toContain('Paused while your check is open')
    expect(wrapper.get('[data-testid="open-check-topic"]').text()).toBe('Enzymes and temperature')
    expect(wrapper.text()).toContain('Finish the open check, then come back here.')
    expect(wrapper.find('svg').classes()).toContain('text-[var(--learn-attention)]')
    const cta = wrapper.get('[data-testid="open-check-action-check"]')
    expect(cta.text()).toContain('Go to your check')
    expect(cta.attributes('href')).toBe('/app/learn/void/thread_1?check=chk_1')
    expect(cta.classes()).toContain('bg-primary')
    expect(cta.classes()).toContain('min-h-11')
    expect(wrapper.text()).not.toContain('Try again')
  })

  it('renders State 2 fallback when checkDestination is missing or fails validation', async () => {
    for (const failure of [withoutDestination, invalidDestination]) {
      const wrapper = await mountSuspended(OpenCheckNotice, {
        props: { failure, density: 'page' },
      })
      expect(wrapper.attributes('data-open-check-state')).toBe('test_open_fallback')
      expect(wrapper.text()).toContain('Paused while your check is open')
      expect(wrapper.text()).toContain('Finish your open check, then come back here. You can find active checks from Today.')
      expect(wrapper.find('[data-testid="open-check-topic"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="open-check-action-check"]').exists()).toBe(false)
      const cta = wrapper.get('[data-testid="open-check-action-today"]')
      expect(cta.text()).toBe('Open Today')
      expect(cta.attributes('href')).toBe('/app/learn')
      expect(cta.classes()).toContain('border-input')
      expect(cta.classes()).not.toContain('bg-primary')
    }
  })

  it('renders State 3 on page density with quiet Open Today link and omits the link on embedded density', async () => {
    const pageWrapper = await mountSuspended(OpenCheckNotice, {
      props: { failure: disclosureUnknown, density: 'page' },
    })
    expect(pageWrapper.attributes('data-open-check-state')).toBe('disclosure_unknown')
    expect(pageWrapper.text()).toContain('Can’t confirm your check status right now')
    expect(pageWrapper.get('[data-testid="open-check-action-today"]').attributes('href')).toBe('/app/learn')
    expect(pageWrapper.text()).not.toContain('Try again')

    const embeddedWrapper = await mountSuspended(OpenCheckNotice, {
      props: { failure: disclosureUnknown, density: 'embedded' },
    })
    expect(embeddedWrapper.attributes('data-open-check-state')).toBe('disclosure_unknown')
    expect(embeddedWrapper.text()).toContain('Check status couldn’t be confirmed')
    expect(embeddedWrapper.find('[data-testid="open-check-action-today"]').exists()).toBe(false)
    expect(embeddedWrapper.classes()).toContain('border-t')
    expect(embeddedWrapper.classes()).not.toContain('rounded-lg')
  })

  it('renders embedded test_open without nested card styling and compact rail with min-h-11 target', async () => {
    const embedded = await mountSuspended(OpenCheckNotice, {
      props: { failure: withDestination, density: 'embedded' },
    })
    expect(embedded.classes()).toContain('border-t')
    expect(embedded.classes()).not.toContain('rounded-lg')
    expect(embedded.text()).toContain('Enzymes and temperature · Reopens once you submit.')
    const embeddedLink = embedded.get('[data-testid="open-check-action-check"]')
    expect(embeddedLink.classes()).not.toContain('bg-primary')
    expect(embeddedLink.classes()).toContain('min-h-11')

    const compact = await mountSuspended(OpenCheckNotice, {
      props: { failure: withDestination, density: 'compact' },
    })
    expect(compact.text()).toContain('Paused for your check')
    expect(compact.get('[data-testid="open-check-topic"]').text()).toBe('Enzymes and temperature')
    const compactLink = compact.get('[data-testid="open-check-action-check"]')
    expect(compactLink.classes()).toContain('min-h-11')
    expect(compactLink.attributes('href')).toBe('/app/learn/void/thread_1?check=chk_1')
  })

  it('renders a neutral unavailable notice without learner copy or Today link on anonymous public shares', async () => {
    const wrapper = await mountSuspended(OpenCheckNotice, {
      props: { failure: disclosureUnknown, density: 'page', anonymousShare: true },
    })
    expect(wrapper.attributes('data-open-check-state')).toBe('anonymous_unavailable')
    expect(wrapper.text()).toContain('This audio overview isn’t available right now')
    expect(wrapper.text()).not.toContain('Can’t confirm your check status right now')
    expect(wrapper.text()).not.toContain('Open Today')
    expect(wrapper.find('[data-testid="open-check-action-today"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="open-check-action-check"]').exists()).toBe(false)
  })
})

describe('TeachingLoadingState', () => {
  it('renders a calm status row with attention spinner and muted skeleton blocks', async () => {
    const wrapper = await mountSuspended(TeachingLoadingState, {
      props: { label: 'Loading quiz…' },
    })
    const status = wrapper.get('[role="status"]')
    expect(status.text()).toContain('Loading quiz…')
    expect(status.get('svg').classes()).toContain('text-[var(--learn-attention)]')
    expect(status.get('svg').classes()).toContain('motion-reduce:animate-none')
  })
})
