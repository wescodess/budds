import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { createDefaultConvexFlowCommands, type LearnSessionFlowCommands } from '~/components/learn-v2/session-flow-seams'
import { learnResponseIdempotencyKeySchema } from '#shared/learn-v2-responses'
import { buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'
import {
  adaptTreatmentSessionContent,
  adaptTreatmentToday,
  LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE,
  LearnTeachingRouteUnavailableError,
  unwrapTeachingResult,
} from '~/utils/learn-v2-teaching-router'

const CONTRACT = 'learn-v2.teaching.v1' as const

const state = vi.hoisted(() => ({
  contract: null as unknown as Ref<'learn-v2.teaching.v1' | null>,
  checkingAccess: null as unknown as Ref<boolean>,
  adaptiveAllowed: null as unknown as Ref<boolean>,
  calls: [] as Array<{ name: string, args: Record<string, unknown> }>,
  responses: new Map<string, (args: Record<string, unknown>) => unknown>(),
  queries: [] as Array<{ name: string, args: unknown, options: { enabled?: { value: boolean } } | undefined }>,
  data: new Map<string, { value: unknown }>(),
  onUpdateImpl: null as ((reference: never, args: unknown, onResult: (value: unknown) => void, onError?: (error: Error) => void) => () => void) | null,
  pushedRoutes: [] as unknown[],
}))
state.contract = ref(null)
state.checkingAccess = ref(false)
state.adaptiveAllowed = ref(true)

function record(name: string) {
  return vi.fn(async (args: Record<string, unknown>) => {
    state.calls.push({ name, args })
    return state.responses.get(name)?.(args) ?? null
  })
}
function queryResult(name: string, args: unknown, options: { enabled?: { value: boolean } } | undefined) {
  state.queries.push({ name, args, options })
  if (!state.data.has(name)) state.data.set(name, ref(null))
  return { data: state.data.get(name)!, pending: ref(false), error: ref(null), status: ref('success'), failure: computed(() => null), refresh: async () => {} }
}

mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: state.checkingAccess, treatmentContract: state.contract }))
mockNuxtImport('useLearnAdaptiveAccess', () => () => ({ allowed: state.adaptiveAllowed, checkingAccess: state.checkingAccess, fallbackRoute: ref(null), treatmentContract: state.contract }))
mockNuxtImport('useUserSession', () => () => ({ loggedIn: ref(true), ready: ref(true) }))
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline: ref(true) }))
mockNuxtImport('useConvexMutation', () => (reference: never) => ({ mutate: record(getFunctionName(reference)) }))
mockNuxtImport('useConvexAction', () => (reference: never) => ({ mutate: record(getFunctionName(reference)) }))
mockNuxtImport('useConvexQuery', () => (reference: never, args: unknown, options: never) => queryResult(getFunctionName(reference), args, options))
mockNuxtImport('useConvex', () => () => ({
  ...(state.onUpdateImpl ? { onUpdate: state.onUpdateImpl } : {}),
  query: async (reference: never, args: Record<string, unknown>) => {
    const name = getFunctionName(reference)
    state.calls.push({ name, args })
    return state.responses.get(name)?.(args) ?? null
  },
}))
vi.mock('~/composables/useTeachingQuery', () => ({
  useTeachingQuery: (reference: never, args: unknown, options: never) => queryResult(getFunctionName(reference), args, options),
}))
vi.mock('~/composables/useLearnDeepLinkQuery', () => ({
  useLearnDeepLinkQuery: (reference: never, args: unknown, options: never) => queryResult(getFunctionName(reference), args, options),
}))

const enabledFor = (name: string) => state.queries.filter(query => query.name === name).at(-1)?.options?.enabled?.value
const names = () => state.calls.map(call => call.name)
const draft = { outcome: 'Explain momentum', mode: 'understand', depth: 'working', sourcePolicy: 'web_only', targetDate: '', sessionMinutes: 25 } as never

function useMissionResponses(treatment: boolean) {
  const wrap = (key: string, payload: unknown) => treatment ? { status: 'ok', contract: CONTRACT, [key]: payload } : payload
  const prefix = (module: string, fn: string) => treatment ? `learnV2Teaching:${fn}` : `${module}:${fn}`
  state.responses.set(prefix('learnV2Lifecycle', 'createLearningVoid'), () => wrap('learningVoid', { _id: 'void_1', status: 'draft', revision: 1, activeBlueprintRevisionId: null }))
  state.responses.set(prefix('learnV2Lifecycle', 'createBlueprintDraft'), () => wrap('blueprintRevision', { _id: 'bp_1', status: 'draft', revision: 1, recordRevision: 1 }))
  state.responses.set(prefix('learnV2Blueprints', 'configureBlueprintIntent'), args => wrap('outcome', { blueprintRevisionId: 'bp_1', recordRevision: Number(args.expectedBlueprintRecordRevision) + 1, replayed: false }))
  state.responses.set(prefix('learnV2Lifecycle', 'transitionLearningVoid'), args => wrap('learningVoid', { _id: 'void_1', status: args.status, revision: Number(args.expectedRevision) + 1, activeBlueprintRevisionId: null }))
  state.responses.set(prefix('learnV2Lifecycle', 'transitionBlueprintRevision'), args => wrap('blueprintRevision', { _id: 'bp_1', status: args.status, revision: 1, recordRevision: Number(args.expectedRecordRevision) + 1 }))
  state.responses.set('learnV2FolderManifests:freezeManifest', () => ({ manifestId: 'manifest_1' }))
}

async function mountJourney() {
  let journey!: ReturnType<typeof useLearnV2Journey>
  await mountSuspended(defineComponent({ setup() { journey = useLearnV2Journey(); return () => h('div') } }))
  return journey
}

beforeEach(() => {
  state.contract.value = null
  state.checkingAccess.value = false
  state.adaptiveAllowed.value = true
  state.calls.length = 0
  state.queries.length = 0
  state.responses.clear()
  state.data.clear()
  state.onUpdateImpl = null
  state.pushedRoutes.length = 0
})

describe('#817 treatment routing adapter', () => {
  it('unwraps versioned envelopes and fails closed on unavailable', () => {
    expect(unwrapTeachingResult({ status: 'ok', contract: CONTRACT, receipt: { kind: 'accepted' } }, 'receipt')).toEqual({ kind: 'accepted' })
    expect(() => unwrapTeachingResult({ status: 'unavailable' }, 'receipt')).toThrow(LearnTeachingRouteUnavailableError)
    expect(() => unwrapTeachingResult(null, 'receipt')).toThrow(LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE)
    expect(adaptTreatmentToday(undefined)).toBeUndefined()
    expect(adaptTreatmentToday({ status: 'unavailable' })).toEqual({ status: 'empty', nextScheduledAt: null })
    expect(adaptTreatmentToday({ status: 'available', contract: CONTRACT, today: {
      kind: 'ready', sessionId: 's1', sessionRevision: 2, sessionStatus: 'ready', contentRevision: 3, placementKind: 'learning', assessmentOpportunityId: 'opp_1',
      objectiveId: 'o1', objectiveTitle: 'Momentum', objectiveCapability: 'Explain', estimatedMinutes: 25, planRecordRevision: 4, blueprintRecordRevision: 5,
      scheduledStartAt: 10, scheduledEndAt: 20, timezone: 'UTC', nextScheduledAt: null,
    } })).toEqual({
      status: 'ready', sessionId: 's1', sessionRevision: 2, sessionStatus: 'ready', content: { revision: 3 }, plan: { recordRevision: 4, blueprintRecordRevision: 5 },
      objective: { title: 'Momentum', capability: 'Explain', estimatedMinutes: 25 }, scheduledStartAt: 10, scheduledEndAt: 20, timezone: 'UTC', nextScheduledAt: null,
      treatmentAssessmentOpportunityId: 'opp_1',
    })
    expect(adaptTreatmentSessionContent({ status: 'available', contract: CONTRACT, content: { revision: 1, blocks: [] } })).toEqual({ revision: 1, blocks: [] })
    expect(adaptTreatmentSessionContent({ status: 'blocked', contract: CONTRACT, reason: 'r', sessionId: 's', sessionRevision: 1, canRetryGeneration: true }))
      .toEqual({ status: 'blocked', reason: 'r', sessionId: 's', sessionRevision: 1, canRetryGeneration: true })
    expect(adaptTreatmentSessionContent({ status: 'unavailable' })).toEqual({ status: 'unavailable' })
  })
})

describe('#817 useLearnV2Journey routing', () => {
  it('keeps the exact ordinary query and command path when no treatment contract is present', async () => {
    useMissionResponses(false)
    const journey = await mountJourney()
    expect(enabledFor('learnV2Journey:listHub')).toBe(true)
    expect(enabledFor('learnV2Teaching:listHub')).toBe(false)
    expect(enabledFor('learnV2Teaching:getMission')).toBe(false)

    await expect(journey.createMission('folder_1', draft)).resolves.toBe('void_1')
    expect(names()).toEqual([
      'learnV2Lifecycle:createLearningVoid',
      'learnV2Lifecycle:createBlueprintDraft',
      'learnV2Blueprints:configureBlueprintIntent',
      'learnV2Lifecycle:transitionLearningVoid',
      'learnV2Lifecycle:transitionLearningVoid',
      'learnV2Lifecycle:transitionBlueprintRevision',
      'learnV2Blueprints:configureBlueprintIntent',
      'learnV2FolderManifests:freezeManifest',
    ])
    for (const call of state.calls) expect(call.args).not.toHaveProperty('contract')
    expect(state.calls[3]!.args).toMatchObject({ learningVoidId: 'void_1', status: 'sourcing', expectedRevision: 2 })
  })

  it('routes the treatment mission journey to versioned registrations and unwraps envelopes', async () => {
    useMissionResponses(true)
    state.contract.value = CONTRACT
    state.data.set('learnV2Teaching:listHub', ref({ status: 'available', contract: CONTRACT, hub: { items: [{ _id: 'void_1', title: 'Momentum', status: 'scheduled', nextAction: 'study_session' }] } }))
    const journey = await mountJourney()
    expect(enabledFor('learnV2Journey:listHub')).toBe(false)
    expect(enabledFor('learnV2Teaching:listHub')).toBe(true)
    expect(enabledFor('learnV2Journey:getMission')).toBe(false)
    expect(journey.hub.value.missions).toMatchObject([{ id: 'void_1', title: 'Momentum', nextAction: { kind: 'start_session' } }])

    await expect(journey.createMission('folder_1', draft)).resolves.toBe('void_1')
    expect(names()).toEqual([
      'learnV2Teaching:createLearningVoid',
      'learnV2Teaching:createBlueprintDraft',
      'learnV2Teaching:configureBlueprintIntent',
      'learnV2Teaching:transitionLearningVoid',
      'learnV2Teaching:transitionLearningVoid',
      'learnV2Teaching:transitionBlueprintRevision',
      'learnV2Teaching:configureBlueprintIntent',
      'learnV2FolderManifests:freezeManifest',
    ])
    for (const call of state.calls.slice(0, 7)) expect(call.args).toMatchObject({ contract: CONTRACT })
    // Envelope payloads drive the next pinned revisions exactly like ordinary results.
    expect(state.calls[3]!.args).toMatchObject({ learningVoidId: 'void_1', status: 'sourcing', expectedRevision: 2 })
    expect(state.calls[4]!.args).toMatchObject({ status: 'source_review', expectedRevision: 3 })
    expect(state.calls[7]!.args).toMatchObject({ expectedVoidRevision: 4, expectedBlueprintRecordRevision: 4 })
  })

  it('fails closed with a learner-safe error on an unavailable treatment envelope', async () => {
    state.contract.value = CONTRACT
    state.responses.set('learnV2Teaching:createLearningVoid', () => ({ status: 'unavailable' }))
    const journey = await mountJourney()
    await expect(journey.createMission('folder_1', draft)).rejects.toBeInstanceOf(LearnTeachingRouteUnavailableError)
    expect(journey.error.value).toBe(LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE)
    expect(names()).toEqual(['learnV2Teaching:createLearningVoid'])
  })

  it('reads the contract at call time when access resolves after setup', async () => {
    useMissionResponses(true)
    const journey = await mountJourney()
    state.contract.value = CONTRACT
    await flushPromises()
    await journey.createMission('folder_1', draft)
    expect(names()[0]).toBe('learnV2Teaching:createLearningVoid')
    expect(enabledFor('learnV2Journey:listHub')).toBe(false)
  })
})

describe('#817 createDefaultConvexFlowCommands routing', () => {
  async function mountCommands() {
    let commands!: LearnSessionFlowCommands
    await mountSuspended(defineComponent({ setup() { commands = createDefaultConvexFlowCommands('today', () => state.contract.value); return () => h('div') } }))
    return commands
  }
  const request = { version: 'learn-v2.responses.v1', idempotencyKey: 'formative_key_0001', response: { target: { responseSlotId: 'slot_1' }, expectedRevision: 1, payload: { kind: 'text', text: 'Answer' } } } as never

  it('keeps ordinary learnV2Responses/learnV2Mastery calls without a contract', async () => {
    state.responses.set('learnV2Responses:acceptResponse', () => ({ kind: 'accepted', target: { responseSlotId: 'slot_1' }, revision: 2 }))
    state.responses.set('learnV2Responses:deliverFormativeFeedback', () => ({ status: 'granted' }))
    state.responses.set('learnV2Mastery:scoreMasterySubmission', () => ({ status: 'scoring_pending' }))
    const commands = await mountCommands()
    await commands.commitFormativeResponse!(request)
    await commands.scoreSubmission!({ version: 'learn-v2.public-api.v1', submissionId: 'sub_1', idempotencyKey: 'score_key_00001' } as never)
    await commands.readResponseState!({ version: 'learn-v2.public-api.v1', target: { responseSlotId: 'slot_1' } } as never)
    expect(names()).toEqual(['learnV2Responses:acceptResponse', 'learnV2Responses:deliverFormativeFeedback', 'learnV2Mastery:scoreMasterySubmission', 'learnV2Responses:getResponseState'])
    expect(state.calls[0]!.args).toBe(request)
    for (const call of state.calls) expect(call.args).not.toHaveProperty('contract')
  })

  it('routes formative, scoring, state and application help to versioned registrations when the contract resolves late', async () => {
    const commands = await mountCommands()
    state.contract.value = CONTRACT
    state.responses.set('learnV2Teaching:acceptResponse', () => ({ status: 'ok', contract: CONTRACT, receipt: { kind: 'accepted', target: { responseSlotId: 'slot_1' }, revision: 2 } }))
    state.responses.set('learnV2Teaching:deliverFormativeFeedback', () => ({ status: 'ok', contract: CONTRACT, result: { status: 'granted', receipt: {}, replayed: false } }))
    state.responses.set('learnV2Teaching:scoreMasterySubmission', () => ({ status: 'ok', contract: CONTRACT, scoring: { status: 'scoring_pending' } }))
    state.responses.set('learnV2Teaching:getResponseState', () => ({ status: 'ok', contract: CONTRACT, state: { status: 'accepted' } }))
    state.responses.set('learnV2Teaching:deliverOpportunityAssistance', () => ({ status: 'unavailable' }))

    await expect(commands.commitFormativeResponse!(request)).resolves.toEqual({ kind: 'accepted', target: { responseSlotId: 'slot_1' }, revision: 2 })
    await expect(commands.scoreSubmission!({ version: 'learn-v2.public-api.v1', submissionId: 'sub_1', idempotencyKey: 'score_key_00001' } as never)).resolves.toEqual({ status: 'scoring_pending' })
    await expect(commands.readResponseState!({ version: 'learn-v2.public-api.v1', target: { responseSlotId: 'slot_1' } } as never)).resolves.toEqual({ status: 'accepted' })
    const help = await commands.requestApplicationHelp!({ assessmentOpportunityId: 'opp_1', studySessionId: 's1', expectedSessionRevision: 2, supportKind: 'hint', idempotencyKey: 'help_key_000001' } as never)
    expect(help.result).toMatchObject({ status: 'denied', reasonCode: 'phase_not_open' })

    expect(names()).toEqual(['learnV2Teaching:acceptResponse', 'learnV2Teaching:deliverFormativeFeedback', 'learnV2Teaching:scoreMasterySubmission', 'learnV2Teaching:getResponseState', 'learnV2Teaching:deliverOpportunityAssistance'])
    expect(state.calls[0]!.args).toEqual({ contract: CONTRACT, submission: request })
    expect(state.calls[1]!.args).toMatchObject({ contract: CONTRACT, responseSlotId: 'slot_1', expectedSlotRevision: 2, flow: 'today' })
    expect(state.calls[3]!.args).toEqual({ contract: CONTRACT, target: { responseSlotId: 'slot_1' } })
  })

  it('fails closed when a versioned scoring envelope is unavailable', async () => {
    state.contract.value = CONTRACT
    state.responses.set('learnV2Teaching:scoreMasterySubmission', () => ({ status: 'unavailable' }))
    const commands = await mountCommands()
    await expect(commands.scoreSubmission!({ version: 'learn-v2.public-api.v1', submissionId: 'sub_1', idempotencyKey: 'score_key_00001' } as never))
      .rejects.toBeInstanceOf(LearnTeachingRouteUnavailableError)
  })
})

describe('#817 Today and TodaySession routing', () => {
  const path = ['~', 'components', 'learn-v2', 'TodaySession.vue'].join('/')
  const candidate = { studySessionId: 'session_1', status: 'ready', assessmentOpportunityId: 'opp_1', sessionRevision: 2, contentRevision: 3, planRecordRevision: 4, blueprintRecordRevision: 5, objectiveTitle: 'Momentum', estimatedMinutes: 25, scheduledStartAt: 0, timezone: 'UTC', reason: 'today', progress: { retained: 0, independent: 0, total: 0 } }

  async function startWith(contract: typeof CONTRACT | null) {
    state.contract.value = contract
    const Session = await import(path)
    const wrapper = await mountSuspended(Session.default, { props: { candidate } })
    await wrapper.find('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()
    return wrapper
  }

  it('starts ordinary sessions through the unchanged ordinary command', async () => {
    state.responses.set('learnV2SessionContent:startStudySession', () => ({ sessionContentRevision: 3 }))
    const wrapper = await startWith(null)
    expect(names()).toEqual(['learnV2SessionContent:startStudySession'])
    expect(state.calls[0]!.args).toMatchObject({ studySessionId: 'session_1', expectedSessionRevision: 2, expectedContentRevision: 3, assessmentOpportunityId: 'opp_1' })
    expect(wrapper.emitted('started')).toHaveLength(1)
    expect(enabledFor('learnV2Teaching:getSessionContent')).toBe(false)
  })

  it('starts treatment sessions through the versioned command with only its registered arguments', async () => {
    state.responses.set('learnV2Teaching:startStudySession', () => ({ status: 'ok', contract: CONTRACT, result: { status: 'in_progress', sessionContentId: 'content_1', sessionContentRevision: 3 } }))
    const wrapper = await startWith(CONTRACT)
    expect(names()).toEqual(['learnV2Teaching:startStudySession'])
    const args = state.calls[0]!.args
    expect(args).toMatchObject({ contract: CONTRACT, studySessionId: 'session_1', expectedSessionRevision: 2, expectedContentRevision: 3 })
    expect(Object.keys(args).sort()).toEqual(['contract', 'expectedContentRevision', 'expectedSessionRevision', 'idempotencyKey', 'studySessionId'])
    expect(wrapper.emitted('started')).toHaveLength(1)
    expect(enabledFor('learnV2Teaching:getSessionContent')).toBe(true)
    expect(enabledFor('learnV2SessionContent:getSessionContent')).toBe(false)
  })

  it('does not start when the treatment start envelope is unavailable', async () => {
    state.responses.set('learnV2Teaching:startStudySession', () => ({ status: 'unavailable' }))
    const wrapper = await startWith(CONTRACT)
    expect(wrapper.emitted('started')).toBeUndefined()
    expect(wrapper.text()).toContain(LEARN_TEACHING_ROUTE_UNAVAILABLE_MESSAGE)
  })

  it('renders the treatment Today candidate from the versioned Today envelope', async () => {
    state.contract.value = CONTRACT
    state.data.set('learnV2Teaching:getToday', ref({ status: 'available', contract: CONTRACT, today: {
      kind: 'ready', sessionId: 'session_9', sessionRevision: 2, sessionStatus: 'ready', contentRevision: 3, placementKind: 'learning',
      objectiveId: 'o1', objectiveTitle: 'Treatment objective', objectiveCapability: null, estimatedMinutes: 20, planRecordRevision: 4, blueprintRecordRevision: 5,
      scheduledStartAt: 10, scheduledEndAt: null, timezone: 'UTC', nextScheduledAt: null,
    } }))
    const Page = await import(['~', 'pages', 'app', 'learn', 'today.vue'].join('/'))
    const wrapper = await mountSuspended(Page.default, { global: { stubs: {
      LearnV2TodaySession: { props: ['candidate'], template: '<section data-testid="treatment-candidate">{{ candidate.objectiveTitle }}|{{ candidate.planRecordRevision }}|{{ candidate.blueprintRecordRevision }}</section>' },
      LearnV2CalendarProjectionCard: { template: '<section />' },
    } } })
    expect(wrapper.get('[data-testid="treatment-candidate"]').text()).toBe('Treatment objective|4|5')
    expect(enabledFor('learnV2Today:getToday')).toBe(false)
    expect(enabledFor('learnV2Teaching:getToday')).toBe(true)
  })

  it('useTreatmentTeachingQuery makes zero onUpdate subscriptions while disabled and wipes hydrated data on disablement', async () => {
    const subscribers: Array<{ stop: ReturnType<typeof vi.fn>, deliver: (value: unknown) => void }> = []
    state.onUpdateImpl = vi.fn((_ref, _args, onResult) => {
      const stop = vi.fn()
      subscribers.push({ stop, deliver: onResult })
      return stop
    })
    const enabled = ref(false)
    let result!: { data: Ref<unknown> }
    const wrapper = await mountSuspended(defineComponent({
      setup() {
        result = useTreatmentTeachingQuery('learnV2Teaching:getToday' as never, () => ({ contract: CONTRACT }) as never, { enabled })
        return () => h('div')
      },
    }))
    expect(subscribers).toHaveLength(0)
    expect(result.data.value).toBeUndefined()

    enabled.value = true
    await flushPromises()
    expect(subscribers).toHaveLength(1)
    subscribers[0]!.deliver({ status: 'available', contract: CONTRACT, today: { kind: 'empty', nextScheduledAt: null } })
    expect(result.data.value).toEqual({ status: 'available', contract: CONTRACT, today: { kind: 'empty', nextScheduledAt: null } })

    enabled.value = false
    await flushPromises()
    expect(subscribers[0]!.stop).toHaveBeenCalledTimes(1)
    expect(result.data.value).toBeUndefined()
    // Stale callback from superseded subscription is ignored.
    subscribers[0]!.deliver({ status: 'available', contract: CONTRACT, today: { kind: 'empty', nextScheduledAt: 999 } })
    expect(result.data.value).toBeUndefined()
    wrapper.unmount()
  })

  it('Finding 6: ordinary TodaySession mount makes zero onUpdate subscriptions to learnV2Teaching:getSessionContent', async () => {
    const subscribed: string[] = []
    state.onUpdateImpl = vi.fn((reference) => {
      subscribed.push(getFunctionName(reference))
      return vi.fn()
    })
    state.responses.set('learnV2SessionContent:startStudySession', () => ({ sessionContentRevision: 3 }))
    const Session = await import(path)
    const wrapper = await mountSuspended(Session.default, { props: { candidate } })
    await wrapper.find('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()
    expect(subscribed.filter(name => name.startsWith('learnV2Teaching:'))).toEqual([])
    wrapper.unmount()
  })

  it('Finding 2: TodaySession waits for checkingAccess=false before auto-starting a Phase D treatment session', async () => {
    state.checkingAccess.value = true
    state.contract.value = null
    state.responses.set('learnV2Teaching:startStudySession', () => ({ status: 'ok', contract: CONTRACT, result: { status: 'in_progress', sessionContentId: 'c1', sessionContentRevision: 3 } }))
    const validProjection = {
      ...buildAllTeachingApiFixtures().today.noPriorTeaching,
      studySessionId: 'session_1',
    }
    state.data.set('learnV2Teaching:getSessionContent', ref({
      status: 'available',
      contract: CONTRACT,
      content: { revision: 3, blocks: [], teachingProjection: validProjection },
    }))
    const Session = await import(path)
    const wrapper = await mountSuspended(Session.default, {
      props: { candidate, teachingProjection: validProjection as never },
      global: { stubs: { LearnV2SessionFlowPlayer: { props: ['projection', 'treatmentContract'], template: '<section data-testid="mounted-flow-player">{{ projection.player }}|{{ treatmentContract }}</section>' } } },
    })
    try {
      await flushPromises()
      // While checkingAccess is true, ZERO start mutations fire (never fires legacy start!).
      expect(names()).toEqual([])
      expect(wrapper.find('[data-testid="mounted-flow-player"]').exists()).toBe(true)

      // Once access resolves as treatment, auto-start fires strictly via learnV2Teaching:startStudySession!
      state.contract.value = CONTRACT
      state.checkingAccess.value = false
      await flushPromises()
      expect(names()).toEqual(['learnV2Teaching:startStudySession'])
      expect(wrapper.get('[data-testid="mounted-flow-player"]').text()).toBe(`today|${CONTRACT}`)
    }
    finally {
      wrapper.unmount()
    }
  })

  it('Finding 3: mounted TodaySession completes a treatment delayed check through versioned assessment delivery, submission, and scoring', async () => {
    state.contract.value = CONTRACT
    let delivered = false
    const subscribed: string[] = []
    state.onUpdateImpl = vi.fn((reference) => {
      subscribed.push(getFunctionName(reference))
      return vi.fn()
    })
    state.responses.set('learnV2Teaching:startStudySession', () => ({
      status: 'ok',
      contract: CONTRACT,
      result: { status: 'in_progress', sessionContentId: 'delayed_content_1', sessionContentRevision: 1 },
    }))
    state.responses.set('learnV2Teaching:getAssessmentState', () => ({
      status: 'ok',
      contract: CONTRACT,
      assessmentState: {
        version: 'learn-v2.public-api.v1',
        status: 'available',
        assessmentOpportunityId: 'opp_delayed_1',
        revision: delivered ? 2 : 1,
        phase: delivered ? 'test_open' : 'ready',
        submissionId: null,
        capabilities: {
          version: 'learn-v2.assessment-capabilities.v1',
          status: 'available',
          canDeliver: !delivered,
          canSubmit: delivered,
          canRequestAssistance: false,
          canTeachSeparateCase: false,
          canReadFeedback: false,
          reasonCodes: [],
        },
      },
    }))
    state.responses.set('learnV2Teaching:grantAssessmentDelivery', () => {
      delivered = true
      return {
        status: 'ok',
        contract: CONTRACT,
        delivery: { version: 'learn-v2.public-api.v1', status: 'granted', assessmentOpportunityId: 'opp_delayed_1', deliveryGrantId: 'grant_1', revision: 2, phase: 'test_open' },
      }
    })
    state.responses.set('learnV2Teaching:getAssessment', () => ({
      status: 'ok',
      contract: CONTRACT,
      assessment: {
        status: 'delivered',
        version: 'learn-v2.assessment-disclosure.v1',
        assessmentOpportunityId: 'opp_delayed_1',
        deliveryGrantId: 'grant_1',
        phase: 'test_open',
        prompt: 'A 1400 kg tug at 6 m/s couples with a 600 kg barge. Find final speed.',
        declaredStimulus: null,
        instructions: 'Show momentum conservation clearly.',
        responseSpec: { kind: 'bounded_rubric', version: 'learn-v2.assessment.v2', maxCodeUnits: 12000 },
      },
    }))
    state.responses.set('learnV2Teaching:acceptMasterySubmission', () => ({
      status: 'ok',
      contract: CONTRACT,
      receipt: { kind: 'accepted', version: 'learn-v2.responses.v1', submissionId: 'sub_delayed_1', revision: 3 },
    }))
    state.responses.set('learnV2Teaching:scoreMasterySubmission', () => ({
      status: 'ok',
      contract: CONTRACT,
      scoring: {
        version: 'learn-v2.public-api.v1',
        status: 'scored',
        submissionId: 'sub_delayed_1',
        result: { attemptId: 'att_delayed_1', scorePercent: 92, thresholdPercent: 80, scoreCommittedAt: 100, feedbackCodes: [] },
      },
    }))

    const Session = await import(path)
    const wrapper = await mountSuspended(Session.default, {
      props: {
        candidate: {
          ...candidate,
          studySessionId: 'session_delayed_1',
          assessmentPurpose: 'retained_transfer',
          assessmentOpportunityId: 'opp_delayed_1',
        },
      },
    })
    await wrapper.find('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()

    // Zero lesson content subscriptions for test-only delayed checks!
    expect(subscribed.filter(name => name.includes('getSessionContent'))).toEqual([])
    expect(wrapper.get('[data-testid="learn-v2-delayed-prompt"]').text()).toContain('1400 kg tug')

    await wrapper.get('[data-testid="learn-v2-delayed-response"]').setValue('Final velocity is 4.2 m/s because total momentum is conserved.')
    await wrapper.get('[data-testid="learn-v2-confidence-4"] input').setValue()
    await wrapper.get('[data-testid="learn-v2-delayed-submit"]').trigger('click')
    await flushPromises()

    expect(names()).toEqual([
      'learnV2Teaching:startStudySession',
      'learnV2Teaching:getAssessmentState',
      'learnV2Teaching:grantAssessmentDelivery',
      'learnV2Teaching:getAssessmentState',
      'learnV2Teaching:getAssessment',
      'learnV2Teaching:acceptMasterySubmission',
      'learnV2Teaching:scoreMasterySubmission',
    ])
    // Item 1 regression: every emitted delayed-check idempotency key MUST satisfy learnResponseIdempotencyKeySchema (no colons, 16..128 chars)!
    const deliverCall = state.calls.find(call => call.name === 'learnV2Teaching:grantAssessmentDelivery')!
    const submitCall = state.calls.find(call => call.name === 'learnV2Teaching:acceptMasterySubmission')!
    const scoreCall = state.calls.find(call => call.name === 'learnV2Teaching:scoreMasterySubmission')!
    const startCall = state.calls.find(call => call.name === 'learnV2Teaching:startStudySession')!
    for (const key of [
      startCall.args.idempotencyKey,
      deliverCall.args.idempotencyKey,
      (submitCall.args.submission as { idempotencyKey: unknown }).idempotencyKey,
      scoreCall.args.idempotencyKey,
    ]) {
      expect(typeof key).toBe('string')
      expect(learnResponseIdempotencyKeySchema.safeParse(key).success, String(key)).toBe(true)
      expect(String(key)).not.toContain(':')
    }
    expect(wrapper.emitted('completed')).toHaveLength(1)
    expect(wrapper.get('[data-testid="learn-v2-feedback"]').text()).toContain('Score: 92%')
    wrapper.unmount()
  })

  it('Fix Cycle 2 Item 2: reopened in_progress delayed check takes priority over instructional teachingProjection (even with activeTestOpen=true)', async () => {
    state.contract.value = CONTRACT
    state.responses.set('learnV2Teaching:getAssessmentState', () => ({
      status: 'ok',
      contract: CONTRACT,
      assessmentState: {
        version: 'learn-v2.public-api.v1',
        status: 'available',
        assessmentOpportunityId: 'opp_delayed_reopen_1',
        revision: 2,
        phase: 'test_open',
        submissionId: null,
        capabilities: {
          version: 'learn-v2.assessment-capabilities.v1',
          status: 'available',
          canDeliver: false,
          canSubmit: true,
          canRequestAssistance: false,
          canTeachSeparateCase: false,
          canReadFeedback: false,
          reasonCodes: [],
        },
      },
    }))
    state.responses.set('learnV2Teaching:getAssessment', () => ({
      status: 'ok',
      contract: CONTRACT,
      assessment: {
        status: 'delivered',
        version: 'learn-v2.assessment-disclosure.v1',
        assessmentOpportunityId: 'opp_delayed_reopen_1',
        deliveryGrantId: 'grant_reopen_1',
        phase: 'test_open',
        prompt: 'Reopened delayed prompt: compute final speed after inelastic coupling.',
        declaredStimulus: null,
        instructions: 'Show conservation of linear momentum.',
        responseSpec: { kind: 'bounded_rubric', version: 'learn-v2.assessment.v2', maxCodeUnits: 12000 },
      },
    }))
    state.responses.set('learnV2Teaching:acceptMasterySubmission', () => ({
      status: 'ok',
      contract: CONTRACT,
      receipt: { kind: 'accepted', version: 'learn-v2.responses.v1', submissionId: 'sub_reopen_1', revision: 3 },
    }))
    state.responses.set('learnV2Teaching:scoreMasterySubmission', () => ({
      status: 'ok',
      contract: CONTRACT,
      scoring: {
        version: 'learn-v2.public-api.v1',
        status: 'scored',
        submissionId: 'sub_reopen_1',
        result: { attemptId: 'att_reopen_1', scorePercent: 100, thresholdPercent: 80, scoreCommittedAt: 200, feedbackCodes: [] },
      },
    }))

    const staleOpenTestProjection = {
      ...buildAllTeachingApiFixtures().today.noPriorTeaching,
      studySessionId: 'session_delayed_reopen_1',
      stageState: {
        ...buildAllTeachingApiFixtures().today.noPriorTeaching.stageState,
        activeTestOpen: true,
      },
    }
    const Session = await import(path)
    const wrapper = await mountSuspended(Session.default, {
      props: {
        candidate: {
          ...candidate,
          studySessionId: 'session_delayed_reopen_1',
          status: 'in_progress',
          assessmentPurpose: 'retained_transfer',
          assessmentOpportunityId: 'opp_delayed_reopen_1',
        },
        teachingProjection: staleOpenTestProjection as never,
      },
      global: {
        stubs: {
          LearnV2SessionFlowPlayer: { template: '<section data-testid="wrong-instructional-player">Paused while your check is open</section>' },
        },
      },
    })
    try {
      await flushPromises()
      expect(wrapper.find('[data-testid="wrong-instructional-player"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="learn-v2-delayed-prompt"]').text()).toContain('Reopened delayed prompt')
      await wrapper.get('[data-testid="learn-v2-delayed-response"]').setValue('Momentum is conserved across the coupling.')
      await wrapper.get('[data-testid="learn-v2-confidence-5"] input').setValue()
      await wrapper.get('[data-testid="learn-v2-delayed-submit"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-v2-feedback"]').text()).toContain('Score: 100%')
      const submitCall = state.calls.find(call => call.name === 'learnV2Teaching:acceptMasterySubmission')!
      expect(learnResponseIdempotencyKeySchema.safeParse((submitCall.args.submission as { idempotencyKey: unknown }).idempotencyKey).success).toBe(true)
    }
    finally {
      wrapper.unmount()
    }
  })

  it('Finding 4: /app/learn routes treatment default draft creation and 3/3 Continue-in-your-Void handoffs cleanly', async () => {
    state.contract.value = CONTRACT
    state.data.set('users:getUser', ref({ _id: 'user_treat_1' }))
    state.responses.set('learnV2Teaching:createThreadDraft', () => ({
      status: 'ok',
      contract: CONTRACT,
      result: { kind: 'created', thread: { id: 'thread_treat_1', originalNeed: 'Momentum', outcome: 'Momentum', revision: 1 } },
    }))
    state.responses.set('learnV2Teaching:prepareInitialDecision', () => ({
      status: 'ok',
      contract: CONTRACT,
      decision: { kind: 'ok', revision: 2, receiptId: 'rec_1', value: { decisionVersion: 'learn-adaptive.initial-decision.v1', status: 'not_required', reasonCode: 'declared_inputs_sufficient', continuationKind: 'standalone_non_factual' } },
    }))
    state.responses.set('learnV2Teaching:getInitialDecision', () => ({
      status: 'available',
      contract: CONTRACT,
      decision: { decisionVersion: 'learn-adaptive.initial-decision.v1', status: 'not_required', reasonCode: 'declared_inputs_sufficient', continuationKind: 'standalone_non_factual', originalNeed: 'Momentum', outcome: 'Momentum', intent: 'understand', revision: 2 },
    }))
    state.responses.set('learnV2Teaching:attachReadySession', () => ({
      status: 'ok',
      contract: CONTRACT,
      attachment: { kind: 'attached', threadId: 'thread_canvas_1', activityId: 'act_1', replayed: false },
    }))

    // 1. First application Phase D session -> attaches via learnV2Teaching:attachReadySession -> navigates to void route
    state.data.set('learnV2Teaching:getToday', ref({
      status: 'available',
      contract: CONTRACT,
      today: {
        kind: 'ready',
        learningVoidId: 'void_1',
        sessionId: 'sess_first',
        sessionRevision: 1,
        sessionStatus: 'ready',
        contentRevision: 1,
        placementKind: 'learning',
        objectiveId: 'obj_1',
        objectiveTitle: 'First application',
        objectiveCapability: null,
        estimatedMinutes: 25,
        planRecordRevision: 1,
        blueprintRecordRevision: 1,
        scheduledStartAt: 0,
        scheduledEndAt: null,
        timezone: 'UTC',
        nextScheduledAt: null,
      },
    }))
    const LearnIndex = await import(['~', 'pages', 'app', 'learn', 'index.vue'].join('/'))
    const router = useRouter()
    const pushSpy = vi.spyOn(router, 'push').mockImplementation(async (target) => {
      state.pushedRoutes.push(target)
      return undefined
    })
    const wrapper = await mountSuspended(LearnIndex.default, {
      route: '/app/learn',
      global: {
        stubs: {
          LearnAdaptiveLearningHome: defineComponent({
            emits: ['start'],
            template: '<button data-testid="trigger-draft" @click="$emit(\'start\', { clientDraftId: \'c1\', need: \'Momentum\', intent: \'understand\', availableTime: \'25\', sourceScope: { kind: \'none\' } })">Start</button>',
          }),
          LearnAdaptiveInitialClarification: { template: '<section data-testid="clarification-hydrated" />' },
        },
      },
    })
    await flushPromises()
    await wrapper.get('[data-testid="learn-adaptive-continue-ready"]').trigger('click')
    await flushPromises()
    expect(names()).toContain('learnV2Teaching:attachReadySession')
    expect(state.pushedRoutes).toContainEqual({ name: 'app-learn-void-threadId', params: { threadId: 'thread_canvas_1' } })

    // 2. Default draft creation routes through learnV2Teaching:createThreadDraft -> prepareInitialDecision -> getInitialDecision!
    await wrapper.get('[data-testid="trigger-draft"]').trigger('click')
    await flushPromises()
    expect(names()).toContain('learnV2Teaching:createThreadDraft')
    expect(names()).toContain('learnV2Teaching:prepareInitialDecision')
    expect(names()).toContain('learnV2Teaching:getInitialDecision')
    expect(wrapper.find('[data-testid="clarification-hydrated"]').exists()).toBe(true)

    // 3. Review application when Canvas attach returns unavailable -> falls back cleanly to playable session URL!
    state.pushedRoutes.length = 0
    state.calls.length = 0
    state.responses.set('learnV2Teaching:attachReadySession', () => ({ status: 'unavailable' }))
    state.data.get('learnV2Teaching:getToday')!.value = {
      status: 'available',
      contract: CONTRACT,
      today: {
        kind: 'ready',
        learningVoidId: 'void_1',
        sessionId: 'sess_review',
        sessionRevision: 1,
        sessionStatus: 'ready',
        contentRevision: 1,
        placementKind: 'learning',
        objectiveId: 'obj_1',
        objectiveTitle: 'Review application',
        objectiveCapability: null,
        estimatedMinutes: 15,
        planRecordRevision: 1,
        blueprintRecordRevision: 1,
        scheduledStartAt: 0,
        scheduledEndAt: null,
        timezone: 'UTC',
        nextScheduledAt: null,
      },
    }
    await flushPromises()
    await wrapper.get('[data-testid="learn-adaptive-continue-ready"]').trigger('click')
    await flushPromises()
    expect(names()).toEqual(['learnV2Teaching:attachReadySession'])
    expect(state.pushedRoutes).toEqual(['/app/learn/void_1/sessions/sess_review'])

    // 4. Delayed check session -> routes directly to playable session URL without failing attachReadySession!
    state.pushedRoutes.length = 0
    state.calls.length = 0
    state.data.get('learnV2Teaching:getToday')!.value = {
      status: 'available',
      contract: CONTRACT,
      today: {
        kind: 'ready',
        learningVoidId: 'void_1',
        sessionId: 'sess_delayed',
        sessionRevision: 1,
        sessionStatus: 'ready',
        contentRevision: 1,
        placementKind: 'retained_review',
        assessmentPurpose: 'retained_transfer',
        assessmentOpportunityId: 'opp_delayed_1',
        objectiveId: 'obj_1',
        objectiveTitle: 'Delayed check',
        objectiveCapability: null,
        estimatedMinutes: 10,
        planRecordRevision: 1,
        blueprintRecordRevision: 1,
        scheduledStartAt: 0,
        scheduledEndAt: null,
        timezone: 'UTC',
        nextScheduledAt: null,
      },
    }
    await flushPromises()
    await wrapper.get('[data-testid="learn-adaptive-continue-ready"]').trigger('click')
    await flushPromises()
    expect(names()).toEqual([])
    expect(state.pushedRoutes).toEqual(['/app/learn/void_1/sessions/sess_delayed'])
    pushSpy.mockRestore()
    wrapper.unmount()
  })

  it('Finding 4: /app/learn/void/[threadId].vue hydrates stamped treatment thread and Canvas via learnV2Teaching:getThread and getCanvas', async () => {
    state.contract.value = CONTRACT
    const subscribed: string[] = []
    state.data.set('users:getUser', ref({ _id: 'owner_1' }))
    state.data.set('documents:listDocumentsByFolder', ref([]))
    state.data.set('learnV2Teaching:getThread', ref({
      status: 'available',
      contract: CONTRACT,
      thread: {
        ownerId: 'owner_1',
        thread: {
          id: 'thread_treat_canvas_1',
          goal: 'Conserve momentum',
          outcome: 'Conserve momentum',
          intent: 'understand',
          sourceScope: { kind: 'folder', sourceId: 'folder_1' },
          evidenceState: 'ready',
          lifecycle: 'ready',
          revision: 2,
          lifecycleChangedAt: null,
          authorityKind: 'v2_mission',
          learningVoidId: 'void_1',
        },
        currentActivity: { id: 'act_1', status: 'eligible', activityClass: 'factual', purpose: 'Momentum', reasonCode: 'ready', boundaryOrdinal: 1, attribution: null, planRevision: 1, replacesActivityId: null },
        attemptContext: null,
        artifact: null,
        unresolvedPoint: null,
        completion: null,
        history: [],
        nextAction: { kind: 'continue', label: 'Continue', reasonCode: 'ready', activityId: 'act_1' },
      },
    }))
    state.data.set('learnV2Teaching:getCanvas', ref({
      status: 'available',
      contract: CONTRACT,
      canvas: {
        status: 'ready',
        ownerId: 'owner_1',
        thread: { id: 'thread_treat_canvas_1', outcome: 'Conserve momentum', intent: 'understand', revision: 2 },
        activity: { id: 'act_1', status: 'eligible', purpose: 'Momentum', reasonCode: 'ready', primitive: null, fallback: { title: 't', body: 'b', testId: 'learn-activity-fallback', primaryAction: { label: 'Continue' } }, requiredAction: { kind: 'continue', label: 'Continue' } },
        session: { studySessionId: 'sess_1', revision: 1, contentRevision: 1, planRecordRevision: 1, blueprintRecordRevision: 1, scheduledStartAt: 0, scheduledEndAt: null, timezone: 'UTC' },
        responsePrompt: null,
        teachingProjection: { status: 'available', player: 'canvas' },
      },
    }))
    state.onUpdateImpl = vi.fn((reference, _args, onResult) => {
      const name = getFunctionName(reference)
      subscribed.push(name)
      const source = state.data.get(name)
      if (source) onResult(source.value)
      return vi.fn()
    })

    const VoidPage = await import(['~', 'pages', 'app', 'learn', 'void', '[threadId].vue'].join('/'))
    const record = useNuxtApp().$router.getRoutes().find(entry => entry.path === '/app/learn/void/:threadId()')
    if (record) record.meta.auth = false
    const wrapper = await mountSuspended(VoidPage.default, {
      route: '/app/learn/void/thread_treat_canvas_1',
      global: {
        stubs: {
          LearnAdaptiveReadySessionCanvas: { props: ['canvas'], template: '<section data-testid="treatment-canvas-hydrated">{{ canvas.thread.id }}|{{ canvas.teachingProjection.player }}</section>' },
          LearnAdaptiveEvidenceDrawer: { template: '<div />' },
          LearnAdaptiveMemoryDrawer: { template: '<div />' },
          LearnAdaptiveQuizContributionPicker: { template: '<div />' },
        },
      },
    })
    try {
      await flushPromises()
      expect(wrapper.get('[data-testid="treatment-canvas-hydrated"]').text()).toBe('thread_treat_canvas_1|canvas')
      expect(enabledFor('learnAdaptive:getThread')).toBe(false)
      expect(enabledFor('learnAdaptiveCanvas:getCanvas')).toBe(false)
      expect(subscribed).toContain('learnV2Teaching:getThread')
      expect(subscribed).toContain('learnV2Teaching:getCanvas')
    }
    finally {
      wrapper.unmount()
    }
  })

  it('Fix Cycle 2 Item 3: mounted /app/learn/void/[threadId].vue runs standalone diagnostic continuation via learnV2Teaching for treatment and legacy for ordinary with zero cross-subscriptions', async () => {
    const diagnosticPromptPrimitive = {
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      type: 'diagnostic_prompt',
      action: 'submit_response',
      testId: 'learn-primitive-diagnostic-prompt',
      props: {
        prompt: 'What do you already know, and what would be useful to learn or do next?',
        responseFormat: 'short_text',
        assistance: 'none',
      },
    }
    const baseThread = {
      ownerId: 'owner_1',
      thread: {
        id: 'thread_diag_1',
        goal: 'Understand orbital transfer maneuvers',
        outcome: 'Explain Hohmann transfer orbits',
        intent: 'understand',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'draft',
        revision: 2,
        lifecycleChangedAt: null,
        authorityKind: 'standalone',
        learningVoidId: null,
      },
      currentActivity: null,
      attemptContext: null,
      artifact: null,
      unresolvedPoint: null,
      completion: null,
      history: [],
      nextAction: { kind: 'continue_draft', label: 'Start diagnostic', reasonCode: 'declared_inputs_sufficient', activityId: null },
    }
    const draftDiagnostic = {
      ownerId: 'owner_1',
      thread: { id: 'thread_diag_1', outcome: 'Explain Hohmann transfer orbits', intent: 'understand', revision: 2 },
      status: 'draft',
      evidenceState: 'none',
      decisionPending: false,
      recovery: { title: 'Starting point', body: 'No source selected yet.', action: 'Back to Learn' },
      activity: null,
    }
    const activeDiagnostic = {
      ...draftDiagnostic,
      thread: { ...draftDiagnostic.thread, revision: 3 },
      status: 'eligible',
      activity: {
        id: 'diagnostic:thread_diag_1',
        status: 'eligible',
        planRevision: 1,
        primitive: diagnosticPromptPrimitive,
        response: null,
        requiredAction: { kind: 'submit_response', label: 'Save response' },
      },
    }

    // 1. Enrolled treatment learner: routes getThread, getDiagnosticCanvas, continueDraft, recordDiagnosticRendered, submitDiagnosticResponse through learnV2Teaching!
    state.contract.value = CONTRACT
    const treatmentSubscribers = new Map<string, (value: unknown) => void>()
    const subscribed: string[] = []
    state.data.set('users:getUser', ref({ _id: 'owner_1' }))
    state.data.set('learnV2Teaching:getThread', ref({ status: 'available', contract: CONTRACT, thread: baseThread }))
    state.data.set('learnV2Teaching:getDiagnosticCanvas', ref({ status: 'available', contract: CONTRACT, diagnostic: draftDiagnostic }))
    state.onUpdateImpl = vi.fn((reference, _args, onResult) => {
      const name = getFunctionName(reference)
      subscribed.push(name)
      treatmentSubscribers.set(name, onResult)
      const source = state.data.get(name)
      if (source) onResult(source.value)
      return vi.fn()
    })
    state.responses.set('learnV2Teaching:continueDraft', () => {
      treatmentSubscribers.get('learnV2Teaching:getThread')?.({
        status: 'available',
        contract: CONTRACT,
        thread: {
          ...baseThread,
          thread: { ...baseThread.thread, lifecycle: 'active', revision: 3 },
          currentActivity: { id: 'diagnostic:thread_diag_1', status: 'eligible', activityClass: 'non_factual', purpose: 'Diagnostic', reasonCode: 'standalone_diagnostic', boundaryOrdinal: 1, attribution: null, planRevision: 1, replacesActivityId: null },
        },
      })
      treatmentSubscribers.get('learnV2Teaching:getDiagnosticCanvas')?.({
        status: 'available',
        contract: CONTRACT,
        diagnostic: activeDiagnostic,
      })
      return { status: 'ok', contract: CONTRACT, result: { kind: 'ok', revision: 3, receiptId: 'rec_diag_1', value: { status: 'eligible', activityId: 'diagnostic:thread_diag_1' } } }
    })
    state.responses.set('learnV2Teaching:recordDiagnosticRendered', () => ({ status: 'ok', contract: CONTRACT, result: { status: 'recorded', replayed: false } }))
    state.responses.set('learnV2Teaching:submitDiagnosticResponse', () => ({ status: 'ok', contract: CONTRACT, result: { kind: 'ok', revision: 4, receiptId: 'rec_diag_2', value: { status: 'submitted', activityId: 'diagnostic:thread_diag_1' } } }))

    const VoidPage = await import(['~', 'pages', 'app', 'learn', 'void', '[threadId].vue'].join('/'))
    const record = useNuxtApp().$router.getRoutes().find(entry => entry.path === '/app/learn/void/:threadId()')
    if (record) record.meta.auth = false
    const wrapper = await mountSuspended(VoidPage.default, {
      route: '/app/learn/void/thread_diag_1',
      global: {
        stubs: {
          LearnAdaptiveEvidenceDrawer: { template: '<div />' },
          LearnAdaptiveMemoryDrawer: { template: '<div />' },
          LearnAdaptiveQuizContributionPicker: { template: '<div />' },
        },
      },
    })
    try {
      await flushPromises()
      expect(subscribed).toContain('learnV2Teaching:getThread')
      expect(subscribed).toContain('learnV2Teaching:getDiagnosticCanvas')
      expect(subscribed).not.toContain('learnV2Teaching:getCanvas')
      expect(enabledFor('learnAdaptiveRecovery:getDiagnosticCanvas')).toBe(false)

      await wrapper.get('[data-testid="learn-diagnostic-start"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="learn-diagnostic-prompt"]').text()).toContain('already know')
      expect(names()).toContain('learnV2Teaching:continueDraft')
      expect(names()).toContain('learnV2Teaching:recordDiagnosticRendered')

      await wrapper.get('[data-testid="learn-diagnostic-response"]').setValue('I know circular velocity and want to study transfer burns.')
      await wrapper.get('[data-testid="learn-diagnostic-submit"]').trigger('click')
      await flushPromises()
      expect(names()).toContain('learnV2Teaching:submitDiagnosticResponse')
      expect(wrapper.get('[data-testid="learn-diagnostic-saved"]').text()).toContain('Your response is saved.')
    }
    finally {
      wrapper.unmount()
    }

    // 2. Ordinary learner: uses legacy learnAdaptiveRecovery endpoints with ZERO learnV2Teaching:* subscriptions!
    state.contract.value = null
    state.calls.length = 0
    state.queries.length = 0
    state.responses.clear()
    state.data.clear()
    const ordinarySubscribed: string[] = []
    state.onUpdateImpl = vi.fn((reference) => {
      ordinarySubscribed.push(getFunctionName(reference))
      return vi.fn()
    })
    state.data.set('users:getUser', ref({ _id: 'owner_1' }))
    state.data.set('learnAdaptive:getThread', ref(baseThread))
    state.data.set('learnAdaptiveRecovery:getDiagnosticCanvas', ref(draftDiagnostic))
    state.responses.set('learnAdaptiveRecovery:continueDraft', () => ({ kind: 'ok', revision: 3, receiptId: 'rec_ord_1', value: { status: 'eligible', activityId: 'diagnostic:thread_diag_1' } }))
    const ordinaryWrapper = await mountSuspended(VoidPage.default, {
      route: '/app/learn/void/thread_diag_1',
      global: {
        stubs: {
          LearnAdaptiveEvidenceDrawer: { template: '<div />' },
          LearnAdaptiveMemoryDrawer: { template: '<div />' },
          LearnAdaptiveQuizContributionPicker: { template: '<div />' },
        },
      },
    })
    try {
      await flushPromises()
      expect(ordinarySubscribed.filter(name => name.startsWith('learnV2Teaching:'))).toEqual([])
      expect(enabledFor('learnAdaptiveRecovery:getDiagnosticCanvas')).toBe(true)
      await ordinaryWrapper.get('[data-testid="learn-diagnostic-start"]').trigger('click')
      await flushPromises()
      expect(names()).toEqual(['learnAdaptiveRecovery:continueDraft'])
    }
    finally {
      ordinaryWrapper.unmount()
    }
  })

  it('Fix Cycle 2 Item 6: ReadySessionCanvas disables learn-canvas-start while checkingAccess=true and reuses accessOverride without redundant subscription', async () => {
    const ReadyCanvas = await import(['~', 'components', 'learn-adaptive', 'ReadySessionCanvas.vue'].join('/'))
    const readyCanvasProp = {
      ownerId: 'owner_1',
      status: 'ready',
      thread: { id: 'thread_1', outcome: 'Explain transfer orbits', intent: 'understand', revision: 2 },
      activity: {
        id: 'ready-session:session_1',
        status: 'eligible',
        purpose: 'Study a supported explanation.',
        reasonCode: 'ready_v2_session',
        planRevision: 1,
        evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1', integrityState: 'accepted', sourceRefs: ['source_1'] },
        primitive: { contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', type: 'cited_explanation', action: 'continue', testId: 'learn-primitive-cited-explanation', props: { heading: 'Transfer orbits', explanation: 'Two burns transfer between orbits.', sourceRefs: ['source_1'] } },
        fallback: { testId: 'learn-activity-fallback', title: 'Activity unavailable', body: 'Try later.', primaryAction: { label: 'Continue safely' } },
        requiredAction: { kind: 'continue', label: 'Continue' },
      },
      session: { studySessionId: 'session_1', revision: 2, contentRevision: 1, planRecordRevision: 5, blueprintRecordRevision: 3, scheduledStartAt: 0, scheduledEndAt: null, timezone: 'UTC' },
      responsePrompt: 'Explain why two burns are used.',
    }

    // 1. Standalone mount while checkingAccess=true: button MUST be disabled so clicks cannot be silently swallowed!
    state.checkingAccess.value = true
    state.contract.value = null
    state.responses.set('learnV2SessionContent:startStudySession', () => ({ status: 'in_progress', sessionContentRevision: 1 }))
    const pendingWrapper = await mountSuspended(ReadyCanvas.default, { props: { canvas: readyCanvasProp as never } })
    try {
      await flushPromises()
      const startBtn = pendingWrapper.get('[data-testid="learn-canvas-start"]')
      expect((startBtn.element as HTMLButtonElement).disabled).toBe(true)
      await startBtn.trigger('click')
      await flushPromises()
      expect(names()).toEqual([])

      // Once access resolves, button becomes enabled and starts cleanly!
      state.checkingAccess.value = false
      await flushPromises()
      expect((startBtn.element as HTMLButtonElement).disabled).toBe(false)
      await startBtn.trigger('click')
      await flushPromises()
      expect(names()).toContain('learnV2SessionContent:startStudySession')
      expect(pendingWrapper.find('[data-testid="learn-canvas-continue"]').exists()).toBe(true)
    }
    finally {
      pendingWrapper.unmount()
    }

    // 2. Hosted with accessOverride (as void/[threadId].vue passes): enabled on frame 1 even if global checkingAccess is true!
    state.checkingAccess.value = true
    state.calls.length = 0
    const hostedWrapper = await mountSuspended(ReadyCanvas.default, {
      props: {
        canvas: readyCanvasProp as never,
        accessOverride: { checkingAccess: false, treatmentContract: null },
      },
    })
    try {
      await flushPromises()
      const startBtn = hostedWrapper.get('[data-testid="learn-canvas-start"]')
      expect((startBtn.element as HTMLButtonElement).disabled).toBe(false)
      await startBtn.trigger('click')
      await flushPromises()
      expect(names()).toContain('learnV2SessionContent:startStudySession')
    }
    finally {
      hostedWrapper.unmount()
    }
  })
})

