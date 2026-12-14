import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { inject, watch, type Ref } from 'vue'
import { beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// Better Auth exposes these flags specifically so component tests can avoid
// bootstrapping a real client/server session transport before the test app is
// mounted. Without them its async Nuxt plugin waits on the configured site URL.
Object.assign(globalThis, {
  __NUXT_BETTER_AUTH_TEST_FLAGS__: {
    client: false,
    server: false,
  },
})

let startup: Promise<void> | undefined

function resolveMockedImport<T>(name: string): T | null {
  const mocks = (globalThis as Record<string, unknown>).__NUXT_VITEST_MOCKS as Record<string, Record<string, unknown>> | undefined
  if (!mocks) return null
  for (const entry of Object.values(mocks)) {
    if (entry && typeof entry[name] === 'function') {
      return entry[name] as T
    }
  }
  return null
}

// Default test-only Convex client shim for component tests that mock
// `useConvexQuery` without explicitly mocking `useConvex`. Installed via
// `mockNuxtImport('useConvex', ...)` (NOT `vueApp.provide(CONVEX_INJECTION_KEY)`)
// so `useLearnDeepLinkQuery` keeps its exact `useConvexQuery` fallback unless
// a test explicitly provides `CONVEX_INJECTION_KEY`, and any test calling
// `mockNuxtImport('useConvex', ...)` overrides this default cleanly.
function createComponentTestConvexShim() {
  const justStopped = new Set<unknown>()
  return {
    onUpdate(
      query: unknown,
      input: unknown,
      onValue: (value: unknown) => void,
      onError?: (cause: Error) => void,
    ) {
      const isRefresh = justStopped.delete(query)
      const mockedUseConvexQuery = resolveMockedImport<(query: unknown, input: unknown) => unknown>('useConvexQuery')
      if (!mockedUseConvexQuery) return () => {}
      const result = mockedUseConvexQuery(query, input) as {
        data?: Ref<unknown>
        error?: Ref<Error | null>
        pending?: Ref<boolean>
        status?: Ref<string>
        refresh?: () => unknown
      } | undefined
      if (isRefresh && typeof result?.refresh === 'function') {
        void result.refresh()
      }
      const dataRef = result?.data
      const errorRef = result?.error
      const pendingRef = result?.pending
      const statusRef = result?.status
      const stopWatch = watch(
        () => [dataRef?.value, errorRef?.value, pendingRef?.value, statusRef?.value] as const,
        ([data, error, pending, status]) => {
          if (error) onError?.(error)
          else if (pending !== true && data !== undefined && !(data === null && status === 'idle')) onValue(data)
        },
        { immediate: true, flush: 'sync' },
      )
      return () => {
        justStopped.add(query)
        queueMicrotask(() => justStopped.delete(query))
        stopWatch()
      }
    },
    mutation: async () => null,
    query: async () => null,
  }
}

const defaultConvexShim = createComponentTestConvexShim()

mockNuxtImport('useConvex', () => () => {
  const injected = inject(CONVEX_INJECTION_KEY, null)
  return injected ?? defaultConvexShim
})

async function warmStartup() {
  const { mountSuspended } = await import('@nuxt/test-utils/runtime')
  const initialRoute = `${window.location.pathname}${window.location.search}${window.location.hash}`
  const warmup = await mountSuspended({ render: () => null })
  const router = warmup.vm.$router
  warmup.unmount()
  await router.replace(initialRoute)
}

beforeEach(() => {
  if (typeof window === 'undefined') return
  startup ??= warmStartup()
  return startup
})
