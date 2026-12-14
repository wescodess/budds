import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { onScopeDispose, shallowRef, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue'

type QueryReference = FunctionReference<'query'>

type ConvexSubscribableClient = {
  onUpdate?: <Q extends QueryReference>(
    query: Q,
    args: FunctionArgs<Q>,
    onResult: (value: FunctionReturnType<Q>) => void,
    onError?: (error: Error) => void,
  ) => () => void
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
): { data: Ref<FunctionReturnType<Q> | null | undefined> } {
  if (!import.meta.client) {
    return { data: shallowRef<FunctionReturnType<Q> | null | undefined>(null) }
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
        return
      }
      data.value = undefined
      try {
        const unsubscribe = client!.onUpdate!(
          query,
          toValue(args),
          (value) => {
            if (current !== generation || disposed) return
            data.value = value
          },
          () => {
            if (current !== generation || disposed) return
            data.value = null
          },
        )
        if (current !== generation || disposed) unsubscribe()
        else stop = unsubscribe
      }
      catch {
        if (current !== generation || disposed) return
        data.value = null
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

    return { data }
  }

  // Fallback for isolated test harnesses that mock `useConvexQuery` without an
  // `onUpdate`-capable Convex client.
  return useConvexQuery(query, args, options as Parameters<typeof useConvexQuery>[2]) as {
    data: Ref<FunctionReturnType<Q> | null | undefined>
  }
}
