import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'

const capabilities = vi.hoisted(() => ({ responses: true }) as Record<string, boolean>)
vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  Object.assign(capabilities, actual.LEARN_MEASUREMENT_CAPABILITIES)
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: capabilities }
})

const denied = (reasonCode: string) => Object.assign(new Error('denied'), { data: { admission: { status: 'denied', reasonCode } } })
const pausedCopy = 'This is paused while you have a check open. Finish the check, then come back.'

const mission = ref<unknown>(null)
const readFailure = ref<{ reason: string, retryable: boolean, message: string | null } | null>(null)
const retryRead = vi.fn()
const dueItems = ref<unknown>(null)
const dueError = ref<Error | null>(null)

mockNuxtImport('useLearnV2Journey', () => () => ({ allowed: ref(true), checkingAccess: ref(false), mission, readFailure, retryRead, snapshot: ref(null), busy: ref(false), error: ref(null) }))
mockNuxtImport('useRoute', () => () => ({ params: { learningVoidId: 'void_1' }, query: {} }))
mockNuxtImport('useConvexMutation', () => () => ({ mutate: vi.fn() }))
mockNuxtImport('useConvexQuery', () => (reference: never) => getFunctionName(reference) === 'reviewItems:listDueWithContext'
  ? { data: dueItems, error: dueError }
  : { data: ref(null) })
mockNuxtImport('useOfflineAttempts', () => () => ({ queueReviewItemRating: vi.fn(), queueReviewSessionCompletion: vi.fn() }))
mockNuxtImport('useOfflineSync', () => () => ({ pendingCount: ref(0), isSyncing: ref(false) }))

const page = (...parts: string[]) => ['~', 'pages', 'app', 'learn', ...parts].join('/')

beforeAll(async () => {
  await Promise.all([
    import(page('[learningVoidId]', 'index.vue')),
    import(page('[learningVoidId]', 'calibration.vue')),
    import(page('review.vue')),
  ])
})

describe('Learn V2 workspace reads', () => {
  beforeEach(() => {
    mission.value = null
    readFailure.value = null
    retryRead.mockReset()
  })

  it('replaces the workspace loading message with the open-check pause and no retry', async () => {
    readFailure.value = { reason: 'test_open', retryable: false, message: pausedCopy }
    const Page = await import(page('[learningVoidId]', 'index.vue'))
    const wrapper = await mountSuspended(Page.default)
    expect(wrapper.get('[data-testid="learn-v2-workspace-read-paused"]').text()).toContain('Paused while your check is open')
    expect(wrapper.find('[data-testid="learn-v2-workspace-read-retry"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Loading learning workspace')
  })

  it('offers a retry on the workspace and returns to loading once it clears', async () => {
    readFailure.value = { reason: 'error', retryable: true, message: null }
    retryRead.mockImplementation(() => { readFailure.value = null })
    const Page = await import(page('[learningVoidId]', 'index.vue'))
    const wrapper = await mountSuspended(Page.default)
    expect(wrapper.get('[data-testid="learn-v2-workspace-read-error"]').text()).toContain('Couldn’t load this study link')
    await wrapper.get('[data-testid="learn-v2-workspace-read-retry"]').trigger('click')
    expect(retryRead).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(wrapper.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Loading learning workspace')
  })

  it('shows the unknown-disclosure copy on calibration instead of preparing forever', async () => {
    readFailure.value = { reason: 'disclosure_unknown', retryable: false, message: 'This isn’t available right now.' }
    const Page = await import(page('[learningVoidId]', 'calibration.vue'))
    const wrapper = await mountSuspended(Page.default)
    expect(wrapper.get('[data-testid="learn-v2-calibration-read-paused"]').text()).toContain('Can’t confirm your check status right now')
    expect(wrapper.text()).not.toContain('Preparing calibration')
  })
})

describe('Review reads with responses off', () => {
  beforeEach(() => {
    capabilities.responses = false
    dueItems.value = null
    dueError.value = null
  })
  afterEach(() => {
    capabilities.responses = true
  })

  it('matches dev: a stale SSR error never hides review items that arrive later', async () => {
    dueError.value = new Error('SSR query failed')
    const Page = await import(page('review.vue'))
    const wrapper = await mountSuspended(Page.default)
    expect(wrapper.text()).toContain('Loading review items')
    dueItems.value = [{ _id: 'item_1', prompt: 'What is inertia?', answer: 'Resistance to change in motion', courseId: 'c1', sectionId: 's1', courseTitle: 'Physics', sectionTitle: 'Motion', sectionOrder: 0, flagged: false }]
    await vi.waitFor(() => expect(wrapper.get('[data-testid="review-prompt"]').text()).toContain('What is inertia?'))
    expect(wrapper.find('[data-testid="review-read-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="review-read-paused"]').exists()).toBe(false)
  })

  it('keeps an active session through a denial-shaped error, as on dev', async () => {
    dueItems.value = [{ _id: 'item_1', prompt: 'What is inertia?', answer: 'Resistance to change in motion', courseId: 'c1', sectionId: 's1', courseTitle: 'Physics', sectionTitle: 'Motion', sectionOrder: 0, flagged: false }]
    const Page = await import(page('review.vue'))
    const wrapper = await mountSuspended(Page.default)
    await wrapper.get('[data-testid="reveal-button"]').trigger('click')
    dueError.value = denied('test_open')
    await nextTick()
    expect(wrapper.get('[data-testid="review-answer"]').text()).toContain('Resistance to change in motion')
    expect(wrapper.find('[data-testid="review-read-paused"]').exists()).toBe(false)
  })
})
