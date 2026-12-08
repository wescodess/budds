import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { computed, inject, onScopeDispose, ref, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'

type QueryReference = FunctionReference<'query'>

export interface LearnDeepLinkQueryResult<T> {
  data: Ref<T | null | undefined>
  pending: Ref<boolean>
  error: Ref<Error | null>
  status: Ref<'idle' | 'pending' | 'success' | 'error'>
  refresh: () => Promise<void>
}

interface UseLearnDeepLinkQueryOptions {
  enabled?: MaybeRefOrGetter<boolean>
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(typeof cause === 'string' ? cause : 'Could not load this study link.')
}

function argsCacheKey(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * Subscribes to a Learn deep-link Convex query with explicit `onError` and
 * `enabled` handling so malformed, wrong-table, missing, foreign, and transient
 * failures settle cleanly instead of hanging in a pending state.
 */
export function useLearnDeepLinkQuery<Q extends QueryReference>(
  query: Q,
  args: MaybeRefOrGetter<FunctionArgs<Q>>,
  options: UseLearnDeepLinkQueryOptions = {},
): LearnDeepLinkQueryResult<FunctionReturnType<Q>> {
  if (import.meta.server) {
    return {
      data: shallowRef<FunctionReturnType<Q> | null>(null),
      pending: ref(false),
      error: shallowRef<Error | null>(null),
      status: ref<'idle' | 'pending' | 'success' | 'error'>('idle'),
      refresh: async () => {},
    }
  }

  const client = inject(CONVEX_INJECTION_KEY, null)
  if (client && typeof client.onUpdate === 'function') {
    const data = shallowRef<FunctionReturnType<Q> | null>(null)
    const pending = ref(false)
    const error = shallowRef<Error | null>(null)
    const status = ref<'idle' | 'pending' | 'success' | 'error'>('idle')
    let stop: (() => void) | undefined
    let generation = 0
    let disposed = false

    const subscribe = async () => {
      if (disposed) return
      const current = ++generation
      stop?.()
      stop = undefined
      data.value = null
      error.value = null

      if (toValue(options.enabled) === false) {
        pending.value = false
        status.value = 'idle'
        return
      }

      pending.value = true
      status.value = 'pending'

      try {
        const unsubscribe = client.onUpdate(
          query,
          toValue(args),
          (value) => {
            if (current !== generation || disposed) return
            data.value = value
            error.value = null
            pending.value = false
            status.value = 'success'
          },
          (cause) => {
            if (current !== generation || disposed) return
            data.value = null
            error.value = toError(cause)
            pending.value = false
            status.value = 'error'
          },
        )
        if (current !== generation || disposed) unsubscribe()
        else stop = unsubscribe
      } catch (cause) {
        if (current !== generation || disposed) return
        data.value = null
        error.value = toError(cause)
        pending.value = false
        status.value = 'error'
      }
    }

    watch(
      () => [argsCacheKey(toValue(args)), toValue(options.enabled) !== false] as const,
      () => { void subscribe() },
      { immediate: true, flush: 'sync' },
    )

    onScopeDispose(() => {
      disposed = true
      generation += 1
      stop?.()
      stop = undefined
    })

    return { data, pending, error, status, refresh: subscribe }
  }

  const fallback = useConvexQuery(query, args, options as Parameters<typeof useConvexQuery>[2]) as {
    data: Ref<FunctionReturnType<Q> | null | undefined>
    pending?: Ref<boolean>
    error?: Ref<Error | null>
    status?: Ref<'idle' | 'pending' | 'success' | 'error'>
    refresh?: () => Promise<unknown>
  }

  const pending = fallback.pending ?? ref(false)
  const error = fallback.error ?? shallowRef<Error | null>(null)
  const status = fallback.status ?? computed<'idle' | 'pending' | 'success' | 'error'>(() =>
    pending.value ? 'pending' : error.value ? 'error' : 'success',
  ) as unknown as Ref<'idle' | 'pending' | 'success' | 'error'>
  const refresh = async () => {
    if (typeof fallback.refresh === 'function') await fallback.refresh()
  }

  return { data: fallback.data, pending, error, status, refresh }
}
