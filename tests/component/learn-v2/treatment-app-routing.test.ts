import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { createDefaultConvexFlowCommands, type LearnSessionFlowCommands } from '~/components/learn-v2/session-flow-seams'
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
  calls: [] as Array<{ name: string, args: Record<string, unknown> }>,
  responses: new Map<string, (args: Record<string, unknown>) => unknown>(),
  queries: [] as Array<{ name: string, args: unknown, options: { enabled?: { value: boolean } } | undefined }>,
  data: new Map<string, { value: unknown }>(),
  onUpdateImpl: null as ((reference: never, args: unknown, onResult: (value: unknown) => void, onError?: (error: Error) => void) => () => void) | null,
}))
state.contract = ref(null)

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

mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: state.contract }))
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
  state.calls.length = 0
  state.queries.length = 0
  state.responses.clear()
  state.data.clear()
  state.onUpdateImpl = null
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
})

