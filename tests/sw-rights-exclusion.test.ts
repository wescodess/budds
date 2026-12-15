import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { describe, expect, test, vi } from 'vitest'

const SW_PATH = resolve(import.meta.dirname, '../public/sw.js')
const SW_SOURCE = readFileSync(SW_PATH, 'utf8')
const ORIGIN = 'https://budds.app'

type SwListener = (event: any) => void

class MockCache {
  readonly entries = new Map<string, Response>()

  private keyOf(input: string | Request): string {
    if (typeof input === 'string') return new URL(input, ORIGIN).href
    return new URL(input.url, ORIGIN).href
  }

  async addAll(urls: string[]): Promise<void> {
    for (const url of urls) {
      this.entries.set(this.keyOf(url), new Response(`shell:${url}`, { status: 200 }))
    }
  }

  async put(request: string | Request, response: Response): Promise<void> {
    this.entries.set(this.keyOf(request), response)
  }

  async match(request: string | Request): Promise<Response | undefined> {
    const found = this.entries.get(this.keyOf(request))
    return found ? found.clone() : undefined
  }

  async delete(request: string | Request): Promise<boolean> {
    return this.entries.delete(this.keyOf(request))
  }

  async keys(): Promise<Request[]> {
    return Array.from(this.entries.keys(), href => new Request(href))
  }
}

class MockCacheStorage {
  readonly stores = new Map<string, MockCache>()

  async open(name: string): Promise<MockCache> {
    let store = this.stores.get(name)
    if (!store) {
      store = new MockCache()
      this.stores.set(name, store)
    }
    return store
  }

  async keys(): Promise<string[]> {
    return Array.from(this.stores.keys())
  }

  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name)
  }

  async match(request: string | Request, options?: { cacheName?: string }): Promise<Response | undefined> {
    if (options?.cacheName) {
      return await this.stores.get(options.cacheName)?.match(request)
    }
    for (const store of this.stores.values()) {
      const hit = await store.match(request)
      if (hit) return hit
    }
    return undefined
  }
}

interface SimulatedRequest {
  url: string
  method: string
  mode: string
  destination: string
}

function createSwHarness(fetchImpl: (request: SimulatedRequest) => Promise<Response> = async () => new Response('ok', { status: 200 })) {
  const caches = new MockCacheStorage()
  const listeners = new Map<string, SwListener[]>()
  const fetchMock = vi.fn(fetchImpl)
  const skipWaiting = vi.fn()
  const claim = vi.fn(async () => undefined)

  const selfObj: Record<string, unknown> = {
    location: { origin: ORIGIN },
    skipWaiting,
    clients: { claim },
    addEventListener(type: string, listener: SwListener) {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
  }

  const context = vm.createContext({
    self: selfObj,
    caches,
    fetch: fetchMock,
    URL,
    Request,
    Response,
    Headers,
    Promise,
  })
  vm.runInContext(SW_SOURCE, context, { filename: 'public/sw.js' })

  async function dispatchLifecycle(type: 'install' | 'activate') {
    const waits: Promise<unknown>[] = []
    for (const listener of listeners.get(type) ?? []) {
      listener({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) })
    }
    await Promise.all(waits)
  }

  async function dispatchFetch(
    pathOrUrl: string,
    options: { method?: string, mode?: string, destination?: string } = {},
  ): Promise<{ intercepted: boolean, response?: Response }> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${ORIGIN}${pathOrUrl}`
    const request: SimulatedRequest = {
      url,
      method: options.method ?? 'GET',
      mode: options.mode ?? 'cors',
      destination: options.destination ?? '',
    }
    let responsePromise: Promise<Response> | undefined
    for (const listener of listeners.get('fetch') ?? []) {
      listener({
        request,
        respondWith(promise: Promise<Response> | Response) {
          responsePromise = Promise.resolve(promise)
        },
      })
    }
    if (!responsePromise) return { intercepted: false }
    return { intercepted: true, response: await responsePromise }
  }

  return { caches, fetchMock, skipWaiting, claim, dispatchLifecycle, dispatchFetch }
}

describe('public/sw.js rights-dependent Learn offline exclusion', () => {
  test('install seeds app shell and activate purges legacy budds-shell-v1, budds-learn-sections-v1, and budds-learn-audio-v1 caches', async () => {
    const sw = createSwHarness()
    await sw.dispatchLifecycle('install')
    expect(sw.skipWaiting).toHaveBeenCalledOnce()

    const legacyShell = await sw.caches.open('budds-shell-v1')
    await legacyShell.put('/_nuxt/legacy-shell.js', new Response('stale shell asset', { status: 200 }))
    const legacySections = await sw.caches.open('budds-learn-sections-v1')
    await legacySections.put('/app/learn/today', new Response('stale learn today html', { status: 200 }))
    const legacyAudio = await sw.caches.open('budds-learn-audio-v1')
    await legacyAudio.put('/api/audio-overview/media/a1', new Response('stale audio', { status: 200 }))
    const currentSections = await sw.caches.open('budds-learn-sections-v2')
    await currentSections.put('/app/folders/f1/learn/c1/s1', new Response('ordinary folder section', { status: 200 }))

    await sw.dispatchLifecycle('activate')
    expect(sw.claim).toHaveBeenCalledOnce()
    expect(await sw.caches.keys()).toEqual(['budds-shell-v2', 'budds-learn-sections-v2'])
    expect(sw.caches.stores.has('budds-shell-v1')).toBe(false)
    expect(sw.caches.stores.has('budds-learn-sections-v1')).toBe(false)
    expect(sw.caches.stores.has('budds-learn-audio-v1')).toBe(false)
  })

  test.each([
    '/app/learn',
    '/app/learn/',
    '/app/learn/today',
    '/app/learn/void_1/sessions/sess_1',
    '/app/learn/tracks/1',
    '/app/learn/void_1/calibration',
    '/App/Learn/Today',
    '/api/learn/section-cache-payload?sectionId=s1',
  ])('never caches %s in SECTION_CACHE and falls back to /offline.html on network failure', async (path) => {
    const sw = createSwHarness(async () => new Response(`<html>${path}</html>`, { status: 200 }))
    await sw.dispatchLifecycle('install')

    const online = await sw.dispatchFetch(path, { mode: 'navigate' })
    expect(online.intercepted).toBe(true)
    expect(online.response?.status).toBe(200)
    expect(await online.response?.text()).toBe(`<html>${path}</html>`)

    const sectionStore = sw.caches.stores.get('budds-learn-sections-v2')
    expect(sectionStore?.entries.size ?? 0).toBe(0)

    // Even if an entry were somehow pre-seeded in SECTION_CACHE, excluded paths must never serve it.
    const seeded = await sw.caches.open('budds-learn-sections-v2')
    await seeded.put(path, new Response('forbidden cached learn page', { status: 200 }))

    sw.fetchMock.mockRejectedValueOnce(new Error('Offline'))
    const offline = await sw.dispatchFetch(path, { mode: 'navigate' })
    expect(offline.intercepted).toBe(true)
    expect(await offline.response?.text()).toBe('shell:/offline.html')
  })

  test('never intercepts or caches non-navigate /api/** or /app/learn/** requests even with static destinations', async () => {
    const sw = createSwHarness(async () => new Response('sensitive payload', { status: 200 }))
    await sw.dispatchLifecycle('install')

    for (const [path, destination] of [
      ['/api/learn/section-cache-payload?sectionId=s1', ''],
      ['/api/learn/tutor', ''],
      ['/api/audio-overview/media/a1', 'script'],
      ['/app/learn/today', 'script'],
      ['/app/learn/tracks/1', 'image'],
    ] as const) {
      const result = await sw.dispatchFetch(path, { mode: 'cors', destination })
      expect(result.intercepted, `${path} (${destination}) should not be intercepted`).toBe(false)
    }

    const shellCache = sw.caches.stores.get('budds-shell-v2')!
    expect(shellCache.entries.has(`${ORIGIN}/api/audio-overview/media/a1`)).toBe(false)
    expect(shellCache.entries.has(`${ORIGIN}/app/learn/today`)).toBe(false)
    expect(shellCache.entries.has(`${ORIGIN}/app/learn/tracks/1`)).toBe(false)
  })

  test.each([
    'no-store',
    'private, no-store',
    'PRIVATE, NO-STORE, max-age=0',
    'max-age=0, no-store, must-revalidate',
  ])('never writes Cache-Control: %s responses to SECTION_CACHE and purges any stale copy', async (cacheControl) => {
    const path = '/app/folders/f1/learn/c1/s1'
    const sw = createSwHarness(async () => new Response('<html>live no-store section</html>', {
      status: 200,
      headers: { 'Cache-Control': cacheControl },
    }))
    await sw.dispatchLifecycle('install')

    // Pre-seed a stale copy for the same folder section URL to verify proactive purge.
    const sectionStore = await sw.caches.open('budds-learn-sections-v2')
    await sectionStore.put(path, new Response('<html>stale copy</html>', { status: 200 }))

    const online = await sw.dispatchFetch(path, { mode: 'navigate' })
    expect(online.intercepted).toBe(true)
    expect(await online.response?.text()).toBe('<html>live no-store section</html>')
    expect(sectionStore.entries.has(`${ORIGIN}${path}`)).toBe(false)

    // Subsequent offline navigation must fall back to /offline.html, not stale content.
    sw.fetchMock.mockRejectedValueOnce(new Error('Offline'))
    const offline = await sw.dispatchFetch(path, { mode: 'navigate' })
    expect(await offline.response?.text()).toBe('shell:/offline.html')
  })

  test('never caches no-store or non-ok static assets in CACHE_VERSION', async () => {
    const sw = createSwHarness()
    await sw.dispatchLifecycle('install')

    sw.fetchMock.mockResolvedValueOnce(new Response('secret script', {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    }))
    const noStoreAsset = await sw.dispatchFetch('/_nuxt/private-chunk.js', { destination: 'script' })
    expect(noStoreAsset.intercepted).toBe(true)
    expect(await noStoreAsset.response?.text()).toBe('secret script')
    expect(sw.caches.stores.get('budds-shell-v2')?.entries.has(`${ORIGIN}/_nuxt/private-chunk.js`)).toBe(false)

    sw.fetchMock.mockResolvedValueOnce(new Response('server error', { status: 500 }))
    const errorAsset = await sw.dispatchFetch('/_nuxt/broken-chunk.js', { destination: 'script' })
    expect(errorAsset.intercepted).toBe(true)
    expect(errorAsset.response?.status).toBe(500)
    expect(sw.caches.stores.get('budds-shell-v2')?.entries.has(`${ORIGIN}/_nuxt/broken-chunk.js`)).toBe(false)
  })

  test('ordinary non-no-store folder course sections and static assets continue caching and serving offline', async () => {
    const sw = createSwHarness(async (req) => {
      if (req.url.endsWith('/_nuxt/app.js')) {
        return new Response('console.log("app")', {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
        })
      }
      return new Response(`<html>section:${req.url}</html>`, {
        status: 200,
        headers: { 'Cache-Control': 'private, max-age=60' },
      })
    })
    await sw.dispatchLifecycle('install')

    const sectionPath = '/app/folders/f1/learn/c1/s1'
    const onlineSection = await sw.dispatchFetch(sectionPath, { mode: 'navigate' })
    expect(await onlineSection.response?.text()).toBe(`<html>section:${ORIGIN}${sectionPath}</html>`)
    expect(sw.caches.stores.get('budds-learn-sections-v2')?.entries.has(`${ORIGIN}${sectionPath}`)).toBe(true)

    sw.fetchMock.mockRejectedValueOnce(new Error('Offline'))
    const offlineSection = await sw.dispatchFetch(sectionPath, { mode: 'navigate' })
    expect(await offlineSection.response?.text()).toBe(`<html>section:${ORIGIN}${sectionPath}</html>`)

    // Ordinary static asset caches and serves on subsequent fetch without hitting network.
    const asset1 = await sw.dispatchFetch('/_nuxt/app.js', { destination: 'script' })
    expect(await asset1.response?.text()).toBe('console.log("app")')
    const callsBeforeHit = sw.fetchMock.mock.calls.length
    const asset2 = await sw.dispatchFetch('/_nuxt/app.js', { destination: 'script' })
    expect(await asset2.response?.text()).toBe('console.log("app")')
    expect(sw.fetchMock.mock.calls.length).toBe(callsBeforeHit)
  })

  test('enforces MAX_SECTION_CACHE_ENTRIES (20) eviction on ordinary folder sections', async () => {
    const sw = createSwHarness(async req => new Response(`<html>${req.url}</html>`, { status: 200 }))
    await sw.dispatchLifecycle('install')

    for (let i = 1; i <= 22; i++) {
      await sw.dispatchFetch(`/app/folders/f1/learn/c1/s${i}`, { mode: 'navigate' })
    }
    const sectionStore = sw.caches.stores.get('budds-learn-sections-v2')!
    expect(sectionStore.entries.size).toBe(20)
    expect(sectionStore.entries.has(`${ORIGIN}/app/folders/f1/learn/c1/s1`)).toBe(false)
    expect(sectionStore.entries.has(`${ORIGIN}/app/folders/f1/learn/c1/s2`)).toBe(false)
    expect(sectionStore.entries.has(`${ORIGIN}/app/folders/f1/learn/c1/s22`)).toBe(true)
  })

  test('excludes percent-encoded /api/** and /app/learn/** paths (and malformed encodings) from static asset caching', async () => {
    const sw = createSwHarness(async req => new Response(`payload:${req.url}`, { status: 200 }))
    await sw.dispatchLifecycle('install')

    for (const [path, destination] of [
      ['/%41pi/audio-overview/media/a1', 'image'],
      ['/app/%6Cearn/today', 'script'],
      ['/app/%4Cearn/void_1/sessions/s1', 'style'],
      ['/app/%E0%A4%A/today', 'script'],
    ] as const) {
      const res = await sw.dispatchFetch(path, { destination })
      expect(res.intercepted).toBe(false)
      expect(sw.caches.stores.get('budds-shell-v2')?.entries.has(`${ORIGIN}${path}`)).toBe(false)
    }
  })

  test('purges pre-existing no-store static cache entry before fetching even when offline', async () => {
    const sw = createSwHarness(async () => {
      throw new Error('Offline')
    })
    await sw.dispatchLifecycle('install')
    const shellCache = await sw.caches.open('budds-shell-v2')
    await shellCache.put(
      new Request(`${ORIGIN}/_nuxt/private.js`),
      new Response('secret', { status: 200, headers: { 'Cache-Control': 'private, no-store' } }),
    )

    await expect(sw.dispatchFetch('/_nuxt/private.js', { destination: 'script' })).rejects.toThrow('Offline')
    expect(sw.caches.stores.get('budds-shell-v2')?.entries.has(`${ORIGIN}/_nuxt/private.js`)).toBe(false)
  })
})
