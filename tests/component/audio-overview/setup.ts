import { config } from '@vue/test-utils'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, onScopeDispose, reactive, ref, shallowRef, toValue, watch, type Ref } from 'vue'

Object.assign(globalThis, {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  reactive,
  ref,
  shallowRef,
  toValue,
  watch,
  useConvex() {
    return {
      onUpdate(
        query: unknown,
        input: unknown,
        onValue: (value: unknown) => void,
        onError?: (cause: Error) => void,
      ) {
        const useConvexQueryFn = (globalThis as Record<string, unknown>).useConvexQuery as
          | ((q: unknown, a: unknown) => { data?: Ref<unknown>, error?: Ref<Error | null>, pending?: Ref<boolean> } | undefined)
          | undefined
        if (typeof useConvexQueryFn !== 'function') return () => {}
        const result = useConvexQueryFn(query, input)
        const dataRef = result?.data
        const errorRef = result?.error
        const pendingRef = result?.pending
        return watch(
          () => [dataRef?.value, errorRef?.value, pendingRef?.value] as const,
          ([data, error, pending]) => {
            if (error) onError?.(error)
            else if (pending !== true && data !== undefined) onValue(data)
          },
          { immediate: true, flush: 'sync' },
        )
      },
      mutation: async () => null,
      query: async () => null,
    }
  },
})

const Passthrough = defineComponent({
  template: '<div><slot /></div>',
})

config.global.stubs = {
  NuxtLink: defineComponent({
    props: { to: { type: [String, Object], required: false } },
    template: '<a :href="typeof to === \'string\' ? to : \'#\'"><slot /></a>',
  }),
  UiAlertDialog: Passthrough,
  UiAlertDialogAction: Passthrough,
  UiAlertDialogCancel: Passthrough,
  UiAlertDialogContent: Passthrough,
  UiAlertDialogDescription: Passthrough,
  UiAlertDialogFooter: Passthrough,
  UiAlertDialogHeader: Passthrough,
  UiAlertDialogTitle: Passthrough,
  AudioOverviewSyncedTranscript: defineComponent({
    name: 'AudioOverviewSyncedTranscript',
    props: ['turns', 'currentTurnIndex', 'currentTimeSec', 'isPlaying'],
    template: '<div data-testid="mounted-synced-transcript">{{ turns?.[currentTurnIndex]?.text }}</div>',
  }),
}
