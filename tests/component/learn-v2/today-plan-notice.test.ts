import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { flushPromises } from '@vue/test-utils'
import { learnTodayCheckRoute } from '#shared/learn-v2-today-check'
import { LEARN_PLAN_FALLBACK_ROUTE, learnTodayPlanNotice, safeLearnPlanRoute } from '~/utils/learn-today-plan'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: true, todayCanvasChecks: true } }
})

const today = ref<any>(null)
const start = vi.fn()

mockNuxtImport('useConvex', () => () => ({ onUpdate: vi.fn(() => () => {}), mutation: vi.fn(), query: vi.fn() }))
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline: ref(true) }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: computed(() => true), checkingAccess: computed(() => false) }))
mockNuxtImport('useConvexQuery', () => (reference: any) => getFunctionName(reference)?.includes('getToday') ? { data: today } : { data: ref(null) })
mockNuxtImport('useConvexMutation', () => (reference: any) => (getFunctionName(reference) ?? '').includes('startStudySession') ? { mutate: start } : { mutate: vi.fn().mockResolvedValue({ status: 'recorded' }) })
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn() }))

const pagePath = ['~', 'pages', 'app', 'learn', 'today.vue'].join('/')
const ROUTE = '/app/learn?legacy=v2'
const check = { version: 'learn-v2.today-check-pointer.v2', reference: 'ref_1', state: 'ready', timing: 'about_a_week', topic: 'Enzymes', destination: { kind: 'canvas', threadId: 'thread_1', route: learnTodayCheckRoute('thread_1', 'ref_1') } }
const session = { status: 'ready', sessionId: 'session_1', sessionRevision: 1, content: { revision: 2 }, plan: { recordRevision: 3, blueprintRecordRevision: 4 }, objective: { title: 'Explain enzymes', estimatedMinutes: 12 }, scheduledStartAt: 0, timezone: 'UTC' }
const withCheck = { ...session, assessment: { kind: 'check', reasonCode: null, state: null, check }, checkPointers: { status: 'available', reasonCode: null, checks: [check], isDone: true, continueCursor: null } }
const admitted = [{ reference: 'ref_1', assessmentOpportunityId: 'opportunity_1', ledgerRevision: 1, primary: true, state: 'ready', destination: { kind: 'today', studySessionId: 'session_1', sessionRevision: 1, contentRevision: 2 } }]

const pointers = { status: 'available', reasonCode: null, checks: [check], isDone: true, continueCursor: null }

const OVERFLOW = 'Your plan has more sessions than Today can list'

async function render(value: unknown) {
  today.value = value
  const Page = await import(pagePath)
  const wrapper = await mountSuspended(Page.default, { global: { stubs: { LearnV2CalendarProjectionCard: true } } })
  await flushPromises()
  return wrapper
}

function action(wrapper: Awaited<ReturnType<typeof render>>) {
  return wrapper.get('[data-testid="learn-v2-plan-action"]')
}

function expectNeutralNotice(wrapper: Awaited<ReturnType<typeof render>>, kind: 'capacity' | 'incomplete') {
  const notice = wrapper.get('[data-testid="learn-v2-plan-notice"]')
  expect(notice.attributes('data-plan-notice')).toBe(kind)
  expect(notice.attributes('data-tone')).toBe('neutral')
  expect(notice.attributes('role')).toBeUndefined()
  expect(notice.attributes('aria-live')).toBeUndefined()
  expect(notice.find('[role="status"], [role="alert"], [aria-live]').exists()).toBe(false)
  expect(action(wrapper).text()).toBe('Open learning plans')
  expect(action(wrapper).classes()).toContain('min-h-11')
  expect(action(wrapper).attributes('href')).toBe(ROUTE)
  return notice
}

function filled(wrapper: Awaited<ReturnType<typeof render>>) {
  return wrapper.findAll('a, button').filter(element => element.classes().includes('bg-primary'))
}

function precedes(first: Element, second: Element) {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
}

describe('Today plan notice', () => {
  beforeEach(() => {
    today.value = null
    start.mockReset().mockResolvedValue({ sessionContentRevision: 2 })
  })

  it('shows an outlined plan action under a ready check when the plan overflows', async () => {
    const wrapper = await render({ ...withCheck, admittedChecks: admitted, reason: 'today_plan_capacity', planRoute: ROUTE })
    const notice = expectNeutralNotice(wrapper, 'capacity')

    expect(notice.text()).toContain(OVERFLOW)
    expect(notice.text()).toContain('Start with your check, then pick what’s next from your learning plans.')
    expect(action(wrapper).classes()).toContain('border-border')
    expect(action(wrapper).classes()).not.toContain('bg-primary')
    const describedBy = action(wrapper).attributes('aria-describedby')!.split(' ')
    expect(describedBy).toHaveLength(2)
    for (const id of describedBy) expect(notice.find(`[id="${id}"]`).exists()).toBe(true)

    const checkRow = wrapper.get('[data-testid="learn-v2-check-row-ready"]')
    expect(checkRow.get('[data-testid="learn-v2-check-row-link"]').classes()).toContain('bg-primary')
    expect(precedes(checkRow.element, notice.element)).toBe(true)
    expect(precedes(notice.element, wrapper.get('[data-testid="learn-v2-evidence-context"]').element)).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-session-locked"]').exists()).toBe(true)
    expect(wrapper.findAll('a, button').filter(element => element.classes().includes('bg-primary'))).toHaveLength(1)
  })

  it('offers the plan beside the session when the plan overflows and no check is admitted', async () => {
    const wrapper = await render({ ...session, reason: 'today_plan_capacity', planRoute: ROUTE })
    const notice = expectNeutralNotice(wrapper, 'capacity')

    expect(notice.text()).toContain(OVERFLOW)
    expect(notice.text()).toContain('Start here, or pick another session from your learning plans.')
    expect(action(wrapper).classes()).toContain('border-border')
    expect(wrapper.find('[data-testid="learn-v2-check-row-ready"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-start"]').classes()).toContain('bg-primary')
  })

  it('hides the notice once the session starts', async () => {
    const wrapper = await render({ ...session, reason: 'today_plan_capacity', planRoute: ROUTE })
    expect(wrapper.find('[data-testid="learn-v2-plan-notice"]').exists()).toBe(true)

    await wrapper.get('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()

    expect(start).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-testid="learn-v2-plan-notice"]').exists()).toBe(false)
  })

  it('replaces the recovery copy with a filled plan action when the overflow leaves nothing to start', async () => {
    const wrapper = await render({ status: 'blocked', reason: 'today_plan_capacity', planRoute: ROUTE })
    const section = wrapper.get('[data-testid="learn-v2-today-plan"]')
    const notice = expectNeutralNotice(wrapper, 'capacity')

    expect(section.get('h1').text()).toBe('Today')
    expect(notice.text()).toContain(OVERFLOW)
    expect(notice.text()).toContain('Pick your next session from your learning plans. Your plan hasn’t changed.')
    expect(action(wrapper).classes()).toContain('bg-primary')
    expect(wrapper.find('[data-testid="learn-v2-today-blocked"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('could not safely publish')
    expect(wrapper.text()).not.toContain('Your learning plan is safe')
    expect(precedes(section.get('h1').element, action(wrapper).element)).toBe(true)
  })

  it('points to the plan with neutral copy when the plan count is incomplete beside a ready check', async () => {
    const wrapper = await render({ ...withCheck, admittedChecks: admitted, planIncomplete: true })
    const notice = expectNeutralNotice(wrapper, 'incomplete')

    expect(notice.text()).toContain('Your other sessions are in your learning plans.')
    expect(action(wrapper).classes()).toContain('underline')
    expect(action(wrapper).classes()).not.toContain('bg-primary')
    expect(action(wrapper).attributes('aria-describedby')!.split(' ')).toHaveLength(1)
    expect(wrapper.text()).not.toContain(OVERFLOW)
    expect(wrapper.text()).not.toMatch(/more sessions|capacity|candidate/i)
    expect(wrapper.find('[data-testid="learn-v2-check-row-ready"]').exists()).toBe(true)
  })

  it('shows a neutral filled plan action when the plan count is incomplete and nothing can start', async () => {
    const wrapper = await render({ status: 'blocked', reason: 'today_candidate_limit', planIncomplete: true })
    const notice = expectNeutralNotice(wrapper, 'incomplete')

    expect(notice.text()).toContain('Today can’t list a session right now')
    expect(notice.text()).toContain('Your plan hasn’t changed. You can pick a session from your learning plans.')
    expect(action(wrapper).classes()).toContain('bg-primary')
    expect(wrapper.text()).not.toMatch(/more sessions|capacity|candidate/i)
    expect(wrapper.find('[data-testid="learn-v2-today-blocked"]').exists()).toBe(false)
  })

  it('leaves Today unchanged when neither flag is present', async () => {
    const ready = await render(withCheck)
    expect(ready.find('[data-testid="learn-v2-plan-notice"]').exists()).toBe(false)

    const blocked = await render({ status: 'blocked', reason: 'provider_output_invalid', sessionId: 'session_1', sessionRevision: 1, canRetryGeneration: true })
    expect(blocked.find('[data-testid="learn-v2-plan-notice"]').exists()).toBe(false)
    expect(blocked.get('[data-testid="learn-v2-today-blocked"]').text()).toContain('could not safely publish')
  })

  it.each([
    { reason: 'today_plan_capacity', planRoute: ROUTE, body: 'Start with your check, then pick what’s next from your learning plans.', style: 'border-border' },
    { reason: 'today_candidate_limit', planIncomplete: true, body: 'Your other sessions are in your learning plans.', style: 'underline' },
  ])('puts a ready Canvas check first when Today is blocked with $reason', async ({ body, style, ...flags }) => {
    const wrapper = await render({ status: 'blocked', ...flags, checkPointers: pointers })
    const section = wrapper.get('[data-testid="learn-v2-today-plan"]')
    const checkRow = section.get('[data-testid="learn-v2-check-row-ready"]')
    const notice = section.get('[data-testid="learn-v2-plan-notice"]')

    expect(precedes(checkRow.element, notice.element)).toBe(true)
    expect(notice.text()).toContain(body)
    expect(notice.text()).not.toContain('Today can’t list a session right now')
    expect(action(wrapper).classes()).toContain(style)
    expect(filled(wrapper)).toHaveLength(1)
    expect(filled(wrapper)[0]!.text()).toContain('Start check')
  })

  it.each([
    { name: 'a retryable generation block', value: { status: 'blocked', reason: 'provider_output_invalid', sessionId: 'session_1', sessionRevision: 1, canRetryGeneration: true }, testId: 'learn-v2-today-blocked', copy: 'could not safely publish' },
    { name: 'an evidence block', value: { status: 'blocked', reason: 'content_evidence_unavailable', sessionId: 'session_1', sessionRevision: 1 }, testId: 'learn-v2-today-blocked', copy: 'accepted source evidence is no longer available' },
    { name: 'a pending session', value: { status: 'pending' }, testId: 'learn-v2-today-pending', copy: 'Preparing your study session' },
    { name: 'an empty day', value: { status: 'empty' }, testId: 'learn-v2-today-empty', copy: 'Nothing is scheduled for today.' },
  ])('keeps $name and adds a neutral plan link when the plan count is incomplete', async ({ value, testId, copy }) => {
    const wrapper = await render({ ...value, planIncomplete: true })
    const notice = expectNeutralNotice(wrapper, 'incomplete')

    expect(wrapper.get(`[data-testid="${testId}"]`).text()).toContain(copy)
    expect(wrapper.find('[data-testid="learn-v2-today-plan"]').exists()).toBe(false)
    expect(notice.text()).toContain('Your other sessions are in your learning plans.')
    expect(action(wrapper).classes()).toContain('underline')
    expect(notice.element.closest('[aria-live]')).toBeNull()
    expect(filled(wrapper).length).toBeLessThanOrEqual(1)
    expect(filled(wrapper).every(element => element.attributes('data-testid') !== 'learn-v2-plan-action')).toBe(true)
  })

  it('keeps the recovery retry when the plan count is incomplete', async () => {
    const wrapper = await render({ status: 'blocked', reason: 'provider_output_invalid', sessionId: 'session_1', sessionRevision: 1, canRetryGeneration: true, planIncomplete: true })
    expect(filled(wrapper).map(element => element.attributes('data-testid'))).toEqual(['learn-v2-retry-generation'])
  })

  it('switches to session copy when the check list clears while the session stays mounted', async () => {
    const wrapper = await render({ ...withCheck, admittedChecks: admitted, reason: 'today_plan_capacity', planRoute: ROUTE })
    const sessionElement = wrapper.get('[data-testid="learn-v2-session"]').element
    expect(wrapper.get('[data-testid="learn-v2-plan-notice"]').text()).toContain('Start with your check')

    today.value = { ...session, reason: 'today_plan_capacity', planRoute: ROUTE }
    await flushPromises()

    expect(wrapper.get('[data-testid="learn-v2-session"]').element).toBe(sessionElement)
    expect(wrapper.find('[data-testid="learn-v2-check-row-ready"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-plan-notice"]').text()).toContain('Start here, or pick another session from your learning plans.')
  })

  it('uses session context for an incomplete count with an empty admitted list', async () => {
    const wrapper = await render({ ...session, admittedChecks: [], planIncomplete: true })
    const notice = expectNeutralNotice(wrapper, 'incomplete')

    expect(notice.text()).toContain('Your other sessions are in your learning plans.')
    expect(action(wrapper).classes()).toContain('underline')
    expect(wrapper.find('[data-testid="learn-v2-check-row-ready"]').exists()).toBe(false)
    expect(filled(wrapper).map(element => element.attributes('data-testid'))).toEqual(['learn-v2-start'])
  })

  it('prefers the verified overflow when both flags arrive on a blocked Today', async () => {
    const wrapper = await render({ status: 'blocked', reason: 'today_plan_capacity', planRoute: ROUTE, planIncomplete: true })
    const notice = expectNeutralNotice(wrapper, 'capacity')

    expect(wrapper.find('[data-testid="learn-v2-today-plan"]').exists()).toBe(true)
    expect(notice.text()).toContain(OVERFLOW)
    expect(notice.text()).not.toContain('Today can’t list a session right now')
  })

  it.each([
    'javascript:alert(1)',
    'https://evil.example/app/learn',
    '//evil.example/app/learn',
    '/\\evil.example/app/learn',
    '/app/learn\\..\\settings',
    '/app/learn\u0000',
    '/app/learn\n?legacy=v2',
    '/app/learn\t',
    '/app/learn\u007F',
    '/app/learn/%2f%2fevil.example',
    '/app/learn/%5Cevil.example',
    '/app/learn%2F..%2Fsettings',
    '/app/learning',
    '/app/learn/../settings',
    'app/learn',
    '',
    undefined,
  ])('falls back to the plan route for an unsafe planRoute %j', async (planRoute) => {
    const wrapper = await render({ status: 'blocked', reason: 'today_plan_capacity', planRoute })
    expect(action(wrapper).attributes('href')).toBe(LEARN_PLAN_FALLBACK_ROUTE)
  })

  it('keeps a safe Learn planRoute from the server', async () => {
    const wrapper = await render({ status: 'blocked', reason: 'today_plan_capacity', planRoute: '/app/learn?legacy=v2&plan=7' })
    expect(action(wrapper).attributes('href')).toBe('/app/learn?legacy=v2&plan=7')
  })
})

describe('learnTodayPlanNotice', () => {
  it('reads only the capacity reason and the incomplete flag', () => {
    expect(learnTodayPlanNotice(null)).toBeNull()
    expect(learnTodayPlanNotice({ reason: 'today_candidate_limit' })).toBeNull()
    expect(learnTodayPlanNotice({ planIncomplete: 'true' })).toBeNull()
    expect(learnTodayPlanNotice({ reason: 'today_plan_capacity', planRoute: ROUTE })).toEqual({ kind: 'capacity', route: ROUTE })
    expect(learnTodayPlanNotice({ planIncomplete: true, planRoute: 'https://evil.example' })).toEqual({ kind: 'incomplete', route: LEARN_PLAN_FALLBACK_ROUTE })
  })

  it('normalises the route to a same-origin Learn path', () => {
    expect(safeLearnPlanRoute('/app/learn')).toBe('/app/learn')
    expect(safeLearnPlanRoute('/app/learn/plans#top')).toBe('/app/learn/plans#top')
    expect(safeLearnPlanRoute('/app/learn?legacy=v2')).toBe(ROUTE)
    expect(safeLearnPlanRoute(42)).toBe(LEARN_PLAN_FALLBACK_ROUTE)
  })
})
