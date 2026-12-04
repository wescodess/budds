import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { flushPromises } from '@vue/test-utils'
import { learnTodayCheckRoute } from '#shared/learn-v2-today-check'

const V2 = 'learn-v2.today-check-pointer.v2'
const capabilities = vi.hoisted(() => ({ enrollment: true, delivery: true, responses: true, scoring: false, reports: false, todayCanvasChecks: true }))

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: capabilities }
})

type Subscription = { name: string, args: Record<string, unknown>, onValue: (value: unknown) => void, active: boolean }
const subscriptions: Subscription[] = []
const served = new Map<string, unknown>()
const isOnline = ref(true)
const today = ref<any>(null)
const present = vi.fn()
const start = vi.fn()
const allowed = ref(true)
const mounted: { unmount: () => void }[] = []

function key(name: string, args: Record<string, unknown>) { return `${name}:${JSON.stringify(args)}` }
function serve(name: string, args: Record<string, unknown>, value: unknown) {
  served.set(key(name, args), value)
  for (const subscription of subscriptions) {
    if (subscription.active && subscription.name === name && JSON.stringify(subscription.args) === JSON.stringify(args)) subscription.onValue(value)
  }
}
const client = {
  onUpdate: vi.fn((query: never, args: Record<string, unknown>, onValue: (value: unknown) => void) => {
    const subscription = { name: getFunctionName(query), args, onValue, active: true }
    subscriptions.push(subscription)
    const value = served.get(key(subscription.name, args))
    if (value !== undefined) onValue(value)
    return () => { subscription.active = false }
  }),
  mutation: vi.fn(),
  query: vi.fn(),
}

mockNuxtImport('useConvex', () => () => client)
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: computed(() => allowed.value), checkingAccess: computed(() => false) }))
mockNuxtImport('useConvexQuery', () => (reference: any) => getFunctionName(reference)?.includes('getToday') ? { data: today } : { data: ref(null) })
mockNuxtImport('useConvexMutation', () => (reference: any) => {
  const name = getFunctionName(reference) ?? ''
  if (name === 'learnV2Today:recordCheckPresentation') return { mutate: present }
  return { mutate: name.includes('startStudySession') ? start : vi.fn() }
})
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn() }))

class ViewportObserver {
  static instances: ViewportObserver[] = []
  targets = new Set<Element>()
  constructor(public callback: IntersectionObserverCallback, public options?: IntersectionObserverInit) { ViewportObserver.instances.push(this) }
  observe(element: Element) { this.targets.add(element) }
  unobserve(element: Element) { this.targets.delete(element) }
  disconnect() { this.targets.clear() }
  takeRecords() { return [] }
}

function intersect(element: Element, ratio: number) {
  const observer = ViewportObserver.instances.find(instance => instance.targets.has(element))
  if (!observer) throw new Error('Element is not observed')
  observer.callback([{ target: element, isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry], observer as never)
}
function row(wrapper: any, reference: string) { return wrapper.get(`[data-check-reference="${reference}"]`).element as Element }
async function show(element: Element, ratio = 1) {
  intersect(element, ratio)
  await flushPromises()
}
const canvasOnly = (admission = canvasAdmission('ref_1', 'opp_1', 3, true)) => ({ status: 'pending', nextScheduledAt: null, admittedChecks: [admission], checkPointers: envelope([pointer('ref_1')]) })
const presented = () => present.mock.calls.map(([args]) => args)
class HeldMutationObserver {
  observe() {}
  disconnect() {}
  takeRecords() { return [] }
}
function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

function pointer(reference: string, state = 'ready') {
  const threadId = `thread_${reference}`
  return { version: V2, reference, state, timing: 'about_a_week', destination: { kind: 'canvas', threadId, route: learnTodayCheckRoute(threadId, reference) } }
}
function envelope(checks: unknown[], more: Record<string, unknown> = {}) {
  return { status: 'available', reasonCode: null, checks, isDone: true, continueCursor: null, ...more }
}
function canvasAdmission(reference: string, assessmentOpportunityId: string, ledgerRevision: number, primary = false) {
  const threadId = `thread_${reference}`
  return { reference, assessmentOpportunityId, ledgerRevision, primary, state: 'ready', destination: { kind: 'canvas', threadId, route: learnTodayCheckRoute(threadId, reference) } }
}
function nativeAdmission(reference: string, assessmentOpportunityId: string, ledgerRevision: number, studySessionId = 'session_1') {
  return { reference, assessmentOpportunityId, ledgerRevision, primary: true, state: 'ready', destination: { kind: 'today', studySessionId, sessionRevision: 1, contentRevision: 2 } }
}
const ready = { status: 'ready', sessionId: 'session_1', sessionRevision: 1, content: { revision: 2 }, plan: { recordRevision: 3, blueprintRecordRevision: 4 }, objective: { title: 'Explain enzymes', estimatedMinutes: 12 }, scheduledStartAt: 0, timezone: 'UTC' }
const pagePath = ['~', 'pages', 'app', 'learn', 'today.vue'].join('/')

async function mountToday(value: unknown) {
  today.value = value
  const Page = await import(pagePath)
  const wrapper = await mountSuspended(Page.default, { attachTo: document.body, global: { stubs: { LearnV2CalendarProjectionCard: true } } })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

describe('Today check presentation acknowledgment', () => {
  beforeEach(() => {
    Object.assign(capabilities, { enrollment: true, delivery: true, responses: true, todayCanvasChecks: true })
    subscriptions.length = 0
    served.clear()
    client.onUpdate.mockClear()
    present.mockReset().mockResolvedValue({ status: 'recorded' })
    start.mockReset().mockResolvedValue({ sessionContentRevision: 2 })
    allowed.value = true
    isOnline.value = true
    today.value = null
    ViewportObserver.instances.length = 0
    vi.stubGlobal('IntersectionObserver', ViewportObserver)
    setVisibility('visible')
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('acknowledges a Canvas row only once it is in the visible viewport, with that row’s pair', async () => {
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    expect(present).not.toHaveBeenCalled()

    await show(row(wrapper, 'ref_1'), 0.2)
    expect(present).not.toHaveBeenCalled()

    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)
    expect(present).toHaveBeenCalledWith({ assessmentOpportunityId: 'opp_1', ledgerRevision: 3 })
  })

  it('acknowledges every visible actionable row, including secondary rows, but not saved receipts', async () => {
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null,
      admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true), canvasAdmission('ref_2', 'opp_2', 4)],
      checkPointers: envelope([pointer('ref_1'), pointer('ref_2'), pointer('ref_3', 'saved_scoring')]) })
    await show(row(wrapper, 'ref_1'))
    await show(row(wrapper, 'ref_2'))
    expect(() => intersect(row(wrapper, 'ref_3'), 1)).toThrow('Element is not observed')
    expect(present.mock.calls.map(([args]) => args)).toEqual([
      { assessmentOpportunityId: 'opp_1', ledgerRevision: 3 },
      { assessmentOpportunityId: 'opp_2', ledgerRevision: 4 },
    ])
  })

  it('does not resend the same revision on unrelated updates, and acknowledges a new revision', async () => {
    const base = { status: 'pending', nextScheduledAt: null, checkPointers: envelope([pointer('ref_1')]) }
    const wrapper = await mountToday({ ...base, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)] })
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)

    today.value = { ...base, reason: 'Still preparing', admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)] }
    await flushPromises()
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)

    today.value = { ...base, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 5, true)] }
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(2)
    expect(present).toHaveBeenLastCalledWith({ assessmentOpportunityId: 'opp_1', ledgerRevision: 5 })
  })

  it('follows the admission continuation and acknowledges a later-page row through its cursor', async () => {
    serve('learnV2Today:getToday', { pointerVersion: V2, admissionCursor: 6 }, { status: 'pending', admittedChecks: [canvasAdmission('ref_2', 'opp_2', 9)], admittedChecksContinuation: 9 })
    serve('learnV2Today:getToday', { pointerVersion: V2, admissionCursor: 9 }, { status: 'pending', admittedChecksContinuation: 9 })
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 6, true)], admittedChecksContinuation: 6,
      checkPointers: envelope([pointer('ref_1'), pointer('ref_2')]) })
    const todayReads = client.onUpdate.mock.calls.filter(([query]) => getFunctionName(query) === 'learnV2Today:getToday').map(([, args]) => args)
    expect(todayReads).toEqual([{ pointerVersion: V2, admissionCursor: 6 }, { pointerVersion: V2, admissionCursor: 9 }])

    await show(row(wrapper, 'ref_2'))
    expect(present).toHaveBeenCalledWith({ assessmentOpportunityId: 'opp_2', ledgerRevision: 9, admissionCursor: 6 })
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenLastCalledWith({ assessmentOpportunityId: 'opp_1', ledgerRevision: 6 })

    wrapper.unmount()
    expect(subscriptions.filter(item => item.name === 'learnV2Today:getToday').every(item => !item.active)).toBe(true)
  })

  it('acknowledges the native Today lesson row from its visible Start action, but not once the session has begun', async () => {
    const wrapper = await mountToday({ ...ready, admittedChecks: [nativeAdmission('native_1', 'opp_native', 2), nativeAdmission('native_2', 'opp_other', 3, 'session_2')] })
    await show(wrapper.get('[data-testid="learn-v2-start"]').element)
    expect(presented()).toEqual([{ assessmentOpportunityId: 'opp_native', ledgerRevision: 2 }])

    await wrapper.get('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()
    expect(start).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="learn-v2-start"]').exists()).toBe(false)
    today.value = { ...ready, admittedChecks: [nativeAdmission('native_1', 'opp_native', 5)] }
    await flushPromises()
    setVisibility('visible')
    await flushPromises()
    expect(presented()).toEqual([{ assessmentOpportunityId: 'opp_native', ledgerRevision: 2 }])
  })

  it.each([
    ['an offscreen', (state: string) => ({ checkPointers: envelope([pointer('ref_1', state)]) })],
    ['a locked', (state: string) => ({ assessment: { kind: 'check', reasonCode: null, state: null, check: pointer('ref_1', state) }, checkPointers: envelope([pointer('ref_1', state)]) })],
  ])('never acknowledges %s native lesson when a visible Canvas row changes state in place', async (_, rows) => {
    vi.stubGlobal('MutationObserver', HeldMutationObserver)
    const native = nativeAdmission('native_1', 'opp_native', 2)
    const wrapper = await mountToday({ ...ready, ...rows('ready'), admittedChecks: [native, canvasAdmission('ref_1', 'opp_1', 3)] })
    const element = row(wrapper, 'ref_1')
    await show(element)
    expect(presented()).toEqual([{ assessmentOpportunityId: 'opp_1', ledgerRevision: 3 }])

    today.value = { ...ready, ...rows('saved_scoring'), admittedChecks: [native] }
    await flushPromises()
    expect(element.isConnected).toBe(true)
    expect(element.getAttribute('data-testid')).toBe('learn-v2-check-row-saved_scoring')
    setVisibility('visible')
    intersect(element, 1)
    await flushPromises()
    expect(presented()).toEqual([{ assessmentOpportunityId: 'opp_1', ledgerRevision: 3 }])
  })

  it('does not acknowledge a native admission while a check locks the lesson', async () => {
    const check = pointer('lock_1')
    const wrapper = await mountToday({ ...ready, assessment: { kind: 'check', reasonCode: null, state: null, check },
      admittedChecks: [nativeAdmission('native_1', 'opp_native', 2)], checkPointers: envelope([check]) })
    expect(wrapper.find('[data-testid="learn-v2-start"]').exists()).toBe(false)
    await show(row(wrapper, 'lock_1'))
    expect(present).not.toHaveBeenCalled()
  })

  it('ignores a stale in-flight result after its row is pruned and listed again', async () => {
    vi.useFakeTimers()
    const replies: ((value: unknown) => void)[] = []
    present.mockImplementation(() => new Promise((done) => { replies.push(done) }))
    const wrapper = await mountToday(canvasOnly())
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)

    today.value = { status: 'pending', nextScheduledAt: null, checkPointers: envelope([pointer('ref_1')]) }
    await flushPromises()
    today.value = canvasOnly()
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(2)

    replies[0]!(undefined)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(present).toHaveBeenCalledTimes(2)
    replies[1]!({ status: 'recorded' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(2)
  })

  it('tears down continuation reads when access is withdrawn', async () => {
    serve('learnV2Today:getToday', { pointerVersion: V2, admissionCursor: 6 }, { status: 'pending', admittedChecks: [canvasAdmission('ref_2', 'opp_2', 9)] })
    const wrapper = await mountToday({ ...canvasOnly(canvasAdmission('ref_1', 'opp_1', 6, true)), admittedChecksContinuation: 6 })
    const reads = () => subscriptions.filter(item => item.name === 'learnV2Today:getToday')
    expect(reads().filter(item => item.active)).toHaveLength(1)

    allowed.value = false
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-v2-today-denied"]').exists()).toBe(true)
    expect(reads().every(item => !item.active)).toBe(true)
    expect(present).not.toHaveBeenCalled()
  })

  it('retries at once on reconnect instead of waiting out a pending backoff', async () => {
    vi.useFakeTimers()
    present.mockRejectedValue(new Error('offline'))
    const wrapper = await mountToday(canvasOnly())
    await show(row(wrapper, 'ref_1'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(present).toHaveBeenCalledTimes(2)

    isOnline.value = false
    await flushPromises()
    present.mockResolvedValue({ status: 'recorded' })
    isOnline.value = true
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(3)
  })

  it('retries when the mutation reports a transport failure without throwing', async () => {
    vi.useFakeTimers()
    present.mockResolvedValueOnce(undefined)
    const wrapper = await mountToday(canvasOnly())
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(presented()).toEqual([{ assessmentOpportunityId: 'opp_1', ledgerRevision: 3 }, { assessmentOpportunityId: 'opp_1', ledgerRevision: 3 }])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(2)
  })

  it('holds a retry while the row is offscreen and sends it once the row is back in view', async () => {
    vi.useFakeTimers()
    present.mockRejectedValueOnce(new Error('transient'))
    const wrapper = await mountToday(canvasOnly())
    const element = row(wrapper, 'ref_1')
    await show(element)
    await show(element, 0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(1)

    await show(element)
    expect(present).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(2)
  })

  it('waits for a foreground tab before acknowledging', async () => {
    setVisibility('hidden')
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    expect(present).not.toHaveBeenCalled()

    setVisibility('visible')
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(1)
  })

  it('retries transport failures with the same pair, a bounded number of times, and again once back online', async () => {
    vi.useFakeTimers()
    present.mockRejectedValue(new Error('offline'))
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)

    for (const delay of [1_000, 5_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(delay)
    }
    expect(present).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(present).toHaveBeenCalledTimes(4)
    expect(new Set(present.mock.calls.map(([args]) => JSON.stringify(args)))).toEqual(new Set([JSON.stringify({ assessmentOpportunityId: 'opp_1', ledgerRevision: 3 })]))

    isOnline.value = false
    await flushPromises()
    present.mockResolvedValue({ status: 'recorded' })
    isOnline.value = true
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(present).toHaveBeenCalledTimes(5)
  })

  it('sends nothing while offline and acknowledges once the connection returns', async () => {
    isOnline.value = false
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    expect(present).not.toHaveBeenCalled()
    isOnline.value = true
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(1)
  })

  it('drops a pending retry when the row disappears and fires nothing after unmount', async () => {
    vi.useFakeTimers()
    present.mockRejectedValue(new Error('transient'))
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)
    today.value = { status: 'pending', nextScheduledAt: null }
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(1)

    today.value = { status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_2', 'opp_2', 4, true)], checkPointers: envelope([pointer('ref_2')]) }
    await flushPromises()
    await show(row(wrapper, 'ref_2'))
    expect(present).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    isOnline.value = false
    await flushPromises()
    isOnline.value = true
    setVisibility('visible')
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(2)
  })

  it('ignores a result that lands after unmount', async () => {
    let resolve!: (value: unknown) => void
    present.mockImplementation(() => new Promise((done) => { resolve = done }))
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    wrapper.unmount()
    resolve({ status: 'recorded' })
    await flushPromises()
    setVisibility('visible')
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(1)
  })

  it('stops acknowledging once the server reports the capability disabled', async () => {
    present.mockResolvedValue({ status: 'disabled' })
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    expect(present).toHaveBeenCalledTimes(1)
    today.value = { status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 4, true)], checkPointers: envelope([pointer('ref_1')]) }
    await flushPromises()
    expect(present).toHaveBeenCalledTimes(1)
  })

  it('settles an unavailable answer without retrying the same pair', async () => {
    vi.useFakeTimers()
    present.mockResolvedValue({ status: 'unavailable' })
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, admittedChecks: [canvasAdmission('ref_1', 'opp_1', 3, true)], checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(present).toHaveBeenCalledTimes(1)
  })

  it('sends nothing for a row without an admission or on an empty Today', async () => {
    const wrapper = await mountToday({ status: 'pending', nextScheduledAt: null, checkPointers: envelope([pointer('ref_1')]) })
    await show(row(wrapper, 'ref_1'))
    today.value = { status: 'empty', nextScheduledAt: null }
    await flushPromises()
    expect(present).not.toHaveBeenCalled()
  })

  it.each([
    ['all measurement capabilities off', { enrollment: false, delivery: false, responses: false, todayCanvasChecks: false }],
    ['delivery and enrollment off', { enrollment: false, delivery: false }],
  ])('never observes rows or acknowledges with %s', async (_, flags) => {
    Object.assign(capabilities, flags)
    serve('learnV2Today:getToday', { pointerVersion: V2, admissionCursor: 6 }, { status: 'pending', admittedChecks: [canvasAdmission('ref_2', 'opp_2', 9)] })
    const wrapper = await mountToday({ ...ready, admittedChecks: [nativeAdmission('native_1', 'opp_native', 2), canvasAdmission('ref_1', 'opp_1', 3)], admittedChecksContinuation: 6,
      checkPointers: envelope([pointer('ref_1')]) })
    expect(ViewportObserver.instances).toHaveLength(0)
    expect(client.onUpdate.mock.calls.some(([query]) => getFunctionName(query) === 'learnV2Today:getToday')).toBe(false)
    setVisibility('visible')
    await flushPromises()
    wrapper.unmount()
    expect(present).not.toHaveBeenCalled()
  })
})
