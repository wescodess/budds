import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'
import type { LearnMissionSnapshot } from '~/types/learn-v2-journey'
import { selectWorkspaceStartSession } from '~/utils/learn-v2-workspace-session'

const routeState = reactive({
  params: { learningVoidId: 'void_1', sessionId: 'session_1' } as Record<string, string>,
  query: {} as Record<string, string | undefined>,
})

const mission = ref<Record<string, unknown> | null>(null)
const snapshot = ref<LearnMissionSnapshot | null>(null)
const candidateData = ref<Record<string, unknown> | null>(null)
const candidatePending = ref(false)

mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false) }))
mockNuxtImport('useLearnV2Journey', () => () => ({
  allowed: ref(true),
  checkingAccess: ref(false),
  mission,
  readFailure: ref(null),
  retryRead: vi.fn(),
  snapshot,
  sources: ref([]),
  objectives: ref([]),
  readiness: ref([]),
  plan: ref(null),
  busy: ref(false),
  error: ref(null),
  generation: ref(null),
  generationIsActive: ref(false),
  canResearch: ref(false),
  researching: ref(false),
  researchResults: ref([]),
  planInput: vi.fn(),
  createPlanPreview: vi.fn(),
  editPlanPreview: vi.fn(),
  acceptPlan: vi.fn(),
  startMapGeneration: vi.fn(),
  editLearningMap: vi.fn(),
  acceptLearningMap: vi.fn(),
  acceptSource: vi.fn(),
  prepareSource: vi.fn(),
  rejectSource: vi.fn(),
  addUrlSource: vi.fn(),
  researchPublicSources: vi.fn(),
}))
mockNuxtImport('useConvexQuery', () => (reference: never) => {
  if (getFunctionName(reference) === 'learnV2Journey:getSessionCandidate') {
    return { data: candidateData, pending: candidatePending }
  }
  return { data: ref(null), pending: ref(false) }
})

const page = (...parts: string[]) => ['~', 'pages', 'app', 'learn', ...parts].join('/')

function baseSnapshot(actionKind: 'start_session' | 'resume_session' = 'start_session'): LearnMissionSnapshot {
  return {
    id: 'void_1',
    title: 'Equal groups mastery',
    folderName: 'Math foundations',
    lifecycle: 'active',
    nextAction: actionKind === 'resume_session'
      ? { kind: 'resume_session', label: 'Resume session', detail: 'Finish your current deliberate-practice session.' }
      : { kind: 'start_session', label: 'Start next session', detail: 'Your next evidence-grounded practice is ready.' },
    mastery: { retained: 0, independent: 0, learning: 0, needsReview: 0, total: 2 },
  }
}

beforeAll(async () => {
  await Promise.all([
    import(page('[learningVoidId]', 'index.vue')),
    import(page('[learningVoidId]', 'sessions', '[sessionId].vue')),
  ])
})

describe('selectWorkspaceStartSession', () => {
  it('picks the earliest scheduled lesson even when a later lesson is ready first', () => {
    const selected = selectWorkspaceStartSession([
      { _id: 'session_2', status: 'ready', scheduledStartAt: 2_000 },
      { _id: 'session_1', status: 'planned', scheduledStartAt: 1_000 },
    ], 'start_session')
    expect(selected?._id).toBe('session_1')
  })

  it('skips completed, missed, cancelled, and needs_reschedule earlier sessions', () => {
    const selected = selectWorkspaceStartSession([
      { _id: 'session_completed', status: 'completed', scheduledStartAt: 500 },
      { _id: 'session_missed', status: 'missed', scheduledStartAt: 600 },
      { _id: 'session_cancelled', status: 'cancelled', scheduledStartAt: 700 },
      { _id: 'session_reschedule', status: 'needs_reschedule', scheduledStartAt: 800 },
      { _id: 'session_active_later', status: 'ready', scheduledStartAt: 2_000 },
      { _id: 'session_active_earliest', status: 'planned', scheduledStartAt: 1_000 },
    ], 'start_session')
    expect(selected?._id).toBe('session_active_earliest')
  })

  it('prefers the earliest in-progress session when resuming', () => {
    const selected = selectWorkspaceStartSession([
      { _id: 'session_1', status: 'planned', scheduledStartAt: 1_000 },
      { _id: 'session_2', status: 'in_progress', scheduledStartAt: 2_000 },
    ], 'resume_session')
    expect(selected?._id).toBe('session_2')
  })
})

describe('Learn V2 workspace Start session selection', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    routeState.params = { learningVoidId: 'void_1', sessionId: 'session_1' }
    routeState.query = {}
    mission.value = null
    snapshot.value = baseSnapshot('start_session')
    candidateData.value = null
    candidatePending.value = false
  })

  it('targets lesson 1 and renders the existing preparing state when lesson 2 is ready first', async () => {
    mission.value = {
      learningVoid: { _id: 'void_1', status: 'scheduled' },
      plan: {
        sessions: [
          { _id: 'session_1', status: 'planned', scheduledStartAt: Date.now() - 1_000 },
          { _id: 'session_2', status: 'ready', scheduledStartAt: Date.now() + 3_600_000 },
        ],
      },
    }
    const WorkspacePage = await import(page('[learningVoidId]', 'index.vue'))
    const workspace = await mountSuspended(WorkspacePage.default)
    const push = vi.spyOn(workspace.vm.$router, 'push').mockResolvedValue(undefined)

    await workspace.get('[data-testid="learn-v2-workspace-continue"]').trigger('click')
    expect(push).toHaveBeenCalledWith('/app/learn/void_1/sessions/session_1')

    await workspace.get('[data-testid="learn-v2-workspace-next-action"]').trigger('click')
    expect(push).toHaveBeenLastCalledWith('/app/learn/void_1/sessions/session_1')
    workspace.unmount()

    routeState.params.sessionId = 'session_1'
    candidateData.value = {
      status: 'planned',
      studySessionId: 'session_1',
      sessionRevision: 1,
      scheduledStartAt: Date.now() - 1_000,
      scheduledEndAt: Date.now() + 1_800_000,
      timezone: 'UTC',
      objective: { title: 'Lesson 1', capability: 'Build equal groups', estimatedMinutes: 25 },
      plan: { recordRevision: 1 },
      blueprint: { recordRevision: 1 },
      content: null,
    }
    const SessionPage = await import(page('[learningVoidId]', 'sessions', '[sessionId].vue'))
    const sessionView = await mountSuspended(SessionPage.default, {
      global: { stubs: { LearnV2TodaySession: { template: '<div data-testid="stub-today-session" />' } } },
    })
    expect(sessionView.text()).toContain('This session is scheduled and its study material is still being prepared.')
    expect(sessionView.find('[data-testid="stub-today-session"]').exists()).toBe(false)
    sessionView.unmount()
  })

  it('opens lesson 1 directly when lesson 1 is ready', async () => {
    mission.value = {
      learningVoid: { _id: 'void_1', status: 'scheduled' },
      plan: {
        sessions: [
          { _id: 'session_1', status: 'ready', scheduledStartAt: Date.now() - 1_000 },
          { _id: 'session_2', status: 'ready', scheduledStartAt: Date.now() + 3_600_000 },
        ],
      },
    }
    const WorkspacePage = await import(page('[learningVoidId]', 'index.vue'))
    const workspace = await mountSuspended(WorkspacePage.default)
    const push = vi.spyOn(workspace.vm.$router, 'push').mockResolvedValue(undefined)

    await workspace.get('[data-testid="learn-v2-workspace-continue"]').trigger('click')
    expect(push).toHaveBeenCalledWith('/app/learn/void_1/sessions/session_1')
    workspace.unmount()

    routeState.params.sessionId = 'session_1'
    candidateData.value = {
      status: 'ready',
      studySessionId: 'session_1',
      sessionRevision: 2,
      scheduledStartAt: Date.now() - 1_000,
      scheduledEndAt: Date.now() + 1_800_000,
      timezone: 'UTC',
      objective: { title: 'Lesson 1', capability: 'Build equal groups', estimatedMinutes: 25 },
      plan: { recordRevision: 1 },
      blueprint: { recordRevision: 1 },
      content: { revision: 1 },
    }
    const SessionPage = await import(page('[learningVoidId]', 'sessions', '[sessionId].vue'))
    const sessionView = await mountSuspended(SessionPage.default, {
      global: { stubs: { LearnV2TodaySession: { template: '<div data-testid="stub-today-session" />' } } },
    })
    expect(sessionView.find('[data-testid="stub-today-session"]').exists()).toBe(true)
    expect(sessionView.text()).not.toContain('still being prepared')
    sessionView.unmount()
  })

  it('skips completed, missed, and cancelled earlier sessions to open the earliest active scheduled lesson', async () => {
    mission.value = {
      learningVoid: { _id: 'void_1', status: 'scheduled' },
      plan: {
        sessions: [
          { _id: 'session_completed', status: 'completed', scheduledStartAt: 1_000 },
          { _id: 'session_missed', status: 'missed', scheduledStartAt: 2_000 },
          { _id: 'session_cancelled', status: 'cancelled', scheduledStartAt: 3_000 },
          { _id: 'session_later_ready', status: 'ready', scheduledStartAt: 5_000 },
          { _id: 'session_earliest_active', status: 'planned', scheduledStartAt: 4_000 },
        ],
      },
    }
    const WorkspacePage = await import(page('[learningVoidId]', 'index.vue'))
    const workspace = await mountSuspended(WorkspacePage.default)
    const push = vi.spyOn(workspace.vm.$router, 'push').mockResolvedValue(undefined)

    await workspace.get('[data-testid="learn-v2-workspace-continue"]').trigger('click')
    expect(push).toHaveBeenCalledWith('/app/learn/void_1/sessions/session_earliest_active')
    workspace.unmount()
  })

  it('Bug 5: forwards teachingProjection and session status from getSessionCandidate to LearnV2TodaySession', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    candidateData.value = {
      status: 'ready',
      studySessionId: 'session_phase_d_1',
      sessionRevision: 1,
      scheduledStartAt: Date.now() - 1_000,
      scheduledEndAt: Date.now() + 3_600_000,
      timezone: 'UTC',
      objective: { title: 'Conservation of momentum', capability: 'Apply conservation of momentum', estimatedMinutes: 20 },
      plan: { recordRevision: 2 },
      blueprint: { recordRevision: 3 },
      content: { revision: 1 },
      teachingProjection: fixtures.today.beforeResponses,
    }
    const receivedProps: { candidate?: unknown, teachingProjection?: unknown } = {}
    const SessionPage = await import(page('[learningVoidId]', 'sessions', '[sessionId].vue'))
    const sessionView = await mountSuspended(SessionPage.default, {
      global: {
        stubs: {
          LearnV2TodaySession: {
            props: ['candidate', 'teachingProjection'],
            setup(props: { candidate: unknown, teachingProjection: unknown }) {
              receivedProps.candidate = props.candidate
              receivedProps.teachingProjection = props.teachingProjection
              return () => null
            },
            template: '<div data-testid="stub-today-session" />',
          },
        },
      },
    })
    expect(receivedProps.candidate).toMatchObject({
      studySessionId: 'session_phase_d_1',
      status: 'ready',
      sessionRevision: 1,
      contentRevision: 1,
    })
    expect(receivedProps.teachingProjection).toEqual(fixtures.today.beforeResponses)
    sessionView.unmount()
  })
})
