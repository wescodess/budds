const CACHE_VERSION = 'budds-shell-v2'
const SECTION_CACHE = 'budds-learn-sections-v2'
const APP_SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/offline.html',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon.svg',
]

const MAX_SECTION_CACHE_ENTRIES = 20
// Rights-dependent Learn V2 / Personal University surfaces and all API routes
// must never be persisted to or served from CacheStorage.
const EXCLUDED_PATH_PATTERN = /^\/(?:api|app\/learn)(?:\/|$)/i
// Only ordinary folder course section navigations are eligible for section caching.
const LEARN_SECTION_PATTERN = /^\/app\/folders\/[^/]+\/learn\/[^/]+\/[^/]+\/?$/

function hasNoStoreCacheControl(response) {
  if (!response || !response.headers || typeof response.headers.get !== 'function') return false
  const header = response.headers.get('cache-control')
  if (!header) return false
  return header
    .split(',')
    .some(directive => directive.trim().toLowerCase().split('=')[0].trim() === 'no-store')
}

function isExcludedPathname(rawPathname) {
  if (EXCLUDED_PATH_PATTERN.test(rawPathname)) return true
  try {
    const decoded = decodeURIComponent(rawPathname)
    return EXCLUDED_PATH_PATTERN.test(decoded)
  } catch {
    // Fail closed on malformed percent-encoding so requests are never cached.
    return true
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(cache => cache.addAll(APP_SHELL_ASSETS)),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(
      keys.map(key =>
        key === CACHE_VERSION || key === SECTION_CACHE
          ? undefined
          : caches.delete(key),
      ),
    )
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  const isExcludedPath = isExcludedPathname(url.pathname)

  if (request.mode === 'navigate') {
    const isLearnSection = !isExcludedPath && LEARN_SECTION_PATTERN.test(url.pathname)

    event.respondWith((async () => {
      try {
        const response = await fetch(request)

        if (isLearnSection) {
          if (response.ok && !hasNoStoreCacheControl(response)) {
            try {
              const cache = await caches.open(SECTION_CACHE)
              await cache.put(request, response.clone())
              const keys = await cache.keys()
              if (keys.length > MAX_SECTION_CACHE_ENTRIES) {
                const excess = keys.slice(0, keys.length - MAX_SECTION_CACHE_ENTRIES)
                await Promise.all(excess.map(key => cache.delete(key)))
              }
            } catch {
              // Ignore CacheStorage errors so network navigation still succeeds.
            }
          } else if (hasNoStoreCacheControl(response)) {
            try {
              const cache = await caches.open(SECTION_CACHE)
              await cache.delete(request)
            } catch {
              // Ignore cleanup errors.
            }
          }
        }

        return response
      } catch {
        if (isLearnSection) {
          const cached = await caches.match(request, { cacheName: SECTION_CACHE })
          if (cached) {
            if (!hasNoStoreCacheControl(cached)) return cached
            try {
              const cache = await caches.open(SECTION_CACHE)
              await cache.delete(request)
            } catch {
              // Ignore cleanup errors.
            }
          }
        }

        const offlinePage = (await caches.match('/offline.html', { cacheName: CACHE_VERSION }))
          || (await caches.match('/offline.html'))
        return offlinePage || Response.error()
      }
    })())
    return
  }

  if (isExcludedPath) return

  const isStaticAsset = ['style', 'script', 'worker', 'image', 'font'].includes(request.destination)
  if (!isStaticAsset) return

  event.respondWith((async () => {
    const cached = await caches.match(request, { cacheName: CACHE_VERSION })
    if (cached) {
      if (!hasNoStoreCacheControl(cached)) return cached
      try {
        const cache = await caches.open(CACHE_VERSION)
        await cache.delete(request)
      } catch {
        // Ignore cleanup errors.
      }
    }

    const response = await fetch(request)
    if (response.ok && !hasNoStoreCacheControl(response)) {
      try {
        const cache = await caches.open(CACHE_VERSION)
        await cache.put(request, response.clone())
      } catch {
        // Ignore CacheStorage errors so asset fetch still succeeds.
      }
    } else if (hasNoStoreCacheControl(response)) {
      try {
        const cache = await caches.open(CACHE_VERSION)
        await cache.delete(request)
      } catch {
        // Ignore cleanup errors.
      }
    }
    return response
  })())
})
