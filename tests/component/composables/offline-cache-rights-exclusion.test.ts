import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import {
  clearOfflineData,
  hasNoStoreCacheControl,
  isRightsDependentSectionScope,
  useOfflineCache,
} from '~/composables/useOfflineCache'
import type { CachedSection } from '~/composables/useOfflineCache'
import { encryptOfflineJson } from '~~/shared/offline-data-encryption'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})

const baseSection: CachedSection = {
  sectionId: 's1',
  courseId: 'c1',
  scope: { folderId: 'f1', kind: 'ordinary' },
  title: 'Ordinary lesson',
  contentBlocks: [{ type: 'text', content: 'Ordinary folder teaching', order: 0 }],
  cachedAt: 1,
}

async function seedRawEncryptedSection(record: CachedSection) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('budds-offline', 3)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    const keyTx = db.transaction('cryptoKeys', 'readonly')
    const keyRow = await new Promise<{ name: string, key: CryptoKey }>((resolve, reject) => {
      const req = keyTx.objectStore('cryptoKeys').get('primary')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const payload = await encryptOfflineJson(record, keyRow.key)
    const writeTx = db.transaction('sections', 'readwrite')
    writeTx.objectStore('sections').put({
      sectionId: record.sectionId,
      courseId: record.courseId,
      cachedAt: record.cachedAt,
      payload,
    })
    await new Promise<void>((resolve, reject) => {
      writeTx.oncomplete = () => resolve()
      writeTx.onerror = () => reject(writeTx.error)
      writeTx.onabort = () => reject(writeTx.error)
    })
  } finally {
    db.close()
  }
}

describe('useOfflineCache rights-dependent IndexedDB and CacheStorage exclusion', () => {
  const deleteCache = vi.fn(async () => true)

  beforeEach(async () => {
    deleteCache.mockReset().mockResolvedValue(true)
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('caches', { delete: deleteCache })
    await clearOfflineData()
    deleteCache.mockClear()
  })

  afterEach(async () => {
    await clearOfflineData()
    vi.unstubAllGlobals()
  })

  it('classifies Cache-Control no-store directives and rights-dependent section scopes accurately', () => {
    expect(hasNoStoreCacheControl('no-store')).toBe(true)
    expect(hasNoStoreCacheControl('private, no-store')).toBe(true)
    expect(hasNoStoreCacheControl('PRIVATE, NO-STORE, max-age=0')).toBe(true)
    expect(hasNoStoreCacheControl('max-age=60, must-revalidate')).toBe(false)
    expect(hasNoStoreCacheControl('no-store-extended')).toBe(false)
    expect(hasNoStoreCacheControl(null)).toBe(false)
    expect(hasNoStoreCacheControl(undefined)).toBe(false)

    expect(isRightsDependentSectionScope({ folderId: 'f1', kind: 'ordinary' }, false)).toBe(false)
    expect(isRightsDependentSectionScope({ folderId: 'f1', kind: 'ordinary' }, true)).toBe(true)
    expect(isRightsDependentSectionScope({ folderId: 'f1', kind: 'ordinary', rightsDependent: true })).toBe(true)
    expect(isRightsDependentSectionScope({ folderId: 'pilot', kind: 'pilot' })).toBe(true)
    expect(isRightsDependentSectionScope(undefined, true)).toBe(true)
    expect(isRightsDependentSectionScope(undefined, false)).toBe(false)
  })

  it('refuses rightsDependent payloads in cacheSectionContent and purges any previously cached section and audio', async () => {
    const audioUrl = 'https://audio.test/ordinary-lesson.wav'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ordinary audio bytes', {
      status: 200,
      headers: { 'Cache-Control': 'private, max-age=300' },
    })))

    const cache = useOfflineCache()
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      baseSection.title,
      baseSection.contentBlocks,
      [audioUrl],
      baseSection.scope,
    )
    expect(await cache.getCachedSection('s1')).toMatchObject({ title: 'Ordinary lesson' })
    expect(await cache.getAudioFromCache(audioUrl)).toBeDefined()

    // Re-caching the same section with rightsDependent: true must refuse storage AND purge the stale copy.
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      'Withdrawn-eligible OER lesson',
      baseSection.contentBlocks,
      [audioUrl],
      baseSection.scope,
      { rightsDependent: true },
    )
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrl)).toBeUndefined()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)
  })

  it('refuses scope.rightsDependent: true and no-store non-ordinary payloads in cacheSectionContent', async () => {
    const cache = useOfflineCache()
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      baseSection.title,
      baseSection.contentBlocks,
      [],
      baseSection.scope,
    )
    expect(await cache.getCachedSection('s1')).not.toBeNull()

    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      'OER scope lesson',
      baseSection.contentBlocks,
      [],
      { folderId: 'f1', kind: 'ordinary', rightsDependent: true },
    )
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)

    // Pilot or unscoped payload with Cache-Control: private, no-store is also refused and deleted.
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      baseSection.title,
      baseSection.contentBlocks,
      [],
      baseSection.scope,
    )
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      'Pilot no-store lesson',
      baseSection.contentBlocks,
      [],
      { folderId: 'pilot', kind: 'pilot' },
      { cacheControl: 'private, no-store' },
    )
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)
  })

  it('refuses and deletes an already-stored IndexedDB record (and its stored audio) that carries rightsDependent: true', async () => {
    const audioUrl = 'https://audio.test/seeded-rights.wav'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('seeded audio bytes', { status: 200 })))
    const cache = useOfflineCache()
    // Seed key store and audio entry via an ordinary section first.
    await cache.cacheSectionContent('s_seed', 'c_seed', 'Seed', baseSection.contentBlocks, [audioUrl], baseSection.scope)
    expect(await cache.getAudioFromCache(audioUrl)).toBeDefined()

    await seedRawEncryptedSection({
      ...baseSection,
      sectionId: 's_rights',
      rightsDependent: true,
      contentBlocks: [{ type: 'audio', order: 0, audioUrls: [audioUrl] }],
    })
    await seedRawEncryptedSection({
      ...baseSection,
      sectionId: 's_scope_rights',
      scope: { folderId: 'f1', kind: 'ordinary', rightsDependent: true },
    })

    expect(await cache.getCachedSection('s_rights')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrl)).toBeUndefined()
    expect(await cache.getCachedSection('s_scope_rights')).toBeNull()
    const status = await cache.checkCacheStatus(['s_rights', 's_scope_rights', 's_seed'])
    expect(status.get('s_rights')).toBe(false)
    expect(status.get('s_scope_rights')).toBe(false)
    expect(status.get('s_seed')).toBe(true)
  })

  it('deletes a pilot cached copy if live replay authority marks it rightsDependent: true', async () => {
    const authorize = vi.fn().mockResolvedValue({
      sectionId: 's1',
      courseId: 'c1',
      scope: { folderId: 'pilot', kind: 'pilot' as const },
      rightsDependent: true,
      title: 'Ordinary lesson',
      contentBlocks: baseSection.contentBlocks,
    })
    const cache = useOfflineCache(authorize)
    await cache.cacheSectionContent(
      baseSection.sectionId,
      baseSection.courseId,
      baseSection.title,
      baseSection.contentBlocks,
      [],
      { folderId: 'pilot', kind: 'pilot' },
    )

    expect(await cache.getCachedSection('s1', { folderId: 'pilot', courseId: 'c1' })).toBeNull()
    expect(authorize).toHaveBeenCalledOnce()
    const status = await cache.checkCacheStatus(['s1'])
    expect(status.get('s1')).toBe(false)
  })

  it('excludes no-store audio responses from IndexedDB AUDIO_STORE and deletes stale cached audio', async () => {
    const audioUrl = 'https://audio.test/rights-governed.wav'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('initial audio', { status: 200 }))
      .mockResolvedValueOnce(new Response('no-store audio', {
        status: 200,
        headers: { 'Cache-Control': 'private, no-store, max-age=0' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const cache = useOfflineCache()
    await cache.cacheSectionContent('s1', 'c1', 'Title', baseSection.contentBlocks, [audioUrl], baseSection.scope)
    expect(await cache.getAudioFromCache(audioUrl)).toBeDefined()

    // Once audio returns Cache-Control: private, no-store, it must be purged and not re-cached.
    await cache.cacheSectionContent('s1', 'c1', 'Title', baseSection.contentBlocks, [audioUrl], baseSection.scope)
    expect(await cache.getAudioFromCache(audioUrl)).toBeUndefined()
  })

  it('purges previously cached audio when a refresh responds 403 with Cache-Control: private, no-store', async () => {
    const audioUrl = 'https://audio.test/revoked-403.wav'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('ordinary cached audio', {
        status: 200,
        headers: { 'Cache-Control': 'private, max-age=300' },
      }))
      .mockResolvedValueOnce(new Response('Forbidden', {
        status: 403,
        headers: { 'Cache-Control': 'private, no-store' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const cache = useOfflineCache()
    const blocks: CachedSection['contentBlocks'] = [{ type: 'audio', order: 0, audioUrls: [audioUrl] }]
    await cache.cacheSectionContent('s1', 'c1', 'Title', blocks, [audioUrl], baseSection.scope)
    expect(await cache.getAudioFromCache(audioUrl)).toBeDefined()

    // A non-OK 403 carrying Cache-Control: private, no-store must still purge stale encrypted audio.
    await cache.cacheSectionContent('s1', 'c1', 'Title', blocks, [audioUrl], baseSection.scope)
    expect(await cache.getAudioFromCache(audioUrl)).toBeUndefined()
  })

  it('deletes both section and previously stored audio when removeCachedSection is called without audio URLs', async () => {
    const audioUrlA = 'https://audio.test/stored-a.wav'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('audio A bytes', { status: 200 })))

    const cache = useOfflineCache()
    const blocksWithAudioA: CachedSection['contentBlocks'] = [
      { type: 'audio', order: 0, audioUrls: [audioUrlA] },
    ]
    await cache.cacheSectionContent('s1', 'c1', 'Ordinary lesson', blocksWithAudioA, [audioUrlA], baseSection.scope)
    expect(await cache.getCachedSection('s1')).not.toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeDefined()

    await cache.removeCachedSection('s1')
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeUndefined()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)
  })

  it('deletes section, previously stored audio A, and caller-supplied incoming audio B via removeCachedSection', async () => {
    const audioUrlA = 'https://audio.test/remove-stored-a.wav'
    const audioUrlB = 'https://audio.test/remove-incoming-b.wav'
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(`bytes:${url}`, { status: 200 })))

    const cache = useOfflineCache()
    await cache.cacheSectionContent(
      's_seed_b',
      'c_seed',
      'Seed B',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlB] }],
      [audioUrlB],
      baseSection.scope,
    )
    await cache.cacheSectionContent(
      's1',
      'c1',
      'Ordinary lesson',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlA] }],
      [audioUrlA],
      baseSection.scope,
    )
    expect(await cache.getCachedSection('s1')).not.toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeDefined()
    expect(await cache.getAudioFromCache(audioUrlB)).toBeDefined()

    await cache.removeCachedSection('s1', [audioUrlB])
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeUndefined()
    expect(await cache.getAudioFromCache(audioUrlB)).toBeUndefined()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)
  })

  it('deletes section, previously stored audio URL A, and incoming audio URL B on rightsDependent exclusion', async () => {
    const audioUrlA = 'https://audio.test/stored-a.wav'
    const audioUrlB = 'https://audio.test/incoming-b.wav'
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(`bytes:${url}`, { status: 200 })))

    const cache = useOfflineCache()
    // Seed both audio URL A (attached to s1) and audio URL B (already in AUDIO_STORE).
    await cache.cacheSectionContent(
      's_seed_b',
      'c_seed',
      'Seed B',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlB] }],
      [audioUrlB],
      baseSection.scope,
    )
    await cache.cacheSectionContent(
      's1',
      'c1',
      'Ordinary lesson',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlA] }],
      [audioUrlA],
      baseSection.scope,
    )
    expect(await cache.getAudioFromCache(audioUrlA)).toBeDefined()
    expect(await cache.getAudioFromCache(audioUrlB)).toBeDefined()

    // Incoming rightsDependent payload lists only audio URL B; both stored A and incoming B must be purged.
    await cache.cacheSectionContent(
      's1',
      'c1',
      'Rights-dependent lesson',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlB] }],
      [audioUrlB],
      baseSection.scope,
      { rightsDependent: true },
    )
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeUndefined()
    expect(await cache.getAudioFromCache(audioUrlB)).toBeUndefined()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)

    // Also verify when incoming rightsDependent payload passes empty audioUrls [].
    await cache.cacheSectionContent(
      's1',
      'c1',
      'Ordinary lesson again',
      [{ type: 'audio', order: 0, audioUrls: [audioUrlA] }],
      [audioUrlA],
      baseSection.scope,
    )
    expect(await cache.getAudioFromCache(audioUrlA)).toBeDefined()

    await cache.cacheSectionContent(
      's1',
      'c1',
      'Rights-dependent empty audio',
      [{ type: 'text', content: 'No audio in new payload', order: 0 }],
      [],
      baseSection.scope,
      { rightsDependent: true },
    )
    expect(await cache.getCachedSection('s1')).toBeNull()
    expect(await cache.getAudioFromCache(audioUrlA)).toBeUndefined()
    expect(cache.cacheStatus.value.get('s1')).toBe(false)
  })

  it('drops an in-flight audio download that resolves after section-level exclusion', async () => {
    const audioUrl = 'https://audio.test/in-flight-section.wav'
    const download = Promise.withResolvers<Response>()
    const fetchMock = vi.fn().mockReturnValue(download.promise)
    vi.stubGlobal('fetch', fetchMock)

    const writer = useOfflineCache()
    const blocks: CachedSection['contentBlocks'] = [{ type: 'audio', order: 0, audioUrls: [audioUrl] }]
    const write = writer.cacheSectionContent('s1', 'c1', 'Ordinary lesson', blocks, [audioUrl], baseSection.scope)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    await useOfflineCache().removeCachedSection('s1')
    download.resolve(new Response('late audio bytes', { status: 200 }))
    await write

    expect(await writer.getCachedSection('s1')).toBeNull()
    expect(await writer.getAudioFromCache(audioUrl)).toBeUndefined()
    expect(writer.cacheStatus.value.get('s1')).not.toBe(true)
  })

  it('clearOfflineData deletes legacy audio cache plus both budds-learn-sections-v1 and budds-learn-sections-v2', async () => {
    await clearOfflineData()
    expect(deleteCache).toHaveBeenCalledWith('budds-learn-audio-v1')
    expect(deleteCache).toHaveBeenCalledWith('budds-learn-sections-v1')
    expect(deleteCache).toHaveBeenCalledWith('budds-learn-sections-v2')
  })
})
