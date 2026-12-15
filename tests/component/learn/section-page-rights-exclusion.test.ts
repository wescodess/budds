import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import { flushPromises } from '@vue/test-utils'
import { resetTeachingReads, teachingClient, teachingRead } from '../support/teaching-reads'

const capabilityState = vi.hoisted(() => ({ responses: true }))

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...actual.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() { return capabilityState.responses },
    },
  }
})

const isOnline = ref(true)
const params = reactive({ courseId: 'course_1', sectionId: 'section_1' })
const completeSection = vi.fn()
const setOffline = vi.fn()
const cacheSectionContent = vi.fn()
const getCachedSection = vi.fn()
const removeCachedSection = vi.fn()
const forgetCachedCourse = vi.fn()
const fetchRawPayload = vi.hoisted(() => vi.fn())
const section = teachingRead('courseSections:get')
const course = teachingRead('courses:get')
const mounted: Array<{ unmount: () => void }> = []

mockNuxtImport('useConvex', () => () => teachingClient)
mockNuxtImport('$fetch', () => Object.assign(
  (request: Parameters<typeof $fetch>[0], options: Parameters<typeof $fetch>[1]) =>
    String(request).startsWith('/api/learn/section-cache-payload')
      ? fetchRawPayload(request, options).then((res: { _data: unknown }) => res._data)
      : globalThis.$fetch(request, options),
  {
    raw: (request: Parameters<typeof $fetch>[0], options: Parameters<typeof $fetch>[1]) =>
      String(request).startsWith('/api/learn/section-cache-payload')
        ? fetchRawPayload(request, options)
        : globalThis.$fetch.raw(request, options),
  },
))
mockNuxtImport('useRoute', () => () => ({ params }))
mockNuxtImport('useConvexQuery', () => () => ({ data: ref(null) }))
mockNuxtImport('useConvexMutation', () => (reference: never) => ({
  mutate: getFunctionName(reference) === 'courseSections:completeSection' ? completeSection : setOffline,
  isLoading: ref(false),
}))
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useOfflineCache', () => () => ({
  cacheSectionContent,
  getCachedSection,
  removeCachedSection,
  forgetCachedCourse,
}))
mockNuxtImport('useOfflineSync', () => () => ({ isSyncing: ref(false), pendingCount: ref(0) }))
mockNuxtImport('usePreFetchSection', () => () => ({ nextSectionReady: ref(false), isPreFetching: ref(false) }))
vi.mock('~/composables/useFolderPageContext', () => ({
  injectFolderContext: () => ({ folderId: computed(() => 'folder_1') }),
}))

const pagePath = ['~', 'pages', 'app', 'folders', '[id]', 'learn', '[courseId]', '[sectionId].vue'].join('/')

async function mountPage() {
  const Page = await import(pagePath)
  const wrapper = await mountSuspended(Page.default, { route: '/login' })
  mounted.push(wrapper)
  return wrapper
}

describe('section page rights-dependent offline exclusion', () => {
  beforeAll(async () => { await import(pagePath) })

  beforeEach(() => {
    capabilityState.responses = true
    resetTeachingReads()
    params.courseId = 'course_1'
    params.sectionId = 'section_1'
    isOnline.value = true
    course.data.value = { _id: 'course_1', title: 'Physics', totalSectionCount: 1 }
    section.data.value = {
      _id: 'section_1',
      courseId: 'course_1',
      title: 'Live forces',
      order: 0,
      status: 'ready',
      masteryLevel: 'new',
      contentBlocks: [{ type: 'text', content: 'Inertia', order: 0 }],
    }
    completeSection.mockReset().mockResolvedValue({
      practiceScore: 100,
      masteryLevel: 'learning',
      conceptsForReview: 0,
      feedbackText: '',
    })
    setOffline.mockReset().mockResolvedValue(undefined)
    cacheSectionContent.mockReset().mockResolvedValue(undefined)
    getCachedSection.mockReset().mockResolvedValue(null)
    removeCachedSection.mockReset().mockResolvedValue(undefined)
    forgetCachedCourse.mockReset().mockResolvedValue(undefined)
    fetchRawPayload.mockReset()
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  it.each([
    [
      'top-level rightsDependent: true',
      {
        _data: {
          sectionId: 'section_1',
          courseId: 'course_1',
          scope: { folderId: 'folder_1', kind: 'ordinary' as const },
          rightsDependent: true,
          title: 'OER Lesson',
          contentBlocks: [{ type: 'text' as const, content: 'OER excerpt', order: 0 }],
        },
        headers: new Headers({ 'Cache-Control': 'private, no-store' }),
      },
    ],
    [
      'scope.rightsDependent: true',
      {
        _data: {
          sectionId: 'section_1',
          courseId: 'course_1',
          scope: { folderId: 'folder_1', kind: 'ordinary' as const, rightsDependent: true },
          title: 'OER Scoped Lesson',
          contentBlocks: [{ type: 'text' as const, content: 'OER excerpt', order: 0 }],
        },
        headers: new Headers({ 'Cache-Control': 'private, no-store' }),
      },
    ],
    [
      'pilot scope',
      {
        _data: {
          sectionId: 'section_1',
          courseId: 'course_1',
          scope: { folderId: 'folder_1', kind: 'pilot' as const },
          title: 'Pilot Lesson',
          contentBlocks: [{ type: 'text' as const, content: 'Pilot content', order: 0 }],
        },
        headers: new Headers({ 'Cache-Control': 'private, no-store' }),
      },
    ],
    [
      'no-store without verified ordinary scope',
      {
        _data: {
          sectionId: 'section_1',
          courseId: 'course_1',
          title: 'Unscoped no-store Lesson',
          contentBlocks: [{ type: 'text' as const, content: 'Content', order: 0 }],
        },
        headers: new Headers({ 'Cache-Control': 'private, no-store' }),
      },
    ],
  ])('refuses IndexedDB caching and clears stale copy on %s', async (_label, rawResponse) => {
    fetchRawPayload.mockResolvedValue(rawResponse)
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="complete-section-button"]').trigger('click')
    await flushPromises()

    expect(fetchRawPayload).toHaveBeenCalledWith('/api/learn/section-cache-payload', {
      query: { sectionId: 'section_1', courseId: 'course_1', folderId: 'folder_1' },
    })
    expect(cacheSectionContent).not.toHaveBeenCalled()
    expect(setOffline).not.toHaveBeenCalled()
    expect(removeCachedSection).toHaveBeenCalledWith('section_1', [])
  })

  it('forwards incoming payload audio URLs on rights-dependent exclusion and removes both stored audio A and incoming audio B', async () => {
    const audioUrlA = 'https://audio.test/page-stored-a.wav'
    const audioUrlB = 'https://audio.test/page-incoming-b.wav'
    const originalIndexedDB = globalThis.indexedDB
    const originalFetch = globalThis.fetch
    const {
      clearOfflineData,
      useOfflineCache: useRealOfflineCache,
    } = await vi.importActual<typeof import('~/composables/useOfflineCache')>('~/composables/useOfflineCache')
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(`bytes:${url}`, { status: 200 })))
    await clearOfflineData()
    try {
      const realCache = useRealOfflineCache()
      await realCache.cacheSectionContent(
        'section_seed_b',
        'course_seed',
        'Seed B',
        [{ type: 'audio', order: 0, audioUrls: [audioUrlB] }],
        [audioUrlB],
        { folderId: 'folder_1', kind: 'ordinary' },
      )
      await realCache.cacheSectionContent(
        'section_1',
        'course_1',
        'Ordinary lesson A',
        [{ type: 'audio', order: 0, audioUrls: [audioUrlA] }],
        [audioUrlA],
        { folderId: 'folder_1', kind: 'ordinary' },
      )
      expect(await realCache.getCachedSection('section_1')).not.toBeNull()
      expect(await realCache.getAudioFromCache(audioUrlA)).toBeDefined()
      expect(await realCache.getAudioFromCache(audioUrlB)).toBeDefined()

      removeCachedSection.mockImplementation((id: string, urls?: string[]) =>
        realCache.removeCachedSection(id, urls))

      fetchRawPayload.mockResolvedValue({
        _data: {
          sectionId: 'section_1',
          courseId: 'course_1',
          scope: { folderId: 'folder_1', kind: 'ordinary' as const },
          rightsDependent: true,
          title: 'Rights-dependent replacement B',
          contentBlocks: [{ type: 'audio' as const, order: 0, audioUrls: [audioUrlB] }],
        },
        headers: new Headers({ 'Cache-Control': 'private, no-store' }),
      })

      const wrapper = await mountPage()
      await wrapper.get('[data-testid="complete-section-button"]').trigger('click')
      await flushPromises()

      expect(cacheSectionContent).not.toHaveBeenCalled()
      expect(setOffline).not.toHaveBeenCalled()
      expect(removeCachedSection).toHaveBeenCalledWith('section_1', [audioUrlB])
      expect(await realCache.getCachedSection('section_1')).toBeNull()
      expect(await realCache.getAudioFromCache(audioUrlA)).toBeUndefined()
      expect(await realCache.getAudioFromCache(audioUrlB)).toBeUndefined()
    } finally {
      await clearOfflineData()
      vi.stubGlobal('indexedDB', originalIndexedDB)
      vi.stubGlobal('fetch', originalFetch)
    }
  })

  it('allows encrypted IndexedDB caching for verified ordinary non-rights-dependent folder sections even when HTTP response carries private, no-store', async () => {
    fetchRawPayload.mockResolvedValue({
      _data: {
        sectionId: 'section_1',
        courseId: 'course_1',
        scope: { folderId: 'folder_1', kind: 'ordinary' as const },
        title: 'Ordinary Lesson',
        contentBlocks: [{ type: 'text' as const, content: 'User folder notes', order: 0 }],
      },
      headers: new Headers({ 'Cache-Control': 'private, no-store' }),
    })
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="complete-section-button"]').trigger('click')
    await flushPromises()

    expect(removeCachedSection).not.toHaveBeenCalled()
    expect(cacheSectionContent).toHaveBeenCalledWith(
      'section_1',
      'course_1',
      'Ordinary Lesson',
      [{ type: 'text', content: 'User folder notes', order: 0 }],
      [],
      { folderId: 'folder_1', kind: 'ordinary' },
    )
    expect(setOffline).toHaveBeenCalledWith({ sectionId: 'section_1', offlineAvailable: true })
  })

  it.each([
    [
      'flat 403 pilot_space_generation_off denial',
      Object.assign(new Error('Content is unavailable.'), {
        statusCode: 403,
        data: { code: 'pilot_space_generation_off' },
      }),
    ],
    [
      'H3-wrapped 403 pilot_space_generation_off denial',
      Object.assign(new Error('HTTP 403'), {
        statusCode: 403,
        data: { statusCode: 403, message: 'Content is unavailable.', data: { code: 'pilot_space_generation_off' } },
      }),
    ],
    [
      '403 learn_teaching_unavailable denial',
      Object.assign(new Error('Content is unavailable.'), {
        statusCode: 403,
        data: { code: 'learn_teaching_unavailable' },
      }),
    ],
    [
      '401 unauthorized denial',
      Object.assign(new Error('Unauthorized'), {
        statusCode: 401,
      }),
    ],
  ])('purges cached section and course on explicit route denial (%s)', async (_label, denialError) => {
    fetchRawPayload.mockRejectedValue(denialError)
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="complete-section-button"]').trigger('click')
    await flushPromises()

    expect(cacheSectionContent).not.toHaveBeenCalled()
    expect(setOffline).not.toHaveBeenCalled()
    expect(forgetCachedCourse).toHaveBeenCalledWith('course_1')
    expect(removeCachedSection).toHaveBeenCalledWith('section_1')
    expect(wrapper.find('[data-testid="section-page-read-retry"]').exists()).toBe(true)

    // Going offline after explicit denial must not re-hydrate a cached copy.
    isOnline.value = false
    section.data.value = null
    await nextTick()
    await flushPromises()
    expect(getCachedSection).not.toHaveBeenCalled()
  })

  it.each([
    ['network error without statusCode', new Error('Failed to fetch')],
    ['statusCode 0 transport abort', Object.assign(new Error('Network aborted'), { statusCode: 0 })],
    ['transient 503 server error', Object.assign(new Error('Service Unavailable'), { statusCode: 503, data: { code: 'upstream_unavailable' } })],
  ])('preserves previously cached ordinary section on genuine transport failure (%s)', async (_label, transportError) => {
    fetchRawPayload.mockRejectedValue(transportError)
    const wrapper = await mountPage()
    await wrapper.get('[data-testid="complete-section-button"]').trigger('click')
    await flushPromises()

    expect(cacheSectionContent).not.toHaveBeenCalled()
    expect(setOffline).not.toHaveBeenCalled()
    expect(forgetCachedCourse).not.toHaveBeenCalled()
    expect(removeCachedSection).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="section-page-read-error"]').exists()).toBe(false)
  })
})
