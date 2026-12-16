import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, provide, reactive, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName } from 'convex/server'
import { useRouter } from '#imports'
import { TeachingReadDeniedError } from '~/composables/useTeachingQuery'
import LearnCalibrationPage from '~/pages/app/learn/[learningVoidId]/calibration.vue'

type Listener = {
  name: string
  args: unknown
  onValue: (value: unknown) => void
  onError?: (error: Error) => void
  alive: boolean
}

const CONTRACT = 'learn-v2.teaching.v1' as const

const routeState = reactive({
  params: { learningVoidId: 'void_cs' } as Record<string, string>,
  query: {} as Record<string, string | undefined>,
})

const pushedRoutes: string[] = []
const allowed = ref(true)
const checkingAccess = ref(false)
const treatmentContract = ref<'learn-v2.teaching.v1' | null>(null)
const activeListeners = new Set<Listener>()
const subscribedNames: string[] = []
const actionCalls: Array<{ name: string, args: Record<string, unknown> }> = []
const mutationCalls: Array<{ name: string, args: Record<string, unknown> }> = []

let queryResolver: (name: string, args: unknown) => { kind: 'value', value: unknown } | { kind: 'error', error: Error } = () => ({ kind: 'value', value: null })
let actionResolver: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ ok: true })
let mutationResolver: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ ok: true })

function pushQueryUpdate(targetName: string, update: { kind: 'value', value: unknown } | { kind: 'error', error: Error }) {
  for (const listener of activeListeners) {
    if (!listener.alive || listener.name !== targetName) continue
    if (update.kind === 'value') listener.onValue(update.value)
    else listener.onError?.(update.error)
  }
}

function createMockClient() {
  return {
    onUpdate: (reference: never, args: unknown, onValue: (value: unknown) => void, onError?: (error: Error) => void) => {
      const name = getFunctionName(reference)
      subscribedNames.push(name)
      const listener: Listener = { name, args, onValue, onError, alive: true }
      activeListeners.add(listener)
      queueMicrotask(() => {
        if (!listener.alive) return
        const resolved = queryResolver(name, args)
        if (resolved.kind === 'value') onValue(resolved.value)
        else onError?.(resolved.error)
      })
      return () => {
        listener.alive = false
        activeListeners.delete(listener)
      }
    },
  }
}

mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useLearnV2Access', () => () => ({
  allowed,
  checkingAccess,
  treatmentContract: treatmentContract as Ref<'learn-v2.teaching.v1' | null>,
}))
mockNuxtImport('useConvexQuery', () => () => ({
  data: ref(null),
  pending: ref(false),
  error: ref(null),
  refresh: async () => {},
}))
mockNuxtImport('useConvex', () => () => createMockClient())
mockNuxtImport('useConvexAction', () => (reference: never) => ({
  mutate: vi.fn(async (args: Record<string, unknown>) => {
    const name = getFunctionName(reference)
    actionCalls.push({ name, args })
    return await actionResolver(name, args)
  }),
}))
mockNuxtImport('useConvexMutation', () => (reference: never) => ({
  mutate: vi.fn(async (args: Record<string, unknown>) => {
    const name = getFunctionName(reference)
    mutationCalls.push({ name, args })
    return await mutationResolver(name, args)
  }),
}))

async function mountCalibrationPage(route = '/app/learn/void_cs/calibration') {
  const client = createMockClient()
  const Host = defineComponent({
    setup() {
      provide(CONVEX_INJECTION_KEY, client as never)
      return () => h(LearnCalibrationPage)
    },
  })
  const wrapper = await mountSuspended(Host, {
    attachTo: document.body,
    route,
  })
  await flushPromises()
  await nextTick()
  return wrapper
}

function makeCalibrationState(attempts: Array<{ _id: string, objectiveId: string, attemptedAt: number }> = [], overrides?: {
  voidId?: string
  status?: string
  voidRevision?: number
  blueprintId?: string
  blueprintRecordRevision?: number
  completed?: boolean
  planPreview?: {
    _id: string
    status: 'draft'
    revision: number
    recordRevision: number
    feasibility?: 'pending' | 'feasible' | 'infeasible'
    reasonCodes: string[]
    scheduleInput?: {
      version: 'learn-v2.schedule-input.v1'
      timezone: string
      startLocalDate: string
      targetLocalDate: string | null
      sessionMinutes: number
      availability: Array<{ weekday: number, start: string, end: string }>
      blackoutDates: string[]
      reviewIntervalsDays: number[]
      minRestMinutes: number
    }
  } | null
  objectives?: Array<{ _id: string, order: number, title: string, capability: string, coverage?: string, calibratable: boolean }>
}) {
  return {
    learningVoid: { _id: overrides?.voidId ?? 'void_cs', status: overrides?.status ?? 'calibration', revision: overrides?.voidRevision ?? 2 },
    currentBlueprint: { _id: overrides?.blueprintId ?? 'bp_cs', status: 'accepted', revision: 1, recordRevision: overrides?.blueprintRecordRevision ?? 4 },
    objectives: overrides?.objectives ?? [
      { _id: 'obj_1', order: 0, title: 'Discrete Induction', capability: 'Withdrawn discrete math capability 1', coverage: 'strong', calibratable: false },
      { _id: 'obj_2', order: 1, title: 'Graph Invariants', capability: 'Withdrawn discrete math capability 2', coverage: 'strong', calibratable: false },
      { _id: 'obj_3', order: 2, title: 'Asymptotic Bounds', capability: 'Surviving algorithm analysis capability 3', coverage: 'strong', calibratable: true },
      { _id: 'obj_4', order: 3, title: 'Recursion Trees', capability: 'Surviving recursion design capability 4', coverage: 'strong', calibratable: true },
      { _id: 'obj_5', order: 4, title: 'Heap Operations', capability: 'Surviving priority queue capability 5', coverage: 'strong', calibratable: true },
    ],
    calibration: {
      attempts: [...attempts],
      completed: overrides?.completed ?? false,
    },
    planPreview: overrides?.planPreview ?? null,
  }
}

describe('Calibration partial-withdrawal recovery (/app/learn/:learningVoidId/calibration)', () => {
  beforeEach(() => {
    routeState.params.learningVoidId = 'void_cs'
    pushedRoutes.length = 0
    vi.spyOn(useRouter(), 'push').mockImplementation(async (target) => {
      pushedRoutes.push(typeof target === 'string' ? target : String(target))
      return undefined as never
    })
    allowed.value = true
    checkingAccess.value = false
    treatmentContract.value = null
    activeListeners.clear()
    subscribedNames.length = 0
    actionCalls.length = 0
    mutationCalls.length = 0
    queryResolver = () => ({ kind: 'value', value: null })
    actionResolver = async () => ({ attemptId: 'att_1', result: 'provisionally_known', replayed: false })
    mutationResolver = async () => ({ _id: 'void_cs', status: 'plan_review', revision: 3 })
  })

  afterEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
  })

  it('recovers surviving calibratable objectives from getCalibrationState when getMission denies with unavailable, submits 3 cold attempts with fresh pins, retains keyboard focus, and completes calibration', async () => {
    const attempts: Array<{ _id: string, objectiveId: string, attemptedAt: number }> = []
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return { kind: 'value', value: makeCalibrationState(attempts) }
      }
      return { kind: 'value', value: null }
    }
    actionResolver = async (_name, args) => {
      attempts.push({
        _id: `att_${attempts.length + 1}`,
        objectiveId: String(args.objectiveId),
        attemptedAt: 1_800_000_000_000 + attempts.length,
      })
      pushQueryUpdate('learnV2Journey:getCalibrationState', {
        kind: 'value',
        value: makeCalibrationState(attempts),
      })
      return { attemptId: `att_${attempts.length}`, result: 'provisionally_known', replayed: false }
    }

    const wrapper = await mountCalibrationPage()

    // Must render surviving calibratable objective — NOT LearnDeepLinkRecovery
    await vi.waitFor(() => expect(wrapper.text()).toContain('Surviving algorithm analysis capability 3'))
    expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-calibration-read-error"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Withdrawn discrete math capability 1')
    expect(wrapper.text()).not.toContain('Withdrawn discrete math capability 2')

    // Attempt 1 -> obj_3
    const textarea = wrapper.get('[data-testid="learn-v2-calibration-response"]')
    await textarea.setValue('Big-O upper-bounds asymptotic growth rate.')
    await wrapper.get('[data-testid="learn-v2-calibration-submit"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.text()).toContain('Surviving recursion design capability 4')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-v2-calibration-response"]').element)

    // Attempt 2 -> obj_4
    await wrapper.get('[data-testid="learn-v2-calibration-response"]').setValue('Recursion trees sum work per level.')
    await wrapper.get('[data-testid="learn-v2-calibration-submit"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.text()).toContain('Surviving priority queue capability 5')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-v2-calibration-response"]').element)

    // Attempt 3 -> obj_5
    await wrapper.get('[data-testid="learn-v2-calibration-response"]').setValue('Binary heaps preserve parent-child order in O(log n).')
    await wrapper.get('[data-testid="learn-v2-calibration-submit"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(actionCalls.map(call => ({
      name: call.name,
      blueprintRevisionId: call.args.blueprintRevisionId,
      objectiveId: call.args.objectiveId,
      expectedBlueprintRecordRevision: call.args.expectedBlueprintRecordRevision,
      expectedVoidRevision: call.args.expectedVoidRevision,
    }))).toEqual([
      { name: 'learnV2MapCalibration:submitCalibrationAttempt', blueprintRevisionId: 'bp_cs', objectiveId: 'obj_3', expectedBlueprintRecordRevision: 4, expectedVoidRevision: 2 },
      { name: 'learnV2MapCalibration:submitCalibrationAttempt', blueprintRevisionId: 'bp_cs', objectiveId: 'obj_4', expectedBlueprintRecordRevision: 4, expectedVoidRevision: 2 },
      { name: 'learnV2MapCalibration:submitCalibrationAttempt', blueprintRevisionId: 'bp_cs', objectiveId: 'obj_5', expectedBlueprintRecordRevision: 4, expectedVoidRevision: 2 },
    ])

    // Focus moves cleanly to completion CTA after the last surviving capability
    const completeBtn = wrapper.get('[data-testid="learn-v2-calibration-complete"]')
    expect((completeBtn.element as HTMLButtonElement).disabled).toBe(false)
    expect(document.activeElement).toBe(completeBtn.element)

    mutationResolver = async (name) => {
      if (name === 'learnV2MapCalibration:completeCalibration') {
        pushQueryUpdate('learnV2Journey:getCalibrationState', {
          kind: 'value',
          value: makeCalibrationState(attempts, { status: 'plan_review', voidRevision: 3, completed: true }),
        })
        return { _id: 'void_cs', status: 'plan_review', revision: 3 }
      }
      if (name === 'learnV2Plans:createPlanPreview') {
        return { _id: 'plan_rev_1', status: 'draft', revision: 1, recordRevision: 1, feasibility: 'feasible', reasonCodes: [] }
      }
      if (name === 'learnV2Plans:acceptPlanPreview') {
        pushQueryUpdate('learnV2Journey:getCalibrationState', {
          kind: 'value',
          value: makeCalibrationState(attempts, { status: 'scheduled', voidRevision: 4, completed: true }),
        })
        return { _id: 'plan_rev_1', status: 'accepted', revision: 1, recordRevision: 2, feasibility: 'feasible', reasonCodes: [] }
      }
      return { ok: true }
    }

    await completeBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls).toHaveLength(1)
    expect(mutationCalls[0]).toMatchObject({
      name: 'learnV2MapCalibration:completeCalibration',
      args: {
        blueprintRevisionId: 'bp_cs',
        expectedBlueprintRecordRevision: 4,
        expectedVoidRevision: 2,
      },
    })
    // Must stay on safe content-redacted completion handoff rather than routing into unavailable workspace
    expect(pushedRoutes).toEqual([])
    expect(wrapper.find('[data-testid="learn-v2-calibration-completed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-calibration-submit"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-calibration-complete"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-calibration-back-link"]').attributes('href')).toBe('/app/learn')
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-editor"]').exists()).toBe(true)

    // Learner can build and accept a plan preview cleanly from the settled completion view
    await wrapper.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[1]).toMatchObject({
      name: 'learnV2Plans:createPlanPreview',
      args: {
        learningVoidId: 'void_cs',
        blueprintRevisionId: 'bp_cs',
        expectedVoidRevision: 3,
        expectedBlueprintRecordRevision: 4,
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-preview-ready"]').exists()).toBe(true)
    await wrapper.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[2]).toMatchObject({
      name: 'learnV2Plans:acceptPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_1',
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-v2-calibration-back-to-hub"]').attributes('href')).toBe('/app/learn')
    wrapper.unmount()
  })

  it('recovers treatment cohort calibration via learnV2Teaching.getCalibrationState when learnV2Teaching.getMission returns unavailable', async () => {
    treatmentContract.value = CONTRACT
    const attempts: Array<{ _id: string, objectiveId: string, attemptedAt: number }> = [
      { _id: 'att_1', objectiveId: 'obj_3', attemptedAt: 1_800_000_000_000 },
      { _id: 'att_2', objectiveId: 'obj_4', attemptedAt: 1_800_000_000_001 },
    ]
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') {
        return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return {
          kind: 'value',
          value: {
            status: 'available',
            contract: CONTRACT,
            calibrationState: makeCalibrationState(attempts, { voidRevision: 5, blueprintRecordRevision: 6 }),
          },
        }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    actionResolver = async (_name, args) => {
      attempts.push({ _id: 'att_3', objectiveId: String(args.objectiveId), attemptedAt: 1_800_000_000_002 })
      pushQueryUpdate('learnV2Teaching:getCalibrationState', {
        kind: 'value',
        value: {
          status: 'available',
          contract: CONTRACT,
          calibrationState: makeCalibrationState(attempts, { voidRevision: 5, blueprintRecordRevision: 6 }),
        },
      })
      return { status: 'ok', contract: CONTRACT, attempt: { attemptId: 'att_3', result: 'provisionally_known', replayed: false } }
    }
    mutationResolver = async (name) => {
      if (name === 'learnV2Teaching:completeCalibration') {
        pushQueryUpdate('learnV2Teaching:getCalibrationState', {
          kind: 'value',
          value: {
            status: 'available',
            contract: CONTRACT,
            calibrationState: makeCalibrationState(attempts, { status: 'plan_review', voidRevision: 6, blueprintRecordRevision: 6, completed: true }),
          },
        })
        return { status: 'ok', contract: CONTRACT, learningVoid: { _id: 'void_cs', status: 'plan_review', revision: 6 } }
      }
      if (name === 'learnV2Teaching:createPlanPreview') {
        return { status: 'ok', contract: CONTRACT, receipt: { _id: 'plan_rev_t1', status: 'draft', revision: 1, recordRevision: 1, feasibility: 'feasible', reasonCodes: [] } }
      }
      if (name === 'learnV2Teaching:acceptPlanPreview') {
        pushQueryUpdate('learnV2Teaching:getMission', {
          kind: 'value',
          value: { status: 'unavailable' },
        })
        pushQueryUpdate('learnV2Teaching:getCalibrationState', {
          kind: 'value',
          value: {
            status: 'available',
            contract: CONTRACT,
            calibrationState: makeCalibrationState(attempts, { status: 'scheduled', voidRevision: 7, blueprintRecordRevision: 6, completed: true }),
          },
        })
        return { status: 'ok', contract: CONTRACT, receipt: { _id: 'plan_rev_t1', status: 'accepted', revision: 1, recordRevision: 2 } }
      }
      return { status: 'ok', contract: CONTRACT }
    }

    const wrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapper.text()).toContain('Surviving priority queue capability 5'))
    expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)

    await wrapper.get('[data-testid="learn-v2-calibration-response"]').setValue('Heap extract-min swaps root with last leaf and sifts down.')
    await wrapper.get('[data-testid="learn-v2-calibration-submit"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(actionCalls[0]).toMatchObject({
      name: 'learnV2Teaching:submitCalibrationAttempt',
      args: {
        contract: CONTRACT,
        blueprintRevisionId: 'bp_cs',
        objectiveId: 'obj_5',
        expectedBlueprintRecordRevision: 6,
        expectedVoidRevision: 5,
      },
    })

    await wrapper.get('[data-testid="learn-v2-calibration-complete"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[0]).toMatchObject({
      name: 'learnV2Teaching:completeCalibration',
      args: {
        contract: CONTRACT,
        blueprintRevisionId: 'bp_cs',
        expectedBlueprintRecordRevision: 6,
        expectedVoidRevision: 5,
      },
    })
    expect(pushedRoutes).toEqual([])
    expect(wrapper.find('[data-testid="learn-v2-calibration-completed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-calibration-complete"]').exists()).toBe(false)
    await wrapper.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[1]).toMatchObject({
      name: 'learnV2Teaching:createPlanPreview',
      args: {
        contract: CONTRACT,
        learningVoidId: 'void_cs',
        blueprintRevisionId: 'bp_cs',
        expectedVoidRevision: 6,
        expectedBlueprintRecordRevision: 6,
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-preview-ready"]').exists()).toBe(true)
    await wrapper.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[2]).toMatchObject({
      name: 'learnV2Teaching:acceptPlanPreview',
      args: {
        contract: CONTRACT,
        studyPlanRevisionId: 'plan_rev_t1',
        expectedVoidRevision: 6,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('3 surviving cold attempts recorded.')
    wrapper.unmount()
  })

  it('still renders LearnOpenCheckNotice when paused (test_open) on getMission or on getCalibrationState', async () => {
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('test_open') }
      }
      return { kind: 'value', value: makeCalibrationState() }
    }

    const wrapperDirect = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapperDirect.find('[data-testid="learn-v2-calibration-read-paused"]').exists()).toBe(true))
    expect(subscribedNames).not.toContain('learnV2Journey:getCalibrationState')
    expect(wrapperDirect.text()).not.toContain('Surviving algorithm analysis capability 3')
    wrapperDirect.unmount()

    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return { kind: 'error', error: new TeachingReadDeniedError('test_open') }
      }
      return { kind: 'value', value: null }
    }

    const wrapperFallbackPaused = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapperFallbackPaused.find('[data-testid="learn-v2-calibration-read-paused"]').exists()).toBe(true))
    expect(subscribedNames).toContain('learnV2Journey:getCalibrationState')
    expect(wrapperFallbackPaused.text()).not.toContain('Surviving algorithm analysis capability 3')
    wrapperFallbackPaused.unmount()
  })

  it('renders LearnDeepLinkRecovery unavailable when both getMission and getCalibrationState are unavailable', async () => {
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      return { kind: 'value', value: null }
    }

    const wrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true))
    expect(wrapper.find('[data-testid="learn-v2-calibration-read-error"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Find your starting point')
    wrapper.unmount()
  })

  it('blocks calibration completion cleanly when fewer than 3 surviving objectives remain and wipes hydrated state if access is revoked', async () => {
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return {
          kind: 'value',
          value: makeCalibrationState([], {
            objectives: [
              { _id: 'obj_1', order: 0, title: 'Withdrawn 1', capability: 'Withdrawn 1', coverage: 'strong', calibratable: false },
              { _id: 'obj_2', order: 1, title: 'Surviving 1', capability: 'Surviving 1', coverage: 'strong', calibratable: true },
              { _id: 'obj_3', order: 2, title: 'Surviving 2', capability: 'Surviving 2', coverage: 'strong', calibratable: true },
            ],
          }),
        }
      }
      return { kind: 'value', value: null }
    }

    const wrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapper.text()).toContain('Add and accept supporting sources for at least three capabilities before calibration can finish.'))
    expect((wrapper.get('[data-testid="learn-v2-calibration-complete"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)

    // Pending access shows access check and never allows actions
    checkingAccess.value = true
    await nextTick()
    expect(wrapper.text()).toContain('Checking learning access')
    expect(wrapper.find('[data-testid="learn-v2-calibration-complete"]').exists()).toBe(false)

    // Access revocation wipes hydrated calibration projection immediately (`G-01`)
    checkingAccess.value = false
    allowed.value = false
    await nextTick()
    expect(wrapper.text()).toContain('This learning experience is not available for this account.')
    expect([...activeListeners].filter(listener => listener.name === 'learnV2Journey:getCalibrationState')).toHaveLength(0)
    wrapper.unmount()
  })

  it('synchronously clears populated draft and confidence when withdrawal swaps objective, access is revoked/regranted, or void route changes', async () => {
    const initialObjectives = [
      { _id: 'obj_1', order: 0, title: 'Discrete Induction', capability: 'Discrete math capability 1', coverage: 'strong', calibratable: true },
      { _id: 'obj_3', order: 2, title: 'Asymptotic Bounds', capability: 'Surviving algorithm analysis capability 3', coverage: 'strong', calibratable: true },
      { _id: 'obj_4', order: 3, title: 'Recursion Trees', capability: 'Surviving recursion design capability 4', coverage: 'strong', calibratable: true },
      { _id: 'obj_5', order: 4, title: 'Heap Operations', capability: 'Surviving priority queue capability 5', coverage: 'strong', calibratable: true },
    ]
    let currentState = makeCalibrationState([], { objectives: initialObjectives })
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return { kind: 'value', value: currentState }
      }
      return { kind: 'value', value: null }
    }

    const wrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapper.text()).toContain('Discrete math capability 1'))

    // Populate response and non-default confidence while drafting obj_1
    const textarea = wrapper.get('[data-testid="learn-v2-calibration-response"]')
    const confidenceSelect = wrapper.get('select')
    await textarea.setValue('Base case holds for n = 0; inductive step assumes P(k) -> P(k+1).')
    await confidenceSelect.setValue('5')
    expect((textarea.element as HTMLTextAreaElement).value).toContain('Base case holds')
    expect((confidenceSelect.element as HTMLSelectElement).value).toBe('5')

    // Source withdrawal removes obj_1 and swaps target to obj_3 -> draft and confidence reset synchronously
    currentState = makeCalibrationState([], {
      objectives: initialObjectives.map(item => item._id === 'obj_1' ? { ...item, calibratable: false } : item),
    })
    pushQueryUpdate('learnV2Journey:getCalibrationState', { kind: 'value', value: currentState })
    await nextTick()
    expect(wrapper.text()).toContain('Surviving algorithm analysis capability 3')
    expect((wrapper.get('[data-testid="learn-v2-calibration-response"]').element as HTMLTextAreaElement).value).toBe('')
    expect((wrapper.get('select').element as HTMLSelectElement).value).toBe('3')
    expect((wrapper.get('[data-testid="learn-v2-calibration-submit"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(actionCalls).toHaveLength(0)

    // Populate draft on obj_3, then revoke and regrant access -> draft does not survive access loss
    await wrapper.get('[data-testid="learn-v2-calibration-response"]').setValue('Draft before access loss')
    await wrapper.get('select').setValue('5')
    allowed.value = false
    await nextTick()
    expect(wrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)
    allowed.value = true
    await flushPromises()
    await nextTick()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(true))
    expect((wrapper.get('[data-testid="learn-v2-calibration-response"]').element as HTMLTextAreaElement).value).toBe('')
    expect((wrapper.get('select').element as HTMLSelectElement).value).toBe('3')

    // Populate draft, then switch route learningVoidId -> draft resets synchronously
    await wrapper.get('[data-testid="learn-v2-calibration-response"]').setValue('Draft on void_cs before switching route')
    await wrapper.get('select').setValue('4')
    currentState = makeCalibrationState([], { voidId: 'void_other', blueprintId: 'bp_other' })
    routeState.params.learningVoidId = 'void_other'
    await flushPromises()
    await nextTick()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(true))
    expect((wrapper.get('[data-testid="learn-v2-calibration-response"]').element as HTMLTextAreaElement).value).toBe('')
    expect((wrapper.get('select').element as HTMLSelectElement).value).toBe('3')
    wrapper.unmount()
  })

  it('suppresses calibration commands when reopening an already-completed void in both fallback and live-mission modes', async () => {
    const completedAttempts = [
      { _id: 'att_1', objectiveId: 'obj_3', attemptedAt: 1_800_000_000_000 },
      { _id: 'att_2', objectiveId: 'obj_4', attemptedAt: 1_800_000_000_001 },
      { _id: 'att_3', objectiveId: 'obj_5', attemptedAt: 1_800_000_000_002 },
    ]
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return { kind: 'value', value: makeCalibrationState(completedAttempts, { status: 'plan_review', voidRevision: 3, completed: true }) }
      }
      return { kind: 'value', value: null }
    }

    const fallbackWrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(fallbackWrapper.find('[data-testid="learn-v2-calibration-completed"]').exists()).toBe(true))
    expect(fallbackWrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)
    expect(fallbackWrapper.find('[data-testid="learn-v2-calibration-submit"]').exists()).toBe(false)
    expect(fallbackWrapper.find('[data-testid="learn-v2-calibration-complete"]').exists()).toBe(false)
    expect(fallbackWrapper.find('[data-testid="learn-v2-calibration-plan-editor"]').exists()).toBe(true)
    expect(fallbackWrapper.get('[data-testid="learn-v2-calibration-back-link"]').attributes('href')).toBe('/app/learn')
    fallbackWrapper.unmount()

    // Live mission reopened after completion routes cleanly to workspace plan without exposing calibration commands
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return {
          kind: 'value',
          value: {
            learningVoid: { _id: 'void_cs', status: 'plan_review', revision: 3 },
            currentBlueprint: { _id: 'bp_cs', status: 'accepted', revision: 1, recordRevision: 4 },
            map: { milestones: [], objectives: [] },
            sources: { items: [], counts: { accepted: 1 } },
            calibration: { attempts: completedAttempts, completed: true },
          },
        }
      }
      return { kind: 'value', value: null }
    }

    const liveWrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(liveWrapper.find('[data-testid="learn-v2-calibration-completed"]').exists()).toBe(true))
    expect(liveWrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)
    expect(liveWrapper.find('[data-testid="learn-v2-calibration-submit"]').exists()).toBe(false)
    expect(liveWrapper.find('[data-testid="learn-v2-calibration-complete"]').exists()).toBe(false)
    expect(liveWrapper.get('[data-testid="learn-v2-calibration-open-plan"]').attributes('href')).toBe('/app/learn/void_cs?section=plan')
    expect(liveWrapper.get('[data-testid="learn-v2-calibration-back-link"]').attributes('href')).toBe('/app/learn/void_cs')
    liveWrapper.unmount()
  })

  it('uses editPlanPreview when adjusting an infeasible fallback preview and does not mark pre-calibration statuses as completed', async () => {
    const completedAttempts = [
      { _id: 'att_1', objectiveId: 'obj_3', attemptedAt: 1_800_000_000_000 },
      { _id: 'att_2', objectiveId: 'obj_4', attemptedAt: 1_800_000_000_001 },
      { _id: 'att_3', objectiveId: 'obj_5', attemptedAt: 1_800_000_000_002 },
    ]
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return { kind: 'value', value: makeCalibrationState(completedAttempts, { status: 'plan_review', voidRevision: 3, completed: true }) }
      }
      return { kind: 'value', value: null }
    }
    mutationResolver = async (name) => {
      if (name === 'learnV2Plans:createPlanPreview') {
        return { _id: 'plan_rev_1', status: 'draft', revision: 1, recordRevision: 1, feasibility: 'infeasible', reasonCodes: ['target_date_too_soon'] }
      }
      if (name === 'learnV2Plans:editPlanPreview') {
        return { _id: 'plan_rev_2', status: 'draft', revision: 2, recordRevision: 1, feasibility: 'feasible', reasonCodes: [] }
      }
      if (name === 'learnV2Plans:acceptPlanPreview') {
        return { _id: 'plan_rev_2', status: 'accepted', revision: 2, recordRevision: 2 }
      }
      return { ok: true }
    }

    const wrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-plan-editor"]').exists()).toBe(true))
    await wrapper.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(wrapper.text()).toContain('target_date_too_soon')
    expect(wrapper.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(false)

    // Adjusting the infeasible preview must call editPlanPreview, never createPlanPreview again
    await wrapper.get('[data-testid="learn-v2-calibration-adjust-plan"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="learn-v2-create-plan-preview"]').text()).toBe('Update plan preview')
    await wrapper.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[1]).toMatchObject({
      name: 'learnV2Plans:editPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_1',
        expectedPlanRecordRevision: 1,
        expectedVoidRevision: 3,
        expectedBlueprintRecordRevision: 4,
        changeReason: 'availability_changed',
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true)
    await wrapper.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[2]).toMatchObject({
      name: 'learnV2Plans:acceptPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_2',
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(wrapper.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('3 surviving cold attempts recorded.')
    wrapper.unmount()

    // Pre-calibration status (`map_review`) must never falsely render Calibration complete or expose submit/complete
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return {
          kind: 'value',
          value: {
            learningVoid: { _id: 'void_cs', status: 'map_review', revision: 1 },
            currentBlueprint: { _id: 'bp_cs', status: 'draft', revision: 1, recordRevision: 1 },
            map: { milestones: [], objectives: [] },
            sources: { items: [], counts: { accepted: 1 } },
            calibration: { attempts: [], completed: false },
          },
        }
      }
      return { kind: 'value', value: null }
    }
    const preCalibrationWrapper = await mountCalibrationPage()
    await vi.waitFor(() => expect(preCalibrationWrapper.text()).toContain('Find your starting point'))
    expect(preCalibrationWrapper.find('[data-testid="learn-v2-calibration-completed"]').exists()).toBe(false)
    expect(preCalibrationWrapper.find('[data-testid="learn-v2-calibration-response"]').exists()).toBe(false)
    expect((preCalibrationWrapper.get('[data-testid="learn-v2-calibration-complete"]').element as HTMLButtonElement).disabled).toBe(true)
    preCalibrationWrapper.unmount()
  })

  it('hydrates an existing fallback plan preview and schedule preferences across remount (create -> remount -> edit -> accept) in both ordinary and treatment modes', async () => {
    const completedAttempts = [
      { _id: 'att_1', objectiveId: 'obj_3', attemptedAt: 1_800_000_000_000 },
      { _id: 'att_2', objectiveId: 'obj_4', attemptedAt: 1_800_000_000_001 },
      { _id: 'att_3', objectiveId: 'obj_5', attemptedAt: 1_800_000_000_002 },
    ]
    const persistedScheduleInput = {
      version: 'learn-v2.schedule-input.v1' as const,
      timezone: 'Europe/London',
      startLocalDate: '2026-12-20',
      targetLocalDate: '2027-01-15',
      sessionMinutes: 45,
      availability: [{ weekday: 2, start: '09:00', end: '11:00' }],
      blackoutDates: ['2026-12-25'],
      reviewIntervalsDays: [1, 3],
      minRestMinutes: 720,
    }
    let persistedPreview: NonNullable<Parameters<typeof makeCalibrationState>[1]>['planPreview'] = null

    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      }
      if (name === 'learnV2Journey:getCalibrationState') {
        return {
          kind: 'value',
          value: makeCalibrationState(completedAttempts, {
            status: 'plan_review',
            voidRevision: 3,
            completed: true,
            planPreview: persistedPreview,
          }),
        }
      }
      return { kind: 'value', value: null }
    }
    mutationResolver = async (name) => {
      if (name === 'learnV2Plans:createPlanPreview') {
        persistedPreview = {
          _id: 'plan_rev_persisted_1',
          status: 'draft',
          revision: 1,
          recordRevision: 1,
          feasibility: 'infeasible',
          reasonCodes: ['target_date_too_soon'],
          scheduleInput: persistedScheduleInput,
        }
        return { _id: 'plan_rev_persisted_1', status: 'draft', revision: 1, recordRevision: 1, feasibility: 'infeasible', reasonCodes: ['target_date_too_soon'] }
      }
      if (name === 'learnV2Plans:editPlanPreview') {
        persistedPreview = {
          _id: 'plan_rev_persisted_2',
          status: 'draft',
          revision: 2,
          recordRevision: 1,
          feasibility: 'feasible',
          reasonCodes: [],
          scheduleInput: persistedScheduleInput,
        }
        return { _id: 'plan_rev_persisted_2', status: 'draft', revision: 2, recordRevision: 1, feasibility: 'feasible', reasonCodes: [] }
      }
      if (name === 'learnV2Plans:acceptPlanPreview') {
        persistedPreview = null
        pushQueryUpdate('learnV2Journey:getCalibrationState', {
          kind: 'value',
          value: makeCalibrationState(completedAttempts, { status: 'scheduled', voidRevision: 4, completed: true, planPreview: null }),
        })
        return { _id: 'plan_rev_persisted_2', status: 'accepted', revision: 2, recordRevision: 2 }
      }
      return { ok: true }
    }

    // 1. Create initial preview, then unmount (simulating page reload / return from Learning Hub)
    const firstMount = await mountCalibrationPage()
    await vi.waitFor(() => expect(firstMount.find('[data-testid="learn-v2-calibration-plan-editor"]').exists()).toBe(true))
    await firstMount.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    expect(mutationCalls[0]?.name).toBe('learnV2Plans:createPlanPreview')
    firstMount.unmount()

    // 2. Remount fresh: server-hydrated planPreview restores ready state and scheduleInput; Adjust calls editPlanPreview (never duplicate createPlanPreview)
    const secondMount = await mountCalibrationPage()
    await vi.waitFor(() => expect(secondMount.find('[data-testid="learn-v2-calibration-plan-preview-ready"]').exists()).toBe(true))
    expect(secondMount.text()).toContain('target_date_too_soon')
    await secondMount.get('[data-testid="learn-v2-calibration-adjust-plan"]').trigger('click')
    await nextTick()
    expect((secondMount.get('[data-testid="learn-v2-schedule-timezone"]').element as HTMLInputElement).value).toBe('Europe/London')
    expect(secondMount.get('[data-testid="learn-v2-create-plan-preview"]').text()).toBe('Update plan preview')
    await secondMount.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[1]).toMatchObject({
      name: 'learnV2Plans:editPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_persisted_1',
        expectedPlanRecordRevision: 1,
        expectedVoidRevision: 3,
        expectedBlueprintRecordRevision: 4,
      },
    })
    await secondMount.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[2]).toMatchObject({
      name: 'learnV2Plans:acceptPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_persisted_2',
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(secondMount.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    secondMount.unmount()

    // 3. Treatment cohort remount with server-hydrated feasible preview accepts cleanly via learnV2Teaching:acceptPlanPreview
    mutationCalls.length = 0
    treatmentContract.value = CONTRACT
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return {
          kind: 'value',
          value: {
            status: 'available',
            contract: CONTRACT,
            calibrationState: makeCalibrationState(completedAttempts, {
              status: 'plan_review',
              voidRevision: 6,
              blueprintRecordRevision: 6,
              completed: true,
              planPreview: {
                _id: 'plan_rev_t_hydrated',
                status: 'draft',
                revision: 1,
                recordRevision: 1,
                feasibility: 'feasible',
                reasonCodes: [],
                scheduleInput: persistedScheduleInput,
              },
            }),
          },
        }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    mutationResolver = async () => {
      pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
      return { status: 'ok', contract: CONTRACT, receipt: { _id: 'plan_rev_t_hydrated', status: 'accepted', revision: 1, recordRevision: 2 } }
    }
    const treatmentRemount = await mountCalibrationPage()
    await vi.waitFor(() => expect(treatmentRemount.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    await treatmentRemount.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[0]).toMatchObject({
      name: 'learnV2Teaching:acceptPlanPreview',
      args: {
        contract: CONTRACT,
        studyPlanRevisionId: 'plan_rev_t_hydrated',
        expectedVoidRevision: 6,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(treatmentRemount.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(treatmentRemount.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    treatmentRemount.unmount()
  })
})
