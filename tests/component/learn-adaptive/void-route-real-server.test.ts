import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { api } from '~~/convex/_generated/api'
import { LEARN_V2_PUBLIC_API_VERSION } from '~~/convex/lib/learnV2PublicContract'
import { syntheticDeliveryProtocol } from '../../fixtures/learn-v2-assessment-delivery'
import { instructionalReservationSemanticAdapter } from '~~/convex/lib/learnV2ArtifactLineage'
import { canvasCheckEndpoints, canvasCheckScoreArgs, canvasCheckStartArgs, canvasCheckSubmitArgs, canvasCheckTeachingReference } from '~/utils/learn-canvas-check'
import { canvasCheckServerFixture, restoreCanvasCheckManifest } from '../support/canvas-check-server'

const policy = vi.hoisted(() => ({ protocol: null as unknown, scorer: null as unknown, todayCanvas: false }))
vi.mock('#shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    responses: true, enrollment: true, delivery: true, scoring: true, get todayCanvasChecks() { return policy.todayCanvas } } }
})
vi.mock('~~/convex/lib/learnV2MeasurementAssignment', async original => {
  const value = await original<typeof import('~~/convex/lib/learnV2MeasurementAssignment')>()
  return { ...value, getFrozenLearnMeasurementProtocol: () => policy.protocol }
})
vi.mock('~~/convex/lib/learnV2MeasurementScorerInventory', () => ({ getLearnMeasurementScorer: async () => policy.scorer }))

type Server = { query: (reference: never, args: unknown) => Promise<unknown>, mutation: (reference: never, args: unknown) => Promise<unknown>, action: (reference: never, args: unknown) => Promise<unknown> }
const bridge = vi.hoisted(() => ({ server: null as unknown }))
const server = () => bridge.server as Server
const liveReads = new Set<() => unknown>()
async function command<T>(run: () => Promise<T>) {
  const result = await run()
  for (const read of [...liveReads]) read()
  return result
}
const requestedRoute = reactive({ params: { threadId: '' }, query: { activity: undefined as string | undefined, check: undefined as string | undefined } })
const isOnline = ref(true)

mockNuxtImport('useLearnAdaptiveAccess', () => () => ({ allowed: ref(true), checkingAccess: ref(false), fallbackRoute: ref({ name: 'app-learn', href: '/app/learn', label: 'Back to Learn' }) }))
mockNuxtImport('useRoute', () => () => requestedRoute)
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvexQuery', () => (reference: never, args: unknown, options?: { enabled?: unknown }) => {
  const data = shallowRef<unknown>(undefined)
  const error = shallowRef<unknown>(null)
  const pending = ref(true)
  const load = async () => {
    if (toValue(options?.enabled as never) === false) { pending.value = false; return }
    pending.value = true
    try { data.value = await server().query(reference, toValue(args as never)) }
    catch (cause) { error.value = cause; data.value = null }
    finally { pending.value = false }
  }
  watch(() => [JSON.stringify(toValue(args as never)), toValue(options?.enabled as never)], load, { immediate: true })
  liveReads.add(load)
  onScopeDispose(() => liveReads.delete(load))
  return { data, error, pending, status: computed(() => pending.value ? 'pending' : 'success'), refresh: load, execute: load }
})
mockNuxtImport('useConvex', () => () => ({
  query: (reference: never, args: unknown) => server().query(reference, args),
  mutation: (reference: never, args: unknown) => command(() => server().mutation(reference, args)),
  action: (reference: never, args: unknown) => command(() => server().action(reference, args)),
  onUpdate: (reference: never, args: unknown, onValue: (value: unknown) => void, onError?: (cause: Error) => void) => {
    let live = true
    const read = () => server().query(reference, args).then(value => { if (live) onValue(value) }, cause => { if (live) onError?.(cause as Error) })
    void read()
    liveReads.add(read)
    return () => { live = false; liveReads.delete(read) }
  },
}))
mockNuxtImport('useConvexMutation', () => (reference: never) => ({ mutate: (args: unknown) => command(() => server().mutation(reference, args)) }))
mockNuxtImport('useConvexAction', () => (reference: never) => ({ mutate: (args: unknown) => command(() => server().action(reference, args)) }))

const path = ['~', 'pages', 'app', 'learn', 'void', '[threadId].vue'].join('/')
beforeAll(async () => { await import(path) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  policy.protocol = syntheticDeliveryProtocol(); policy.scorer = null; policy.todayCanvas = false
  isOnline.value = true
  requestedRoute.query.check = undefined
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})
afterEach(() => {
  restoreCanvasCheckManifest()
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
})

function visible(wrapper: VueWrapper, selector: string) {
  const node = wrapper.find(selector)
  if (!node.exists()) return false
  for (let element: Element | null = node.element; element; element = element.parentElement) {
    if ((element as HTMLElement).style?.display === 'none') return false
  }
  return true
}

type Fixture = Awaited<ReturnType<typeof canvasCheckServerFixture>>
async function mountRoute(f: Fixture, check?: string) {
  bridge.server = f.owner
  requestedRoute.params.threadId = f.threadId
  requestedRoute.query.check = check
  const Page = await import(path)
  const wrapper = await mountSuspended(Page.default, { route: `/app/learn/void/${f.threadId}${check ? `?check=${check}` : ''}`, attachTo: document.body })
  await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-canvas-check"]').exists() || wrapper.find('[data-testid="learn-current-source-recovery"]').exists()).toBe(true), { timeout: 5000 })
  await flushPromises()
  return wrapper
}

async function expectPhase(f: Fixture, selector: string, check?: string) {
  const wrapper = await mountRoute(f, check)
  await vi.waitFor(() => expect(wrapper.find(selector).exists()).toBe(true), { timeout: 5000 })
  const thread = await f.owner.query(api.learnAdaptive.getThread, { threadId: f.threadId }) as { thread: { evidenceState: string } }
  const seen = { selector, evidenceState: thread.thread.evidenceState, check: visible(wrapper, '[data-testid="learn-canvas-check"]'),
    phase: visible(wrapper, selector), recovery: wrapper.find('[data-testid="learn-current-source-recovery"]').exists() }
  expect(seen).toMatchObject({ check: true, phase: true, recovery: false })
  return { wrapper, seen }
}

async function opportunityPhase(f: Fixture) {
  return (await f.t.run(ctx => ctx.db.get(f.row._id)))!.phase
}

describe('the Void route shows an authorized Canvas check at every phase, from registered endpoints', () => {
  it.each([
    ['a Canvas-native check', 'canvas', false, true],
    ['a Canvas-native check', 'canvas', false, false],
    ['a Canvas-native check', 'canvas', true, true],
    ['a Canvas-native check', 'canvas', true, false],
    ['a Today-cohort check on the Canvas', 'today', false, true],
    ['a Today-cohort check on the Canvas', 'today', true, false],
  ] as const)('%s (entry %s, todayCanvasChecks %s, pass %s)', async (_label, entryPoint, todayCanvas, pass) => {
    policy.todayCanvas = true
    const f = await canvasCheckServerFixture(policy, entryPoint, pass)
    policy.todayCanvas = todayCanvas
    const check = entryPoint === 'today' ? f.row.delayedCheckId : undefined
    const unmount = (value: { wrapper: VueWrapper }) => value.wrapper.unmount()

    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-entry"] [data-testid="learn-canvas-check-start"]', check))

    expect(await f.owner.mutation(canvasCheckEndpoints.start, canvasCheckStartArgs(await f.bind(), `route_start_${entryPoint}_12345`)!)).toMatchObject({ kind: 'attached' })
    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-question"]', check))

    const sealed = await f.owner.mutation(canvasCheckEndpoints.submit, canvasCheckSubmitArgs(await f.bind(), {
      response: 'Enzymes keep their shape only inside the range their organism lives in.', confidence: 3, idempotencyKey: `route_submit_${entryPoint}_12345` })!) as { kind: string, submissionId: string }
    expect(sealed.kind).toBe('accepted')
    isOnline.value = false
    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-receipt"][data-receipt="saved"]', check))
    isOnline.value = true

    expect(await opportunityPhase(f)).toBe('submitted_sealed')
    await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'retryable_failure' }))
    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-receipt"][data-receipt="scoring_failed"] [data-testid="learn-canvas-check-retry-score"]', check))
    await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'submitted_sealed' }))

    expect(await f.owner.action(canvasCheckEndpoints.score, canvasCheckScoreArgs(await f.bind(), sealed.submissionId))).toMatchObject({ kind: 'accepted', status: 'completed' })
    const reference = canvasCheckTeachingReference(f.row._id)
    await f.owner.mutation(canvasCheckEndpoints.publishFeedback, reference)
    const result = await expectPhase(f, `[data-testid="learn-canvas-check-receipt"][data-receipt="${pass ? 'passed' : 'not_yet'}"]`, check)
    await vi.waitFor(() => expect(visible(result.wrapper, '[data-testid="learn-canvas-check-feedback"]')).toBe(true), { timeout: 5000 })
    if (!pass) {
      expect(visible(result.wrapper, '[data-testid="learn-canvas-check-lesson"]')).toBe(true)
      await result.wrapper.get('[data-testid="learn-canvas-check-try-practice"]').trigger('click')
      await vi.waitFor(() => expect(visible(result.wrapper, '[data-testid="learn-canvas-check-practice-prompt"]')).toBe(true), { timeout: 5000 })
    }
    expect(result.wrapper.find('[data-testid="learn-current-source-recovery"]').exists()).toBe(false)
    unmount(result)

    await f.t.run(ctx => ctx.db.patch(f.row._id, { phase: 'reconciliation_required' }))
    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-receipt"][data-receipt="unconfirmed"]', check))

    await f.t.run(ctx => ctx.db.patch(sealed.submissionId as never, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() }))
    unmount(await expectPhase(f, '[data-testid="learn-canvas-check-receipt"][data-receipt="invalid"]', check))
  }, 120_000)

  it.each([
    ['cancelled', 'awaiting its start', false],
    ['abandoned', 'awaiting its start', false],
    ['cancelled', 'open', true],
    ['abandoned', 'open', true],
  ] as const)('shows the approved not-ready state for a check %s while %s, after the registered terminalization command', async (reason, _when, started) => {
    const f = await canvasCheckServerFixture(policy, 'canvas', true)
    if (started) expect(await f.owner.mutation(canvasCheckEndpoints.start, canvasCheckStartArgs(await f.bind(), `route_terminal_start_${reason}_12345`)!)).toMatchObject({ kind: 'attached' })
    const target = { assessmentOpportunityId: f.row._id }
    const state = await f.owner.query(canvasCheckEndpoints.responseState, { version: LEARN_V2_PUBLIC_API_VERSION, target }) as { revision: number }
    expect(await f.owner.mutation(api.learnV2Responses.terminalizeResponse, { version: LEARN_V2_PUBLIC_API_VERSION, target, expectedRevision: state.revision,
      idempotencyKey: `route_terminal_${reason}_${started}_12345`, reason })).toMatchObject({ status: 'terminal' })
    expect(await f.projection()).toMatchObject({ status: 'blocked', assessment: { phase: reason, reasonCode: 'not_admitted', observations: 'no_observations' } })
    bridge.server = f.owner
    requestedRoute.params.threadId = f.threadId
    const Page = await import(path)
    const wrapper = await mountSuspended(Page.default, { route: `/app/learn/void/${f.threadId}`, attachTo: document.body })
    await vi.waitFor(() => expect(visible(wrapper, '[data-testid="learn-canvas-check-unavailable"]')).toBe(true), { timeout: 5000 })
    expect(wrapper.get('[data-testid="learn-canvas-check-unavailable"] h2').text()).toBe('Your check isn’t ready yet')
    expect(visible(wrapper, '[data-testid="learn-canvas-check-leave"]')).toBe(true)
    for (const testId of ['question', 'answer', 'submit', 'start', 'receipt', 'retry-score', 'practice', 'try-practice']) {
      expect(wrapper.find(`[data-testid="learn-canvas-check-${testId}"]`).exists()).toBe(false)
    }
    expect(wrapper.find('[data-testid="learn-current-source-recovery"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-adaptive-canvas"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Evidence is blocked')
    expect(wrapper.text()).not.toMatch(/mastery|delayed|retained/i)
    const leave = wrapper.get('[data-testid="learn-canvas-check-leave"]')
    expect(leave.text()).toBe('Back to Learn')
    const push = vi.spyOn(wrapper.vm.$router, 'push').mockResolvedValue(undefined)
    await leave.trigger('click')
    expect(push).toHaveBeenCalledWith('/app/learn')
    wrapper.unmount()
  }, 60_000)

  it.each([false, true])('keeps practice going from a result_unconfirmed receipt with todayCanvasChecks %s', async (todayCanvas) => {
    policy.todayCanvas = true
    const f = await canvasCheckServerFixture(policy, 'canvas', false, { teachingBlocks: ['faded_example'] })
    policy.todayCanvas = todayCanvas
    expect(await f.owner.mutation(canvasCheckEndpoints.start, canvasCheckStartArgs(await f.bind(), `route_continuity_start_${todayCanvas}_12345`)!)).toMatchObject({ kind: 'attached' })
    const sealed = await f.owner.mutation(canvasCheckEndpoints.submit, canvasCheckSubmitArgs(await f.bind(), {
      response: 'Enzyme B is probably just a slower enzyme.', confidence: 2, idempotencyKey: `route_continuity_submit_${todayCanvas}_12345` })!) as { kind: string, submissionId: string }
    expect(sealed.kind).toBe('accepted')
    expect(await f.owner.action(canvasCheckEndpoints.score, canvasCheckScoreArgs(await f.bind(), sealed.submissionId))).toMatchObject({ kind: 'accepted', status: 'completed' })
    const scored = await f.bind()
    expect(scored.receipt).toMatchObject({ state: 'result_ready', postSealReference: canvasCheckTeachingReference(f.row._id) })
    const opened = await f.owner.mutation(canvasCheckEndpoints.openPractice, canvasCheckTeachingReference(f.row._id)) as { status: string, practice: { responseSlotId: string, revision: number, prompt: string } | null }
    if (opened.status !== 'available' || !opened.practice) throw new Error(JSON.stringify(opened))

    await f.t.run(async ctx => {
      await ctx.db.patch(f.row._id, { phase: 'reconciliation_required', authoritativeAttemptId: undefined })
      const teaching = await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
        q.eq('userId', f.row.userId).eq('submissionId', sealed.submissionId as never)).unique()
      if (!teaching || teaching.content.status !== 'pending') throw new Error('Expected unpublished score-based teaching')
      await ctx.db.patch(teaching._id, { attemptId: null })
    })
    expect(await f.owner.query(canvasCheckEndpoints.teaching, canvasCheckTeachingReference(f.row._id)))
      .toMatchObject({ status: 'available', availability: { practice: { status: 'available' } }, practice: opened.practice })
    const unconfirmed = await f.projection()
    expect(unconfirmed?.checkReceipt).toMatchObject({ state: 'result_unconfirmed', postSealReference: canvasCheckTeachingReference(f.row._id) })
    expect(unconfirmed?.assessment).toBeUndefined()

    const { wrapper } = await expectPhase(f, '[data-testid="learn-canvas-check-receipt"][data-receipt="unconfirmed"]')
    await vi.waitFor(() => expect(visible(wrapper, '[data-testid="learn-canvas-check-continue-practice"]')).toBe(true), { timeout: 5000 })
    expect(wrapper.find('[data-testid="learn-canvas-check-retry-score"]').exists()).toBe(false)
    await wrapper.get('[data-testid="learn-canvas-check-continue-practice"]').trigger('click')
    await vi.waitFor(() => expect(visible(wrapper, '[data-testid="learn-canvas-check-practice-prompt"]')).toBe(true), { timeout: 5000 })
    expect(wrapper.get('[data-testid="learn-canvas-check-practice-prompt"]').text()).toBe(opened.practice.prompt)
    await wrapper.get('[data-testid="learn-canvas-check-practice-answer"]').setValue('Each enzyme works best where its organism lives.')
    await wrapper.get('[data-testid="learn-canvas-check-practice-submit"]').trigger('click')
    await vi.waitFor(() => expect(visible(wrapper, '[data-testid="learn-canvas-check-practice-saved"]')).toBe(true), { timeout: 5000 })
    expect(await f.owner.query(canvasCheckEndpoints.responseState, { version: LEARN_V2_PUBLIC_API_VERSION, target: { responseSlotId: opened.practice.responseSlotId as never } }))
      .toMatchObject({ status: 'available', state: 'accepted' })
    expect(wrapper.find('[data-testid="learn-current-source-recovery"]').exists()).toBe(false)
    wrapper.unmount()
  }, 60_000)
})
