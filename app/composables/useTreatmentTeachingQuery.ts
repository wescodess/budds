import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { computed, onScopeDispose, shallowRef, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import type { TeachingReadFailure } from './useTeachingQuery'

type QueryReference = FunctionReference<'query'>

type ConvexSubscribableClient = {
  onUpdate?: <Q extends QueryReference>(
    query: Q,
    args: FunctionArgs<Q>,
    onResult: (value: FunctionReturnType<Q>) => void,
    onError?: (error: Error) => void,
  ) => () => void
}

export type TreatmentTeachingQueryResult<Q extends QueryReference> = {
  data: Ref<FunctionReturnType<Q> | null | undefined>
  pending: Ref<boolean>
  status: Ref<'idle' | 'pending' | 'success' | 'error'>
  error: Ref<Error | null>
  failure: ComputedRef<TeachingReadFailure | null>
  refresh: () => Promise<void>
}

function argsCacheKey(value: unknown): string {
  try {
    return JSON.stringify(value)
  }
  catch {
    return String(value)
  }
}

/**
 * Subscribes to a versioned `learnV2Teaching.*` query strictly while `enabled`
 * is true. Unlike `nuxt-convex`'s `useConvexQuery` (which ignores `enabled` in
 * client mode), this uses `client.onUpdate` directly so ordinary and off-mode
 * accounts make zero WebSocket subscriptions to treatment endpoints, and
 * disabling immediately unsubscribes and wipes hydrated data.
 */
export function useTreatmentTeachingQuery<Q extends QueryReference>(
  query: Q,
  args: MaybeRefOrGetter<FunctionArgs<Q>>,
  options: { enabled: MaybeRefOrGetter<boolean> },
): TreatmentTeachingQueryResult<Q> {
  if (!import.meta.client) {
    return {
      data: shallowRef<FunctionReturnType<Q> | null | undefined>(null),
      pending: shallowRef(false),
      status: shallowRef<'idle' | 'pending' | 'success' | 'error'>('idle'),
      error: shallowRef<Error | null>(null),
      failure: computed(() => null),
      refresh: async () => {},
    }
  }

  let client: ConvexSubscribableClient | null = null
  try {
    client = useConvex() as unknown as ConvexSubscribableClient | null
  }
  catch {
    client = null
  }

  if (client && typeof client.onUpdate === 'function') {
    const data = shallowRef<FunctionReturnType<Q> | null | undefined>(undefined)
    const pending = shallowRef(false)
    const status = shallowRef<'idle' | 'pending' | 'success' | 'error'>('idle')
    const error = shallowRef<Error | null>(null)
    const failure = computed<TeachingReadFailure | null>(() => null)
    let stop: (() => void) | undefined
    let generation = 0
    let disposed = false

    const subscribe = () => {
      if (disposed) return
      const current = ++generation
      stop?.()
      stop = undefined
      if (!toValue(options.enabled)) {
        data.value = undefined
        pending.value = false
        status.value = 'idle'
        error.value = null
        return
      }
      data.value = undefined
      pending.value = true
      status.value = 'pending'
      error.value = null
      try {
        const unsubscribe = client!.onUpdate!(
          query,
          toValue(args),
          (value) => {
            if (current !== generation || disposed) return
            data.value = value
            pending.value = false
            status.value = 'success'
            error.value = null
          },
          (cause) => {
            if (current !== generation || disposed) return
            data.value = null
            pending.value = false
            status.value = 'error'
            error.value = cause instanceof Error ? cause : new Error(String(cause))
          },
        )
        if (current !== generation || disposed) unsubscribe()
        else stop = unsubscribe
      }
      catch (cause) {
        if (current !== generation || disposed) return
        data.value = null
        pending.value = false
        status.value = 'error'
        error.value = cause instanceof Error ? cause : new Error(String(cause))
      }
    }

    watch(
      () => [Boolean(toValue(options.enabled)), argsCacheKey(toValue(args))] as const,
      () => { subscribe() },
      { immediate: true, flush: 'sync' },
    )

    onScopeDispose(() => {
      disposed = true
      generation += 1
      stop?.()
      stop = undefined
    })

    return {
      data,
      pending,
      status,
      error,
      failure,
      refresh: async () => { subscribe() },
    }
  }

  // Fallback for isolated test harnesses that mock `useConvexQuery` without an
  // `onUpdate`-capable Convex client.
  const fallback = useConvexQuery(query, args, options as Parameters<typeof useConvexQuery>[2]) as {
    data: Ref<FunctionReturnType<Q> | null | undefined>
    pending?: Ref<boolean>
    status?: Ref<'idle' | 'pending' | 'success' | 'error'>
    error?: Ref<Error | null>
    refresh?: () => Promise<void>
  }
  return {
    data: fallback.data,
    pending: fallback.pending ?? shallowRef(false),
    status: fallback.status ?? shallowRef<'idle' | 'pending' | 'success' | 'error'>('success'),
    error: fallback.error ?? shallowRef<Error | null>(null),
    failure: computed(() => null),
    refresh: fallback.refresh ?? (async () => {}),
  }
}
