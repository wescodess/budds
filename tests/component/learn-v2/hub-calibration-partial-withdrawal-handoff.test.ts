import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, provide, reactive, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName } from 'convex/server'
import { useRouter } from '#imports'
import { TeachingReadDeniedError } from '~/composables/useTeachingQuery'
import LearnHubPage from '~/pages/app/learn/index.vue'
import LearnWorkspacePage from '~/pages/app/learn/[learningVoidId]/index.vue'
import LearnCalibrationPage from '~/pages/app/learn/[learningVoidId]/calibration.vue'

type Listener = {
  name: string
  args: unknown
  onValue: (value: unknown) => void
  onError?: (error: Error) => void
  alive: boolean
}

type QueryResolution =
  | { kind: 'value', value: unknown }
  | { kind: 'error', error: Error }
  | { kind: 'pending' }

const CONTRACT = 'learn-v2.teaching.v1' as const

const routeState = reactive({
  path: '/app/learn',
  params: { learningVoidId: 'void_cs' } as Record<string, string>,
  query: {} as Record<string, string | undefined>,
})

const pushedRoutes: string[] = []
const allowed = ref(true)
const checkingAccess = ref(false)
const adaptiveAllowed = ref(false)
const checkingAdaptiveAccess = ref(false)
const treatmentContract = ref<'learn-v2.teaching.v1' | null>(null)
const ordinaryHubData = ref<{ items: Array<Record<string, unknown>> } | null>({ items: [] })
const activeListeners = new Set<Listener>()
const subscribedNames: string[] = []
const mutationCalls: Array<{ name: string, args: Record<string, unknown> }> = []

let queryResolver: (name: string, args: unknown) => QueryResolution = () => ({ kind: 'value', value: null })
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
        if (resolved.kind === 'pending') return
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
mockNuxtImport('useLearnAdaptiveAccess', () => () => ({
  allowed: adaptiveAllowed,
  checkingAccess: checkingAdaptiveAccess,
}))
mockNuxtImport('useConvexQuery', () => (reference: never) => {
  const name = getFunctionName(reference)
  if (name === 'learnV2Journey:listHub') {
    return { data: ordinaryHubData, pending: ref(false), error: ref(null), refresh: async () => {} }
  }
  if (name === 'users:getUser') {
    return { data: ref({ _id: 'owner_1' }), pending: ref(false), error: ref(null), refresh: async () => {} }
  }
  return { data: ref(null), pending: ref(false), error: ref(null), refresh: async () => {} }
})
mockNuxtImport('useConvex', () => () => createMockClient())
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn(async () => ({ ok: true })) }))
mockNuxtImport('useConvexMutation', () => (reference: never) => ({
  mutate: vi.fn(async (args: Record<string, unknown>) => {
    const name = getFunctionName(reference)
    mutationCalls.push({ name, args })
    return await mutationResolver(name, args)
  }),
}))

async function mountPage(PageComponent: object, route: string) {
  const client = createMockClient()
  const Host = defineComponent({
    setup() {
      provide(CONVEX_INJECTION_KEY, client as never)
      return () => h(PageComponent as never)
    },
  })
  const wrapper = await mountSuspended(Host, { route })
  await flushPromises()
  await nextTick()
  return wrapper
}

const COMPLETED_ATTEMPTS = [
  { _id: 'att_1', objectiveId: 'obj_3', attemptedAt: 1_800_000_000_000 },
  { _id: 'att_2', objectiveId: 'obj_4', attemptedAt: 1_800_000_000_001 },
  { _id: 'att_3', objectiveId: 'obj_5', attemptedAt: 1_800_000_000_002 },
]

const PERSISTED_SCHEDULE_INPUT = {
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

type PersistedPlanPreview = {
  _id: string
  status: 'draft'
  revision: number
  recordRevision: number
  feasibility?: 'pending' | 'feasible' | 'infeasible'
  reasonCodes: string[]
  scheduleInput?: typeof PERSISTED_SCHEDULE_INPUT
}

function makeCalibrationState(overrides?: {
  status?: string
  voidRevision?: number
  blueprintRecordRevision?: number
  completed?: boolean
  attempts?: Array<{ _id: string, objectiveId: string, attemptedAt: number }>
  planPreview?: PersistedPlanPreview | null
}) {
  return {
    learningVoid: {
      _id: 'void_cs',
      status: overrides?.status ?? 'calibration',
      revision: overrides?.voidRevision ?? 2,
    },
    currentBlueprint: {
      _id: 'bp_cs',
      status: 'accepted',
      revision: 1,
      recordRevision: overrides?.blueprintRecordRevision ?? 4,
    },
    objectives: [
      { _id: 'obj_1', order: 0, title: 'Discrete Induction', capability: 'Withdrawn discrete math capability 1', coverage: 'strong', calibratable: false },
      { _id: 'obj_2', order: 1, title: 'Graph Invariants', capability: 'Withdrawn discrete math capability 2', coverage: 'strong', calibratable: false },
      { _id: 'obj_3', order: 2, title: 'Asymptotic Bounds', capability: 'Surviving algorithm analysis capability 3', coverage: 'strong', calibratable: true },
      { _id: 'obj_4', order: 3, title: 'Recursion Trees', capability: 'Surviving recursion design capability 4', coverage: 'strong', calibratable: true },
      { _id: 'obj_5', order: 4, title: 'Heap Operations', capability: 'Surviving priority queue capability 5', coverage: 'strong', calibratable: true },
    ],
    calibration: {
      attempts: overrides?.attempts ?? [],
      completed: overrides?.completed ?? false,
    },
    planPreview: overrides?.planPreview ?? null,
  }
}

describe('Hub -> Workspace -> Calibration partial-withdrawal recovery handoff', () => {
  beforeEach(() => {
    routeState.path = '/app/learn'
    routeState.params = { learningVoidId: 'void_cs' }
    routeState.query = {}
    pushedRoutes.length = 0
    vi.spyOn(useRouter(), 'push').mockImplementation(async (target) => {
      pushedRoutes.push(typeof target === 'string' ? target : String(target))
      return undefined as never
    })
    allowed.value = true
    checkingAccess.value = false
    adaptiveAllowed.value = false
    checkingAdaptiveAccess.value = false
    treatmentContract.value = null
    ordinaryHubData.value = { items: [] }
    activeListeners.clear()
    subscribedNames.length = 0
    mutationCalls.length = 0
    queryResolver = () => ({ kind: 'value', value: null })
    mutationResolver = async () => ({ ok: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['ordinary', 'treatment'] as const)('routes Hub "Calibrate your starting point" directly to /app/learn/:id/calibration in %s cohort', async (cohort) => {
    const hubItems = [
      { _id: 'void_cs', title: 'CS Foundations', status: 'calibration', revision: 2, folderId: 'folder_cs', blueprintRevisionId: 'bp_cs', nextAction: 'calibration', nextScheduledAt: null },
      { _id: 'void_map', title: 'Systems Map', status: 'map_review', revision: 1, folderId: 'folder_sys', blueprintRevisionId: 'bp_sys', nextAction: 'map_review', nextScheduledAt: null },
    ]
    if (cohort === 'treatment') {
      treatmentContract.value = CONTRACT
      queryResolver = (name) => {
        if (name === 'learnV2Teaching:listHub') {
          return { kind: 'value', value: { status: 'available', contract: CONTRACT, hub: { items: hubItems } } }
        }
        return { kind: 'value', value: { status: 'unavailable' } }
      }
    }
    else {
      ordinaryHubData.value = { items: hubItems }
    }

    const wrapper = await mountPage(LearnHubPage, '/app/learn')
    await vi.waitFor(() => expect(wrapper.get('[data-testid="learn-v2-hub-next-action"]').text()).toContain('Calibrate your starting point'))

    await wrapper.get('[data-testid="learn-v2-hub-next-action"]').trigger('click')
    expect(pushedRoutes).toEqual(['/app/learn/void_cs/calibration'])

    // Open workspace and mission card clicks still navigate to /app/learn/:id
    const openWorkspaceButton = wrapper.findAll('button').find(btn => btn.text().trim() === 'Open workspace')
    expect(openWorkspaceButton).toBeDefined()
    await openWorkspaceButton!.trigger('click')
    expect(pushedRoutes.at(-1)).toBe('/app/learn/void_cs')

    const mapCard = wrapper.findAll('button').find(btn => btn.text().includes('Systems Map'))
    expect(mapCard).toBeDefined()
    await mapCard!.trigger('click')
    expect(pushedRoutes.at(-1)).toBe('/app/learn/void_map')
    wrapper.unmount()
  })

  it.each(['ordinary', 'treatment'] as const)('keeps loading without flashing unavailable, then renders authorized calibration and plan-review recovery cards on /app/learn/:id (%s)', async (cohort) => {
    if (cohort === 'treatment') treatmentContract.value = CONTRACT

    // 1. Calibration status — hold getCalibrationState pending first to prove zero unavailable flash
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Journey:getCalibrationState' || name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'pending' }
      }
      return { kind: 'value', value: null }
    }

    const calibrationWorkspace = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await flushPromises()
    await nextTick()
    expect(calibrationWorkspace.text()).toContain('Loading learning workspace')
    expect(calibrationWorkspace.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(false)
    expect(calibrationWorkspace.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)

    // Settle getCalibrationState in calibration status
    const calibrationPayload = makeCalibrationState({ status: 'calibration', voidRevision: 2 })
    pushQueryUpdate(
      cohort === 'treatment' ? 'learnV2Teaching:getCalibrationState' : 'learnV2Journey:getCalibrationState',
      {
        kind: 'value',
        value: cohort === 'treatment'
          ? { status: 'available', contract: CONTRACT, calibrationState: calibrationPayload }
          : calibrationPayload,
      },
    )
    await flushPromises()
    await nextTick()

    const calibrationCard = calibrationWorkspace.get('[data-testid="learn-v2-workspace-calibration-recovery"]')
    expect(calibrationCard.text()).toContain('Full source workspace views are unavailable while a linked source is unavailable.')
    expect(calibrationCard.text()).not.toContain('Discrete Induction')
    expect(calibrationCard.text()).not.toContain('Withdrawn discrete math')
    const calibrationCta = calibrationWorkspace.get('[data-testid="learn-v2-workspace-open-calibration-recovery"]')
    expect(calibrationCta.text()).toBe('Continue calibration')
    expect(calibrationCta.attributes('href')).toBe('/app/learn/void_cs/calibration')
    const calibrationBack = calibrationWorkspace.get('[data-testid="learn-v2-workspace-back-to-hub"]')
    expect(calibrationBack.text()).toBe('Back to Learning Hub')
    expect(calibrationBack.attributes('href')).toBe('/app/learn')
    expect(calibrationWorkspace.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(false)
    calibrationWorkspace.unmount()

    // 2. Plan review status (calibration completed) -> authorized plan-preview recovery card
    const planReviewPayload = makeCalibrationState({
      status: 'plan_review',
      voidRevision: 3,
      completed: true,
      attempts: COMPLETED_ATTEMPTS,
    })
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Journey:getCalibrationState') return { kind: 'value', value: planReviewPayload }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: planReviewPayload } }
      }
      return { kind: 'value', value: null }
    }

    const planReviewWorkspace = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(planReviewWorkspace.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(true))
    const planCta = planReviewWorkspace.get('[data-testid="learn-v2-workspace-open-calibration-recovery"]')
    expect(planCta.text()).toBe('Continue to study plan preview')
    expect(planCta.attributes('href')).toBe('/app/learn/void_cs/calibration')
    expect(planReviewWorkspace.get('[data-testid="learn-v2-workspace-back-to-hub"]').attributes('href')).toBe('/app/learn')
    expect(planReviewWorkspace.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(false)
    planReviewWorkspace.unmount()
  })

  it.each(['ordinary', 'treatment'] as const)('completes Hub ("Build plan preview" / "Review plan" / "Open workspace") -> Workspace recovery -> Calibration createPlanPreview -> remount -> editPlanPreview -> acceptPlanPreview while getMission stays fail-closed unavailable (%s)', async (cohort) => {
    const isTreatment = cohort === 'treatment'
    if (isTreatment) treatmentContract.value = CONTRACT

    let persistedPreview: PersistedPlanPreview | null = null
    let voidStatus = 'plan_review'
    let voidRevision = 3
    let hubNextAction: 'plan_preview' | 'plan_acceptance' = 'plan_preview'

    const hubResponse = () => ({
      items: [{
        _id: 'void_cs',
        title: 'CS Foundations',
        status: voidStatus,
        revision: voidRevision,
        folderId: 'folder_cs',
        blueprintRevisionId: 'bp_cs',
        nextAction: hubNextAction,
        nextScheduledAt: null,
      }],
    })

    const calibrationResponse = () => makeCalibrationState({
      status: voidStatus,
      voidRevision,
      blueprintRecordRevision: 4,
      completed: true,
      attempts: COMPLETED_ATTEMPTS,
      planPreview: persistedPreview,
    })

    if (!isTreatment) ordinaryHubData.value = hubResponse()
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:listHub') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, hub: hubResponse() } }
      }
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      if (name === 'learnV2Teaching:getMission') {
        return {
          kind: 'value',
          value: voidStatus === 'scheduled'
            ? { status: 'unavailable' }
            : { status: 'unavailable', recovery: 'calibration_state' },
        }
      }
      if (name === 'learnV2Journey:getCalibrationState') return { kind: 'value', value: calibrationResponse() }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: calibrationResponse() } }
      }
      return { kind: 'value', value: null }
    }
    mutationResolver = async (name) => {
      if (name === 'learnV2Plans:createPlanPreview' || name === 'learnV2Teaching:createPlanPreview') {
        persistedPreview = {
          _id: 'plan_rev_1',
          status: 'draft',
          revision: 1,
          recordRevision: 1,
          feasibility: 'infeasible',
          reasonCodes: ['target_date_too_soon'],
          scheduleInput: PERSISTED_SCHEDULE_INPUT,
        }
        hubNextAction = 'plan_acceptance'
        const receipt = { _id: 'plan_rev_1', status: 'draft', revision: 1, recordRevision: 1, feasibility: 'infeasible', reasonCodes: ['target_date_too_soon'] }
        return isTreatment ? { status: 'ok', contract: CONTRACT, receipt } : receipt
      }
      if (name === 'learnV2Plans:editPlanPreview' || name === 'learnV2Teaching:editPlanPreview') {
        persistedPreview = {
          _id: 'plan_rev_2',
          status: 'draft',
          revision: 2,
          recordRevision: 1,
          feasibility: 'feasible',
          reasonCodes: [],
          scheduleInput: PERSISTED_SCHEDULE_INPUT,
        }
        const receipt = { _id: 'plan_rev_2', status: 'draft', revision: 2, recordRevision: 1, feasibility: 'feasible', reasonCodes: [] }
        return isTreatment ? { status: 'ok', contract: CONTRACT, receipt } : receipt
      }
      if (name === 'learnV2Plans:acceptPlanPreview' || name === 'learnV2Teaching:acceptPlanPreview') {
        persistedPreview = null
        voidStatus = 'scheduled'
        voidRevision = 4
        const payload = calibrationResponse()
        if (isTreatment) {
          pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
        }
        pushQueryUpdate(
          isTreatment ? 'learnV2Teaching:getCalibrationState' : 'learnV2Journey:getCalibrationState',
          { kind: 'value', value: isTreatment ? { status: 'available', contract: CONTRACT, calibrationState: payload } : payload },
        )
        const receipt = { _id: 'plan_rev_2', status: 'accepted', revision: 2, recordRevision: 2 }
        return isTreatment ? { status: 'ok', contract: CONTRACT, receipt } : receipt
      }
      return isTreatment ? { status: 'ok', contract: CONTRACT } : { ok: true }
    }

    // Step 1: Hub "Build plan preview" -> /app/learn/void_cs
    const hub1 = await mountPage(LearnHubPage, '/app/learn')
    await vi.waitFor(() => expect(hub1.get('[data-testid="learn-v2-hub-next-action"]').text()).toContain('Build plan preview'))
    await hub1.get('[data-testid="learn-v2-hub-next-action"]').trigger('click')
    expect(pushedRoutes.at(-1)).toBe('/app/learn/void_cs')
    hub1.unmount()

    // Step 2: Workspace /app/learn/void_cs renders authorized handoff to /app/learn/void_cs/calibration
    const workspace1 = await mountPage(LearnWorkspacePage, pushedRoutes.at(-1)!)
    await vi.waitFor(() => expect(workspace1.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(true))
    const recoveryHref = workspace1.get('[data-testid="learn-v2-workspace-open-calibration-recovery"]').attributes('href')
    expect(recoveryHref).toBe('/app/learn/void_cs/calibration')
    workspace1.unmount()

    // Step 3: Calibration creates initial infeasible plan preview
    const cal1 = await mountPage(LearnCalibrationPage, recoveryHref!)
    await vi.waitFor(() => expect(cal1.find('[data-testid="learn-v2-calibration-plan-editor"]').exists()).toBe(true))
    await cal1.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[0]?.name).toBe(isTreatment ? 'learnV2Teaching:createPlanPreview' : 'learnV2Plans:createPlanPreview')
    cal1.unmount()

    // Step 4: Return to Hub ("Review plan" now active) -> /app/learn/void_cs -> Workspace recovery -> remount Calibration
    if (!isTreatment) ordinaryHubData.value = hubResponse()
    const hub2 = await mountPage(LearnHubPage, '/app/learn')
    await vi.waitFor(() => expect(hub2.get('[data-testid="learn-v2-hub-next-action"]').text()).toContain('Review plan'))
    await hub2.get('[data-testid="learn-v2-hub-next-action"]').trigger('click')
    expect(pushedRoutes.at(-1)).toBe('/app/learn/void_cs')
    hub2.unmount()

    const workspace2 = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(workspace2.find('[data-testid="learn-v2-workspace-open-calibration-recovery"]').exists()).toBe(true))
    const remountHref = workspace2.get('[data-testid="learn-v2-workspace-open-calibration-recovery"]').attributes('href')
    expect(remountHref).toBe('/app/learn/void_cs/calibration')
    workspace2.unmount()

    // Step 5: Remounted Calibration hydrates persisted preview, edits via editPlanPreview, and accepts via acceptPlanPreview
    const cal2 = await mountPage(LearnCalibrationPage, remountHref!)
    await vi.waitFor(() => expect(cal2.find('[data-testid="learn-v2-calibration-plan-preview-ready"]').exists()).toBe(true))
    expect(cal2.text()).toContain('target_date_too_soon')
    await cal2.get('[data-testid="learn-v2-calibration-adjust-plan"]').trigger('click')
    await nextTick()
    expect((cal2.get('[data-testid="learn-v2-schedule-timezone"]').element as HTMLInputElement).value).toBe('Europe/London')
    await cal2.get('[data-testid="learn-v2-schedule-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[1]).toMatchObject({
      name: isTreatment ? 'learnV2Teaching:editPlanPreview' : 'learnV2Plans:editPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_1',
        expectedPlanRecordRevision: 1,
        expectedVoidRevision: 3,
        expectedBlueprintRecordRevision: 4,
      },
    })
    await cal2.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(mutationCalls[2]).toMatchObject({
      name: isTreatment ? 'learnV2Teaching:acceptPlanPreview' : 'learnV2Plans:acceptPlanPreview',
      args: {
        studyPlanRevisionId: 'plan_rev_2',
        expectedVoidRevision: 3,
        expectedPlanRecordRevision: 1,
      },
    })
    expect(cal2.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(cal2.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(cal2.text()).toContain('3 surviving cold attempts recorded.')
    expect(cal2.get('[data-testid="learn-v2-calibration-back-to-hub"]').attributes('href')).toBe('/app/learn')
    cal2.unmount()
  })

  it('preserves treatment plan-accepted confirmation when getMission drops recovery before or after acceptPlanPreview resolves, and wipes immediately on paused (test_open), access loss, checkingAccess, or void route switch', async () => {
    treatmentContract.value = CONTRACT
    const makeFeasibleState = (voidId = 'void_cs', blueprintId = 'bp_cs') => ({
      ...makeCalibrationState({
        status: 'plan_review',
        voidRevision: 3,
        blueprintRecordRevision: 4,
        completed: true,
        attempts: COMPLETED_ATTEMPTS,
        planPreview: {
          _id: 'plan_rev_t',
          status: 'draft',
          revision: 1,
          recordRevision: 1,
          feasibility: 'feasible',
          reasonCodes: [],
          scheduleInput: PERSISTED_SCHEDULE_INPUT,
        },
      }),
      learningVoid: { _id: voidId, status: 'plan_review', revision: 3 },
      currentBlueprint: { _id: blueprintId, status: 'accepted', revision: 1, recordRevision: 4 },
    })

    // Case 1: Order A — mutation resolves first, THEN getMission emits plain `{ status: 'unavailable' }`
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: makeFeasibleState() } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    mutationResolver = async () => ({
      status: 'ok',
      contract: CONTRACT,
      receipt: { _id: 'plan_rev_t', status: 'accepted', revision: 1, recordRevision: 2 },
    })

    const calOrderA = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
    await vi.waitFor(() => expect(calOrderA.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    await calOrderA.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    // Now Convex reactively updates getMission to plain `{ status: 'unavailable' }` (unsubscribing getCalibrationState)
    pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
    await flushPromises()
    await nextTick()
    expect(calOrderA.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(calOrderA.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(calOrderA.text()).toContain('3 surviving cold attempts recorded.')
    expect([...activeListeners].filter(listener => listener.name === 'learnV2Teaching:getCalibrationState')).toHaveLength(0)

    // test_open (`paused`) immediately wipes accepted confirmation and renders LearnOpenCheckNotice
    pushQueryUpdate('learnV2Teaching:getMission', {
      kind: 'value',
      value: { status: 'paused', reason: 'test_open', checkDestination: { href: '/app/learn/void_cs/today', topicLabel: 'Core check' } },
    })
    await flushPromises()
    await nextTick()
    expect(calOrderA.find('[data-testid="learn-v2-calibration-read-paused"]').exists()).toBe(true)
    expect(calOrderA.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    calOrderA.unmount()

    // Case 1b: checkingAccess false -> true -> false synchronously wipes confirmation and does NOT resurrect it
    const calCheckingWipe = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
    await vi.waitFor(() => expect(calCheckingWipe.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    await calCheckingWipe.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
    await flushPromises()
    await nextTick()
    expect(calCheckingWipe.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    checkingAccess.value = true
    await nextTick()
    expect(calCheckingWipe.text()).toContain('Checking learning access')
    expect(calCheckingWipe.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    queryResolver = () => ({ kind: 'value', value: { status: 'unavailable' } })
    checkingAccess.value = false
    await flushPromises()
    await nextTick()
    expect(calCheckingWipe.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    expect(calCheckingWipe.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true)
    calCheckingWipe.unmount()

    // Restore Order B query resolver
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: makeFeasibleState() } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }

    // Case 1c: checkingAccess flipping true while acceptPlanPreview is in flight discards post-await confirmation write
    let resolveInFlightCheck!: (value: unknown) => void
    mutationResolver = () => new Promise((resolve) => {
      resolveInFlightCheck = resolve
    })
    const calInFlightCheck = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
    await vi.waitFor(() => expect(calInFlightCheck.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    const inFlightClick = calInFlightCheck.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await nextTick()
    checkingAccess.value = true
    await nextTick()
    pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
    resolveInFlightCheck({
      status: 'ok',
      contract: CONTRACT,
      receipt: { _id: 'plan_rev_t', status: 'accepted', revision: 1, recordRevision: 2 },
    })
    await inFlightClick
    await flushPromises()
    checkingAccess.value = false
    await flushPromises()
    await nextTick()
    expect(calInFlightCheck.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    expect(calInFlightCheck.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true)
    calInFlightCheck.unmount()

    // Restore Order B query resolver
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: makeFeasibleState() } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }

    // Case 2: Order B — getMission emits plain `{ status: 'unavailable' }` BEFORE acceptPlanPreview promise resolves
    let resolveAccept!: (value: unknown) => void
    mutationResolver = () => new Promise((resolve) => {
      resolveAccept = resolve
    })
    const calOrderB = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
    await vi.waitFor(() => expect(calOrderB.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    const acceptClick = calOrderB.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await nextTick()
    // Reactive push arrives before mutation promise settles
    pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
    await flushPromises()
    await nextTick()
    resolveAccept({
      status: 'ok',
      contract: CONTRACT,
      receipt: { _id: 'plan_rev_t', status: 'accepted', revision: 1, recordRevision: 2 },
    })
    await acceptClick
    await flushPromises()
    await nextTick()
    expect(calOrderB.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)
    expect(calOrderB.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
    expect(calOrderB.text()).toContain('3 surviving cold attempts recorded.')

    // Access revocation wipes confirmation synchronously and regranting access does NOT resurrect it
    allowed.value = false
    await nextTick()
    expect(calOrderB.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    expect(calOrderB.text()).toContain('This learning experience is not available for this account.')
    queryResolver = () => ({ kind: 'value', value: { status: 'unavailable' } })
    allowed.value = true
    await flushPromises()
    await nextTick()
    expect(calOrderB.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    expect(calOrderB.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true)
    calOrderB.unmount()

    // Case 3: Switching route learningVoidId immediately wipes accepted confirmation (no cross-void bleed)
    queryResolver = (name) => {
      if (routeState.params.learningVoidId === 'void_other') {
        return { kind: 'value', value: { status: 'unavailable' } }
      }
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'available', contract: CONTRACT, calibrationState: makeFeasibleState() } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    mutationResolver = async () => {
      pushQueryUpdate('learnV2Teaching:getMission', { kind: 'value', value: { status: 'unavailable' } })
      return { status: 'ok', contract: CONTRACT, receipt: { _id: 'plan_rev_t', status: 'accepted', revision: 1, recordRevision: 2 } }
    }
    const calRouteSwitch = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
    await vi.waitFor(() => expect(calRouteSwitch.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
    await calRouteSwitch.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(calRouteSwitch.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(true)

    routeState.params.learningVoidId = 'void_other'
    await flushPromises()
    await nextTick()
    expect(calRouteSwitch.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists()).toBe(false)
    expect(calRouteSwitch.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true)
    calRouteSwitch.unmount()
  })

  it('preserves paused (test_open), transient retryable error, access revocation, pending access, and non-recoverable unavailable states without extra reads on healthy or missing voids', async () => {
    // 1. Direct test_open on getMission -> paused notice, zero getCalibrationState subscriptions
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('test_open') }
      return { kind: 'value', value: makeCalibrationState() }
    }
    const pausedDirect = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(pausedDirect.find('[data-testid="learn-v2-workspace-read-paused"]').exists()).toBe(true))
    expect(pausedDirect.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).not.toContain('learnV2Journey:getCalibrationState')
    pausedDirect.unmount()

    // 2. test_open on getCalibrationState (after getMission unavailable) -> paused notice
    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      if (name === 'learnV2Journey:getCalibrationState') return { kind: 'error', error: new TeachingReadDeniedError('test_open') }
      return { kind: 'value', value: null }
    }
    const pausedFallback = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(pausedFallback.find('[data-testid="learn-v2-workspace-read-paused"]').exists()).toBe(true))
    expect(pausedFallback.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).toContain('learnV2Journey:getCalibrationState')
    pausedFallback.unmount()

    // 3. Transient retryable error on getCalibrationState -> retryable error notice, then recovers on retry
    let failCalibrationOnce = true
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
      if (name === 'learnV2Journey:getCalibrationState') {
        if (failCalibrationOnce) {
          failCalibrationOnce = false
          return { kind: 'error', error: new Error('Temporary network error') }
        }
        return { kind: 'value', value: makeCalibrationState({ status: 'calibration' }) }
      }
      return { kind: 'value', value: null }
    }
    const retryableFallback = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(retryableFallback.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(true))
    await retryableFallback.get('[data-testid="learn-v2-workspace-read-retry"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(retryableFallback.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(true))

    // 4. Pending access (checkingAccess = true) and access revocation (allowed = false) immediately hide recovery card and unsubscribe
    checkingAccess.value = true
    await nextTick()
    expect(retryableFallback.text()).toContain('Checking learning access')
    expect(retryableFallback.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)

    checkingAccess.value = false
    allowed.value = false
    await nextTick()
    expect(retryableFallback.text()).toContain('This learning experience is not available for this account.')
    expect(retryableFallback.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect([...activeListeners].filter(listener => listener.name === 'learnV2Journey:getCalibrationState')).toHaveLength(0)
    retryableFallback.unmount()

    // 5. Non-recoverable states render learn-v2-workspace-unavailable cleanly
    allowed.value = true
    for (const nonRecoverable of [
      null,
      makeCalibrationState({ status: 'plan_review', completed: false, attempts: [] }),
      makeCalibrationState({ status: 'scheduled', completed: true, attempts: COMPLETED_ATTEMPTS }),
      makeCalibrationState({ status: 'map_review', completed: false, attempts: [] }),
    ]) {
      queryResolver = (name) => {
        if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
        if (name === 'learnV2Journey:getCalibrationState') return { kind: 'value', value: nonRecoverable }
        return { kind: 'value', value: null }
      }
      const unrecoverable = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
      await vi.waitFor(() => expect(unrecoverable.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
      expect(unrecoverable.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
      expect(unrecoverable.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(false)
      unrecoverable.unmount()
    }

    // 6. Missing/foreign void (getMission returns null) and healthy void (getMission returns mission) NEVER subscribe to getCalibrationState
    subscribedNames.length = 0
    queryResolver = () => ({ kind: 'value', value: null })
    const missingVoid = await mountPage(LearnWorkspacePage, '/app/learn/void_missing')
    await vi.waitFor(() => expect(missingVoid.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
    expect(subscribedNames).not.toContain('learnV2Journey:getCalibrationState')
    missingVoid.unmount()

    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Journey:getMission') {
        return {
          kind: 'value',
          value: {
            folder: { _id: 'folder_cs', name: 'CS' },
            learningVoid: { _id: 'void_cs', title: 'Healthy CS Foundations', status: 'calibration', revision: 2 },
            currentBlueprint: { _id: 'bp_cs', status: 'accepted', revision: 1, recordRevision: 4 },
            nextAction: 'calibration',
            sources: { items: [], counts: { accepted: 1 } },
            map: { milestones: [], objectives: [] },
            calibration: { attempts: [], completed: false },
            mastery: [],
          },
        }
      }
      return { kind: 'value', value: null }
    }
    const healthyVoid = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(healthyVoid.text()).toContain('Healthy CS Foundations'))
    expect(healthyVoid.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).not.toContain('learnV2Journey:getCalibrationState')
    healthyVoid.unmount()
  })

  it('preserves treatment cohort paused (test_open / disclosure_unknown) and plain unavailable states without extra getCalibrationState subscriptions', async () => {
    treatmentContract.value = CONTRACT

    // 1. Treatment missing/foreign/invalid void returns plain `{ status: 'unavailable' }` (no recovery discriminator) -> zero getCalibrationState subscriptions
    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable' } }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    const treatmentMissing = await mountPage(LearnWorkspacePage, '/app/learn/void_missing')
    await vi.waitFor(() => expect(treatmentMissing.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
    expect(treatmentMissing.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).not.toContain('learnV2Teaching:getCalibrationState')
    treatmentMissing.unmount()

    // 2. Treatment direct test_open on getMission -> paused notice with check destination, zero getCalibrationState subscriptions
    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') {
        return { kind: 'value', value: { status: 'paused', reason: 'test_open', checkDestination: { href: '/app/learn/void_cs/today', topicLabel: 'Core check' } } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    const treatmentPausedDirect = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(treatmentPausedDirect.find('[data-testid="learn-v2-workspace-read-paused"]').exists()).toBe(true))
    expect(treatmentPausedDirect.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).not.toContain('learnV2Teaching:getCalibrationState')
    treatmentPausedDirect.unmount()

    // 3. Treatment disclosure_unknown on getMission -> paused notice, zero getCalibrationState subscriptions
    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') {
        return { kind: 'value', value: { status: 'paused', reason: 'disclosure_unknown' } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    const treatmentDisclosureUnknown = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(treatmentDisclosureUnknown.find('[data-testid="learn-v2-workspace-read-paused"]').exists()).toBe(true))
    expect(treatmentDisclosureUnknown.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).not.toContain('learnV2Teaching:getCalibrationState')
    treatmentDisclosureUnknown.unmount()

    // 4. Treatment test_open on getCalibrationState (after getMission recovery discriminator) -> paused notice, recovery card hidden
    subscribedNames.length = 0
    queryResolver = (name) => {
      if (name === 'learnV2Teaching:getMission') return { kind: 'value', value: { status: 'unavailable', recovery: 'calibration_state' } }
      if (name === 'learnV2Teaching:getCalibrationState') {
        return { kind: 'value', value: { status: 'paused', reason: 'test_open', checkDestination: { href: '/app/learn/void_cs/today' } } }
      }
      return { kind: 'value', value: { status: 'unavailable' } }
    }
    const treatmentPausedFallback = await mountPage(LearnWorkspacePage, '/app/learn/void_cs')
    await vi.waitFor(() => expect(treatmentPausedFallback.find('[data-testid="learn-v2-workspace-read-paused"]').exists()).toBe(true))
    expect(treatmentPausedFallback.find('[data-testid="learn-v2-workspace-calibration-recovery"]').exists()).toBe(false)
    expect(subscribedNames).toContain('learnV2Teaching:getCalibrationState')
    treatmentPausedFallback.unmount()
  })

  it('rejects unconfirmed ordinary acceptPlanPreview resolutions (undefined, wrong _id, or non-accepted status) with an actionable error and never shows Study plan scheduled after query removal', async () => {
    const feasiblePreview = {
      _id: 'plan_rev_expired',
      status: 'draft',
      revision: 1,
      recordRevision: 1,
      feasibility: 'feasible',
      reasonCodes: [],
      scheduleInput: PERSISTED_SCHEDULE_INPUT,
    }
    const makeOrdinaryFeasible = () => makeCalibrationState({
      status: 'plan_review',
      voidRevision: 3,
      blueprintRecordRevision: 4,
      completed: true,
      attempts: COMPLETED_ATTEMPTS,
      planPreview: feasiblePreview,
    })

    for (const [label, returnedReceipt] of [
      ['undefined (@convex-vue/core caught rejection)', undefined],
      ['mismatched preview _id', { _id: 'plan_rev_other', status: 'accepted', revision: 1, recordRevision: 2 }],
      ['non-accepted status', { _id: 'plan_rev_expired', status: 'draft', revision: 1, recordRevision: 1 }],
    ] as const) {
      queryResolver = (name) => {
        if (name === 'learnV2Journey:getMission') return { kind: 'error', error: new TeachingReadDeniedError('unavailable') }
        if (name === 'learnV2Journey:getCalibrationState') return { kind: 'value', value: makeOrdinaryFeasible() }
        return { kind: 'value', value: null }
      }
      mutationResolver = async () => returnedReceipt

      const wrapper = await mountPage(LearnCalibrationPage, '/app/learn/void_cs/calibration')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-accept-plan"]').exists()).toBe(true))
      await wrapper.get('[data-testid="learn-v2-calibration-accept-plan"]').trigger('click')
      await flushPromises()
      await nextTick()

      // Must keep preview intact, never display "Study plan scheduled", and surface an actionable alert
      expect(wrapper.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists(), `${label}: no accepted confirmation`).toBe(false)
      expect(wrapper.text(), `${label}: no scheduled heading`).not.toContain('Study plan scheduled')
      expect(wrapper.find('[data-testid="learn-v2-calibration-plan-preview-ready"]').exists(), `${label}: preview remains visible`).toBe(true)
      expect(wrapper.get('[role="alert"]').text(), `${label}: actionable error`).toContain('Could not accept this study plan preview')

      // Subsequent loss of the calibration record must render unavailable, NEVER false acceptance confirmation
      pushQueryUpdate('learnV2Journey:getCalibrationState', { kind: 'value', value: null })
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="learn-v2-calibration-plan-accepted"]').exists(), `${label}: no false confirmation after query removal`).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists(), `${label}: renders unavailable after query removal`).toBe(true)
      wrapper.unmount()
    }
  })
})
