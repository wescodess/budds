import { ref } from 'vue'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import {
  decryptOfflineBytes,
  decryptOfflineJson,
  encryptOfflineBytes,
  encryptOfflineJson,
  generateOfflineDataKey,
} from '~~/shared/offline-data-encryption'
import type { EncryptedOfflinePayload } from '~~/shared/offline-data-encryption'

const DB_NAME = 'budds-offline'
const DB_VERSION = 3
const SECTION_STORE = 'sections'
const ATTEMPTS_STORE = 'offlineAttempts'
const AUDIO_STORE = 'audio'
const KEY_STORE = 'cryptoKeys'
const LEGACY_AUDIO_CACHE_NAME = 'budds-learn-audio-v1'
const LEGACY_SECTION_CACHE_NAME = 'budds-learn-sections-v1'
const SECTION_CACHE_NAME = 'budds-learn-sections-v2'
const MAX_CACHED_SECTIONS = 20
const PRIMARY_KEY = 'primary'

export interface CachedSectionScope {
  folderId: string
  kind: 'ordinary' | 'pilot'
  rightsDependent?: boolean
}

export interface CacheSectionOptions {
  rightsDependent?: boolean
  cacheControl?: string | null
}

export function hasNoStoreCacheControl(cacheControl: string | null | undefined): boolean {
  if (typeof cacheControl !== 'string' || cacheControl.length === 0) return false
  return cacheControl
    .split(',')
    .some(directive => directive.trim().toLowerCase().split('=')[0]?.trim() === 'no-store')
}

export function isRightsDependentSectionScope(
  scope?: CachedSectionScope | null,
  rightsDependent?: boolean,
): boolean {
  return rightsDependent === true || scope?.rightsDependent === true || scope?.kind === 'pilot'
}

export interface CachedSection {
  sectionId: string
  courseId: string
  scope?: CachedSectionScope
  rightsDependent?: boolean
  title: string
  contentBlocks: Array<{
    type: 'text' | 'quiz' | 'flashcard' | 'audio'
    entityId?: string
    content?: string
    order: number
    quizData?: {
      questions: Array<{
        question: string
        type: string
        options?: string[]
        correctAnswer: string
        explanation?: string
        order: number
      }>
    }
    flashcardData?: { cards: Array<{ term: string; definition: string }> }
    audioUrls?: string[]
  }>
  cachedAt: number
}

export interface OfflineAttempt {
  id?: number
  type: 'quiz-retake' | 'flashcard-practice' | 'section-review' | 'review-item-rating' | 'review-session-completion'
  sectionId?: string
  courseId?: string
  idempotencyKey?: string
  timestamp: number
  data: {
    practiceScore?: number
    quizCorrect?: number
    quizTotal?: number
    reviewItemId?: string
    quality?: number
    itemsReviewed?: number
    itemsCorrect?: number
    durationMs?: number
    mode?: 'full' | 'quick'
  }
  synced: boolean
  syncAttempts?: number
}

interface EncryptedSectionRecord {
  sectionId: string
  courseId: string
  cachedAt: number
  payload: EncryptedOfflinePayload
}

interface EncryptedAttemptRecord {
  id?: number
  sectionId?: string
  idempotencyKey?: string
  timestamp: number
  synced: boolean
  syncAttempts?: number
  payload: EncryptedOfflinePayload
}

interface EncryptedAudioRecord {
  url: string
  cachedAt: number
  status: number
  statusText: string
  headers: Array<[string, string]>
  payload: EncryptedOfflinePayload
}

let keyPromise: Promise<CryptoKey> | null = null
let migrationPromise: Promise<void> | null = null
// Shared across callers so a late cache operation cannot undo a revocation.
let cacheRevision = 0
let clearRevision = 0
const courseRevisions = new Map<string, number>()
const sectionRevisions = new Map<string, number>()
const revokedCourses = new Set<string>()
const courseDeletions = new Map<string, Promise<string[]>>()
const sectionDeletions = new Map<string, Promise<void>>()

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

async function loadOrCreateKey(db: IDBDatabase): Promise<CryptoKey> {
  const readTx = db.transaction(KEY_STORE, 'readonly')
  const existing = await requestResult(readTx.objectStore(KEY_STORE).get(PRIMARY_KEY)) as
    | { name: string; key: CryptoKey }
    | undefined
  await transactionDone(readTx)
  if (existing?.key) return existing.key

  const key = await generateOfflineDataKey()
  const writeTx = db.transaction(KEY_STORE, 'readwrite')
  writeTx.objectStore(KEY_STORE).put({ name: PRIMARY_KEY, key })
  await transactionDone(writeTx)
  return key
}

async function migrateLegacyRecords(db: IDBDatabase, key: CryptoKey): Promise<void> {
  const readTx = db.transaction([SECTION_STORE, ATTEMPTS_STORE], 'readonly')
  const [sections, attempts] = await Promise.all([
    requestResult(readTx.objectStore(SECTION_STORE).getAll()),
    requestResult(readTx.objectStore(ATTEMPTS_STORE).getAll()),
  ])
  await transactionDone(readTx)

  const legacySections = (sections as Array<CachedSection | EncryptedSectionRecord>)
    .filter((row): row is CachedSection => !('payload' in row))
  const legacyAttempts = (attempts as Array<OfflineAttempt | EncryptedAttemptRecord>)
    .filter((row): row is OfflineAttempt => !('payload' in row))
  if (legacySections.length > 0 || legacyAttempts.length > 0) {
    const excludedLegacySectionIds: string[] = []
    const eligibleLegacySections: CachedSection[] = []
    for (const row of legacySections) {
      if (row.rightsDependent === true || row.scope?.rightsDependent === true) {
        excludedLegacySectionIds.push(row.sectionId)
      } else {
        eligibleLegacySections.push(row)
      }
    }
    const encryptedSections = await Promise.all(eligibleLegacySections.map(async row => ({
      sectionId: row.sectionId,
      courseId: row.courseId,
      cachedAt: row.cachedAt,
      payload: await encryptOfflineJson(row, key),
    })))
    const encryptedAttempts = await Promise.all(legacyAttempts.map(async row => ({
      id: row.id,
      sectionId: row.sectionId,
      idempotencyKey: row.idempotencyKey,
      timestamp: row.timestamp,
      synced: row.synced,
      syncAttempts: row.syncAttempts,
      payload: await encryptOfflineJson(row, key),
    })))
    const writeTx = db.transaction([SECTION_STORE, ATTEMPTS_STORE], 'readwrite')
    for (const sectionId of excludedLegacySectionIds) writeTx.objectStore(SECTION_STORE).delete(sectionId)
    for (const row of encryptedSections) writeTx.objectStore(SECTION_STORE).put(row)
    for (const row of encryptedAttempts) writeTx.objectStore(ATTEMPTS_STORE).put(row)
    await transactionDone(writeTx)
  }

  if ('caches' in globalThis) {
    await Promise.all([
      caches.delete(LEGACY_AUDIO_CACHE_NAME),
      caches.delete(LEGACY_SECTION_CACHE_NAME),
    ])
  }
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(SECTION_STORE)) {
        db.createObjectStore(SECTION_STORE, { keyPath: 'sectionId' })
      }
      const attempts = db.objectStoreNames.contains(ATTEMPTS_STORE)
        ? request.transaction!.objectStore(ATTEMPTS_STORE)
        : db.createObjectStore(ATTEMPTS_STORE, { keyPath: 'id', autoIncrement: true })
      if (!attempts.indexNames.contains('by_synced')) attempts.createIndex('by_synced', 'synced', { unique: false })
      if (!attempts.indexNames.contains('by_sectionId')) attempts.createIndex('by_sectionId', 'sectionId', { unique: false })
      if (!attempts.indexNames.contains('by_idempotencyKey')) {
        attempts.createIndex('by_idempotencyKey', 'idempotencyKey', { unique: false })
      }
      if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE, { keyPath: 'url' })
      if (!db.objectStoreNames.contains(KEY_STORE)) db.createObjectStore(KEY_STORE, { keyPath: 'name' })
    }
    request.onsuccess = async () => {
      const db = request.result
      try {
        keyPromise ??= loadOrCreateKey(db)
        const key = await keyPromise
        migrationPromise ??= migrateLegacyRecords(db, key)
        await migrationPromise
        resolve(db)
      }
      catch (error) {
        db.close()
        reject(error)
      }
    }
    request.onerror = () => reject(request.error)
  })
}

async function offlineKey(): Promise<CryptoKey> {
  if (keyPromise) return await keyPromise
  const db = await openDB()
  db.close()
  return await keyPromise!
}

async function storeSection(data: CachedSection, current: () => boolean): Promise<void> {
  const payload = await encryptOfflineJson(data, await offlineKey())
  if (!current()) return
  const db = await openDB()
  if (!current()) { db.close(); return }
  const tx = db.transaction(SECTION_STORE, 'readwrite')
  const store = tx.objectStore(SECTION_STORE)
  store.put({ sectionId: data.sectionId, courseId: data.courseId, cachedAt: data.cachedAt, payload })
  const all = await requestResult(store.getAll()) as EncryptedSectionRecord[]
  if (all.length > MAX_CACHED_SECTIONS) {
    all.sort((a, b) => a.cachedAt - b.cachedAt)
    for (const entry of all.slice(0, all.length - MAX_CACHED_SECTIONS)) store.delete(entry.sectionId)
  }
  await transactionDone(tx)
  db.close()
}

async function getSection(sectionId: string): Promise<CachedSection | null> {
  const revision = cacheRevision
  const cleared = clearRevision
  const sectionDeletion = sectionDeletions.get(sectionId)
  if (sectionDeletion) await sectionDeletion
  const db = await openDB()
  const tx = db.transaction(SECTION_STORE, 'readonly')
  const record = await requestResult(tx.objectStore(SECTION_STORE).get(sectionId)) as EncryptedSectionRecord | undefined
  await transactionDone(tx)
  db.close()
  if (!record) return null
  const data = await decryptOfflineJson<CachedSection>(record.payload, await offlineKey())
  if (
    cleared !== clearRevision
    || revokedCourses.has(data.courseId)
    || (courseRevisions.get(data.courseId) ?? 0) > revision
    || (sectionRevisions.get(sectionId) ?? 0) > revision
  ) return null
  return data
}

async function deleteSectionWithStoredAudio(sectionId: string, incomingAudioUrls: string[] = []): Promise<void> {
  const db = await openDB()
  try {
    const readTx = db.transaction(SECTION_STORE, 'readonly')
    const record = await requestResult(readTx.objectStore(SECTION_STORE).get(sectionId)) as EncryptedSectionRecord | undefined
    await transactionDone(readTx)

    const audioUrls = new Set(incomingAudioUrls.filter(Boolean))
    if (record) {
      try {
        const stored = await decryptOfflineJson<CachedSection>(record.payload, await offlineKey())
        for (const block of stored.contentBlocks) {
          for (const url of block.audioUrls ?? []) {
            if (url) audioUrls.add(url)
          }
        }
      }
      catch {
        // Still remove the section record and caller-supplied audio URLs even if decryption fails.
      }
    }

    const stores = audioUrls.size > 0 ? [SECTION_STORE, AUDIO_STORE] : [SECTION_STORE]
    const writeTx = db.transaction(stores, 'readwrite')
    writeTx.objectStore(SECTION_STORE).delete(sectionId)
    if (audioUrls.size > 0) {
      const audioStore = writeTx.objectStore(AUDIO_STORE)
      for (const url of audioUrls) audioStore.delete(url)
    }
    await transactionDone(writeTx)
  }
  finally {
    db.close()
  }
}

async function excludeOrRemoveSection(sectionId: string, incomingAudioUrls: string[] = []): Promise<void> {
  sectionRevisions.set(sectionId, ++cacheRevision)
  const previous = sectionDeletions.get(sectionId)
  const deletion = previous
    ? previous.catch(() => {}).then(() => deleteSectionWithStoredAudio(sectionId, incomingAudioUrls))
    : deleteSectionWithStoredAudio(sectionId, incomingAudioUrls)
  sectionDeletions.set(sectionId, deletion)
  try {
    await deletion
  }
  finally {
    if (sectionDeletions.get(sectionId) === deletion) sectionDeletions.delete(sectionId)
  }
}

async function deleteCourseSections(courseId: string): Promise<string[]> {
  const db = await openDB()
  const readTx = db.transaction(SECTION_STORE, 'readonly')
  const records = (await requestResult(readTx.objectStore(SECTION_STORE).getAll()) as EncryptedSectionRecord[]).filter(row => row.courseId === courseId)
  await transactionDone(readTx)
  if (records.length === 0) { db.close(); return [] }
  const key = await offlineKey()
  const audioUrls = (await Promise.all(records.map(async (row) => {
    try { return (await decryptOfflineJson<CachedSection>(row.payload, key)).contentBlocks.flatMap(block => block.audioUrls ?? []) }
    catch { return [] }
  }))).flat()
  const writeTx = db.transaction([SECTION_STORE, AUDIO_STORE], 'readwrite')
  for (const row of records) writeTx.objectStore(SECTION_STORE).delete(row.sectionId)
  for (const url of audioUrls) writeTx.objectStore(AUDIO_STORE).delete(url)
  await transactionDone(writeTx)
  db.close()
  return records.map(row => row.sectionId)
}

async function cacheAudioUrls(urls: string[], current: () => boolean): Promise<void> {
  if (urls.length === 0 || !current()) return
  const key = await offlineKey()
  const excludedAudioUrls: string[] = []
  const records = await Promise.all(urls.map(async (url): Promise<EncryptedAudioRecord | null> => {
    try {
      const response = await fetch(url)
      if (hasNoStoreCacheControl(response.headers?.get?.('cache-control'))) {
        excludedAudioUrls.push(url)
        return null
      }
      if (!response.ok) return null
      const bytes = new Uint8Array(await response.arrayBuffer())
      return {
        url,
        cachedAt: Date.now(),
        status: response.status,
        statusText: response.statusText,
        headers: Array.from(response.headers.entries()),
        payload: await encryptOfflineBytes(bytes, key),
      }
    }
    catch {
      return null
    }
  }))
  if (!current()) return
  const hasWrites = records.some(Boolean) || excludedAudioUrls.length > 0
  if (!hasWrites) return
  const db = await openDB()
  if (!current()) { db.close(); return }
  const tx = db.transaction(AUDIO_STORE, 'readwrite')
  const audioStore = tx.objectStore(AUDIO_STORE)
  for (const url of excludedAudioUrls) audioStore.delete(url)
  for (const record of records) if (record) audioStore.put(record)
  await transactionDone(tx)
  db.close()
}

async function getAudioFromCache(url: string): Promise<Response | undefined> {
  const revision = cacheRevision
  if (courseDeletions.size || sectionDeletions.size) {
    await Promise.all([...courseDeletions.values(), ...sectionDeletions.values()])
  }
  const db = await openDB()
  const tx = db.transaction(AUDIO_STORE, 'readonly')
  const record = await requestResult(tx.objectStore(AUDIO_STORE).get(url)) as EncryptedAudioRecord | undefined
  await transactionDone(tx)
  db.close()
  if (!record) return undefined
  const cacheControl = record.headers.find(([name]) => name.toLowerCase() === 'cache-control')?.[1]
  if (hasNoStoreCacheControl(cacheControl)) {
    const cleanupDb = await openDB()
    const cleanupTx = cleanupDb.transaction(AUDIO_STORE, 'readwrite')
    cleanupTx.objectStore(AUDIO_STORE).delete(url)
    await transactionDone(cleanupTx)
    cleanupDb.close()
    return undefined
  }
  const bytes = await decryptOfflineBytes(record.payload, await offlineKey())
  if (revision !== cacheRevision) return undefined
  return new Response(bytes, { status: record.status, statusText: record.statusText, headers: record.headers })
}

export async function addOfflineAttempt(attempt: Omit<OfflineAttempt, 'id' | 'synced'>): Promise<number> {
  const payload = await encryptOfflineJson({ ...attempt, synced: false }, await offlineKey())
  const db = await openDB()
  const tx = db.transaction(ATTEMPTS_STORE, 'readwrite')
  const store = tx.objectStore(ATTEMPTS_STORE)
  if (attempt.idempotencyKey) {
    const existing = await requestResult(store.index('by_idempotencyKey').get(attempt.idempotencyKey)) as
      | EncryptedAttemptRecord
      | undefined
    if (existing?.id !== undefined) {
      await transactionDone(tx)
      db.close()
      return existing.id
    }
  }
  const id = await requestResult(store.add({
    sectionId: attempt.sectionId,
    idempotencyKey: attempt.idempotencyKey,
    timestamp: attempt.timestamp,
    synced: false,
    syncAttempts: attempt.syncAttempts,
    payload,
  })) as number
  await transactionDone(tx)
  db.close()
  return id
}

export async function getUnsyncedAttempts(): Promise<OfflineAttempt[]> {
  const db = await openDB()
  const tx = db.transaction(ATTEMPTS_STORE, 'readonly')
  const records = await requestResult(
    tx.objectStore(ATTEMPTS_STORE).index('by_synced').getAll(IDBKeyRange.only(false)),
  ) as EncryptedAttemptRecord[]
  await transactionDone(tx)
  db.close()
  const key = await offlineKey()
  return await Promise.all(records.map(async record => ({
    ...await decryptOfflineJson<OfflineAttempt>(record.payload, key),
    id: record.id,
    synced: record.synced,
    syncAttempts: record.syncAttempts,
  })))
}

async function patchAttemptMetadata(id: number, patch: Partial<Pick<EncryptedAttemptRecord, 'synced' | 'syncAttempts'>>): Promise<void> {
  const db = await openDB()
  const readTx = db.transaction(ATTEMPTS_STORE, 'readonly')
  const current = await requestResult(readTx.objectStore(ATTEMPTS_STORE).get(id)) as EncryptedAttemptRecord | undefined
  await transactionDone(readTx)
  if (current) {
    const writeTx = db.transaction(ATTEMPTS_STORE, 'readwrite')
    writeTx.objectStore(ATTEMPTS_STORE).put({ ...current, ...patch })
    await transactionDone(writeTx)
  }
  db.close()
}

export async function markAttemptSynced(id: number): Promise<void> {
  await patchAttemptMetadata(id, { synced: true })
}

export async function incrementSyncAttempts(id: number): Promise<void> {
  const db = await openDB()
  const readTx = db.transaction(ATTEMPTS_STORE, 'readonly')
  const current = await requestResult(readTx.objectStore(ATTEMPTS_STORE).get(id)) as EncryptedAttemptRecord | undefined
  await transactionDone(readTx)
  db.close()
  if (current) await patchAttemptMetadata(id, { syncAttempts: (current.syncAttempts ?? 0) + 1 })
}

export async function clearSyncedAttempts(): Promise<void> {
  const db = await openDB()
  const tx = db.transaction(ATTEMPTS_STORE, 'readwrite')
  const request = tx.objectStore(ATTEMPTS_STORE).index('by_synced').openCursor(IDBKeyRange.only(true))
  request.onsuccess = () => {
    const cursor = request.result
    if (cursor) {
      cursor.delete()
      cursor.continue()
    }
  }
  await transactionDone(tx)
  db.close()
}

export async function clearOfflineData(): Promise<void> {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) clearRevision = ++cacheRevision
  // Sign-out and account deletion must not leave unsent private adaptive
  // responses in this tab, even if IndexedDB deletion is blocked elsewhere.
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index)
      if (key?.startsWith('learn-response:')) sessionStorage.removeItem(key)
    }
  }
  catch { /* Storage may be disabled; continue clearing other offline data. */ }
  if ('caches' in globalThis) {
    await Promise.all([
      caches.delete(LEGACY_AUDIO_CACHE_NAME),
      caches.delete(LEGACY_SECTION_CACHE_NAME),
      caches.delete(SECTION_CACHE_NAME),
    ])
  }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Offline data cleanup was blocked by another tab'))
  })
  keyPromise = null
  migrationPromise = null
}

type SectionReplayAuthority = (sectionId: string) => Promise<Omit<CachedSection, 'cachedAt'> | null>

function sectionReplayAuthority(): SectionReplayAuthority {
  const router = tryUseNuxtApp()?.$router
  return async sectionId => {
    const { id: folderId, courseId, sectionId: currentSectionId } = router?.currentRoute.value.params ?? {}
    if (typeof folderId !== 'string' || typeof courseId !== 'string' || currentSectionId !== sectionId) return null
    const current = await $fetch<Omit<CachedSection, 'cachedAt'> | null>('/api/learn/section-cache-payload', {
      query: { sectionId, courseId, folderId }, cache: 'no-store', retry: 0,
    })
    const params = router?.currentRoute.value.params
    return params?.id === folderId && params.courseId === courseId && params.sectionId === sectionId ? current : null
  }
}

export function useOfflineCache(readAuthority?: SectionReplayAuthority) {
  const cacheStatus = ref<Map<string, boolean>>(new Map())
  const authorizeReplay = readAuthority ?? sectionReplayAuthority()

  async function cacheSectionContent(
    sectionId: string,
    courseId: string,
    title: string,
    contentBlocks: CachedSection['contentBlocks'],
    audioUrls: string[],
    scope?: CachedSection['scope'],
    options?: CacheSectionOptions,
  ): Promise<void> {
    const explicitlyRightsDependent = options?.rightsDependent === true || scope?.rightsDependent === true
    const refusedByNoStore = hasNoStoreCacheControl(options?.cacheControl)
      && (explicitlyRightsDependent || scope?.kind !== 'ordinary')
    if (explicitlyRightsDependent || refusedByNoStore) {
      const incomingAudioUrls = [
        ...audioUrls,
        ...contentBlocks.flatMap(block => block.audioUrls ?? []),
      ]
      await excludeOrRemoveSection(sectionId, incomingAudioUrls)
      cacheStatus.value.set(sectionId, false)
      return
    }
    const revision = courseRevisions.get(courseId)
    const sectionRevision = sectionRevisions.get(sectionId)
    const cleared = clearRevision
    const current = () =>
      revision === courseRevisions.get(courseId)
      && sectionRevision === sectionRevisions.get(sectionId)
      && cleared === clearRevision
    const courseDeletion = courseDeletions.get(courseId)
    const sectionDeletion = sectionDeletions.get(sectionId)
    if (courseDeletion || sectionDeletion) {
      await Promise.all([courseDeletion, sectionDeletion])
    }
    if (!current()) return
    await storeSection({ sectionId, courseId, ...(scope ? { scope } : {}), title, contentBlocks, cachedAt: Date.now() }, current)
    await cacheAudioUrls(audioUrls, current)
    if (!current()) return
    revokedCourses.delete(courseId)
    cacheStatus.value.set(sectionId, true)
  }

  async function getCachedSection(sectionId: string, routeScope?: { folderId: string, courseId: string }): Promise<CachedSection | null> {
    const revision = cacheRevision
    const cached = await getSection(sectionId)
    if (!cached) return null
    if (cached.rightsDependent === true || cached.scope?.rightsDependent === true) {
      await excludeOrRemoveSection(sectionId, cached.contentBlocks.flatMap(block => block.audioUrls ?? [])).catch(() => {})
      cacheStatus.value.set(sectionId, false)
      return null
    }
    if (routeScope && (cached.courseId !== routeScope.courseId || cached.scope && cached.scope.folderId !== routeScope.folderId)) return null
    if (cached.scope?.kind !== 'pilot') return cached
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
    const current = await authorizeReplay(sectionId).catch(() => null)
    if (current && (current.rightsDependent === true || current.scope?.rightsDependent === true)) {
      const audioUrls = [
        ...cached.contentBlocks.flatMap(block => block.audioUrls ?? []),
        ...current.contentBlocks.flatMap(block => block.audioUrls ?? []),
      ]
      await excludeOrRemoveSection(sectionId, audioUrls).catch(() => {})
      cacheStatus.value.set(sectionId, false)
      return null
    }
    if (!current || revision !== cacheRevision || cached.sectionId !== current.sectionId || cached.courseId !== current.courseId
      || current.scope?.kind !== 'pilot' || cached.scope.folderId !== current.scope.folderId
      || cached.title !== current.title || JSON.stringify(cached.contentBlocks) !== JSON.stringify(current.contentBlocks)) return null
    return cached
  }

  async function checkCacheStatus(sectionIds: string[]): Promise<Map<string, boolean>> {
    const revision = cacheRevision
    const result = new Map<string, boolean>()
    if (sectionIds.length === 0) {
      cacheStatus.value = result
      return result
    }
    const db = await openDB()
    const tx = db.transaction(SECTION_STORE, 'readonly')
    const store = tx.objectStore(SECTION_STORE)
    await Promise.all(sectionIds.map(async (id) => {
      const count = await requestResult(store.count(id))
      result.set(id, count > 0)
    }))
    await transactionDone(tx)
    db.close()
    if (revision !== cacheRevision) return new Map(sectionIds.map(id => [id, false]))
    cacheStatus.value = result
    return result
  }

  async function removeCachedSection(sectionId: string, incomingAudioUrls: string[] = []): Promise<void> {
    await excludeOrRemoveSection(sectionId, incomingAudioUrls)
    cacheStatus.value.set(sectionId, false)
  }

  async function forgetCachedCourse(courseId: string): Promise<void> {
    courseRevisions.set(courseId, ++cacheRevision)
    revokedCourses.add(courseId)
    const previous = courseDeletions.get(courseId)
    const deletion = previous ? previous.catch(() => []).then(() => deleteCourseSections(courseId)) : deleteCourseSections(courseId)
    courseDeletions.set(courseId, deletion)
    try {
      for (const sectionId of await deletion) cacheStatus.value.set(sectionId, false)
    }
    finally {
      if (courseDeletions.get(courseId) === deletion) courseDeletions.delete(courseId)
    }
  }

  return {
    cacheStatus,
    cacheSectionContent,
    getCachedSection,
    checkCacheStatus,
    removeCachedSection,
    forgetCachedCourse,
    getAudioFromCache,
  }
}
