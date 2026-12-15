import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const capabilityState = vi.hoisted(() => ({
  responses: true,
  phaseG: false,
  m2: false,
  m3: false,
}))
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

vi.mock('#shared/learn-phase-g-capabilities', () => ({
  LEARN_PHASE_G_CAPABILITIES: {
    get curatedOerCatalog() { return capabilityState.phaseG },
  },
}))

vi.mock('#shared/learn-m2-capabilities', () => ({
  LEARN_M2_DAILY_LOOP_CAPABILITIES: {
    get dailyLoop() { return capabilityState.m2 },
  },
}))

vi.mock('#shared/learn-m3-capabilities', () => ({
  LEARN_M3_HARNESS_CAPABILITIES: {
    get remoteMcp() { return capabilityState.m3 },
  },
}))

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
    capabilityState.phaseG = false
    capabilityState.m2 = false
    capabilityState.m3 = false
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
    '/app/%4Cearn/today',
    '/app/%6Cearn/create',
    '/app/%E0%A4%A/today',
  ])('emits Cache-Control: private, no-store on %s SSR requests when enabled', (path) => {
    requestEvent.current = { path }
    plugin({})
    expect(setResponseHeaderMock).toHaveBeenCalledWith(requestEvent.current, 'Cache-Control', 'private, no-store')
  })

  it.each([
    ['Phase G', 'phaseG'],
    ['M2 Daily Loop', 'm2'],
    ['M3 Harness', 'm3'],
  ] as const)('emits Cache-Control: private, no-store when %s is enabled even if responses is false', (_label, key) => {
    capabilityState.responses = false
    capabilityState[key] = true
    requestEvent.current = { path: '/app/learn/today' }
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

  it.each([
    '/app/settings/harness',
    '/app/settings/harness?code=or_code_1&state=state_1',
    '/App/Settings/Harness',
  ])('emits Cache-Control: private, no-store on %s when M3 Harness is enabled and stays off otherwise', (path) => {
    capabilityState.responses = false
    capabilityState.m3 = true
    requestEvent.current = { path }
    plugin({})
    expect(setResponseHeaderMock).toHaveBeenCalledWith(requestEvent.current, 'Cache-Control', 'private, no-store')

    setResponseHeaderMock.mockReset()
    capabilityState.m3 = false
    capabilityState.responses = true
    plugin({})
    expect(setResponseHeaderMock).not.toHaveBeenCalled()
  })

  it('is a no-op when all rights-dependent Learn capabilities are off (off-mode parity)', () => {
    capabilityState.responses = false
    capabilityState.phaseG = false
    capabilityState.m2 = false
    capabilityState.m3 = false
    requestEvent.current = { path: '/app/learn/today' }
    plugin({})
    expect(setResponseHeaderMock).not.toHaveBeenCalled()
  })
})
