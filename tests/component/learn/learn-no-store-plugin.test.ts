import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const capabilityState = vi.hoisted(() => ({ responses: true }))
const requestEvent = vi.hoisted(() => ({ current: null as { path: string } | null }))
const setResponseHeaderMock = vi.hoisted(() => vi.fn())

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() { return capabilityState.responses },
    },
  }
})

vi.mock('h3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('h3')>()
  return {
    ...actual,
    setResponseHeader: (...args: unknown[]) => setResponseHeaderMock(...args),
  }
})

mockNuxtImport('useRequestEvent', () => () => requestEvent.current)

const plugin = (await import('~/plugins/learn-no-store.server')).default as (nuxtApp: unknown) => void

describe('learn-no-store.server plugin', () => {
  beforeEach(() => {
    capabilityState.responses = true
    requestEvent.current = null
    setResponseHeaderMock.mockReset()
  })

  afterEach(() => {
    requestEvent.current = null
  })

  it.each([
    '/app/learn',
    '/app/learn/',
    '/app/learn/today',
    '/app/learn/void_1/sessions/sess_1?step=2',
    '/app/learn/tracks/1',
    '/App/Learn/Today',
  ])('emits Cache-Control: private, no-store on %s SSR requests when enabled', (path) => {
    requestEvent.current = { path }
    plugin({})
    expect(setResponseHeaderMock).toHaveBeenCalledWith(requestEvent.current, 'Cache-Control', 'private, no-store')
  })

  it.each([
    '/',
    '/chat',
    '/app/folders/f1/learn/c1/s1',
    '/app/learn-other',
  ])('does not modify Cache-Control on non-/app/learn/** route %s', (path) => {
    requestEvent.current = { path }
    plugin({})
    expect(setResponseHeaderMock).not.toHaveBeenCalled()
  })

  it('is a no-op when teaching delivery capability is off (off-mode parity)', () => {
    capabilityState.responses = false
    requestEvent.current = { path: '/app/learn/today' }
    plugin({})
    expect(setResponseHeaderMock).not.toHaveBeenCalled()
  })
})
