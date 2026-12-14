import { describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import devMarkup from './fixtures/today-off-dev-markup.json'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: false, todayCanvasChecks: false },
  }
})

const today = ref<any>(null)

mockNuxtImport('useConvex', () => () => ({ onUpdate: vi.fn(() => () => {}), mutation: vi.fn(), query: vi.fn() }))
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline: ref(true) }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: computed(() => true), checkingAccess: computed(() => false) }))
mockNuxtImport('useConvexQuery', () => (reference: any) => getFunctionName(reference)?.includes('getToday') ? { data: today } : { data: ref(null) })
mockNuxtImport('useConvexMutation', () => () => ({ mutate: vi.fn() }))
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn() }))

const pagePath = ['~', 'pages', 'app', 'learn', 'today.vue'].join('/')
const blocked = { status: 'blocked', sessionId: 'session_1', sessionRevision: 1, canRetryGeneration: true, nextScheduledAt: null }
const ready = { status: 'ready', sessionId: 'session_1', sessionRevision: 1, content: { revision: 2 }, plan: { recordRevision: 3, blueprintRecordRevision: 4 }, objective: { title: 'Explain enzymes', estimatedMinutes: 12 }, scheduledStartAt: 0, timezone: 'UTC' }

async function render(value: unknown) {
  today.value = value
  const Page = await import(pagePath)
  const wrapper = await mountSuspended(Page.default, { global: { stubs: { LearnV2CalendarProjectionCard: true } } })
  const html = wrapper.html()
  wrapper.unmount()
  return html
}

describe('Today plan notice with responses off', () => {
  it('keeps the responses capability off by default', () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.responses).toBe(false)
  })

  it.each([
    { reason: 'today_plan_capacity', planRoute: '/app/learn?legacy=v2' },
    { planIncomplete: true },
    { reason: 'today_plan_capacity', planRoute: 'javascript:alert(1)', planIncomplete: true },
  ])('renders ready and blocked Today byte-identical to dev markup with %j', async (flags) => {
    expect(await render({ ...ready, ...flags })).toBe(devMarkup.ready)
    expect(await render({ ...blocked, ...flags })).toBe(devMarkup.blocked)
  })
})
