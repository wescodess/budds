import { onScopeDispose, ref, type Ref } from 'vue'

export type Revalidate = (isCurrent: () => boolean) => Promise<boolean>
type Consumer = { revalidate: Revalidate, suspend: () => void }
type Coordinator = {
  suspended: Ref<boolean>
  confirmed: Ref<number>
  consumers: Set<Consumer>
  attempt: number
  running: number | null
  retry: ReturnType<typeof setTimeout> | undefined
  detach: () => void
}

const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000]
const coordinators = new WeakMap<object, Coordinator>()

function create(key: object): Coordinator {
  const coordinator: Coordinator = {
    suspended: ref(false), confirmed: ref(0), consumers: new Set(), attempt: 0, running: null, retry: undefined, detach: () => {},
  }
  const hidden = () => suspend(coordinator)
  const shown = (event: PageTransitionEvent) => {
    if (event.persisted) suspend(coordinator)
    if (coordinator.suspended.value) void restore(coordinator)
  }
  const restart = () => {
    if (!coordinator.suspended.value) return
    cancel(coordinator)
    void restore(coordinator)
  }
  const resumed = () => {
    if (document.visibilityState !== 'hidden') restart()
  }
  const online = () => restart()
  window.addEventListener('pagehide', hidden)
  window.addEventListener('pageshow', shown)
  window.addEventListener('online', online)
  document.addEventListener('visibilitychange', resumed)
  coordinator.detach = () => {
    window.removeEventListener('pagehide', hidden)
    window.removeEventListener('pageshow', shown)
    window.removeEventListener('online', online)
    document.removeEventListener('visibilitychange', resumed)
    coordinators.delete(key)
  }
  return coordinator
}

function cancel(coordinator: Coordinator) {
  coordinator.attempt++
  coordinator.running = null
  clearTimeout(coordinator.retry)
  coordinator.retry = undefined
}

function suspend(coordinator: Coordinator) {
  cancel(coordinator)
  coordinator.suspended.value = true
  for (const consumer of coordinator.consumers) consumer.suspend()
}

async function restore(coordinator: Coordinator) {
  if (coordinator.running === coordinator.attempt) return
  cancel(coordinator)
  const attempt = coordinator.attempt
  coordinator.running = attempt
  const isCurrent = () => coordinator.attempt === attempt && coordinator.consumers.size > 0
  for (let index = 0; isCurrent(); index++) {
    const consumer = coordinator.consumers.values().next().value
    if (!consumer || !navigator.onLine) break
    const confirmed = await consumer.revalidate(isCurrent).catch(() => false)
    if (!isCurrent()) return
    if (confirmed) {
      coordinator.running = null
      coordinator.suspended.value = false
      coordinator.confirmed.value++
      return
    }
    if (index >= RETRY_MS.length) break
    await new Promise<void>((resolve) => { coordinator.retry = setTimeout(resolve, RETRY_MS[index]) })
  }
  if (isCurrent()) coordinator.running = null
}

export function useReportRestore(revalidate: Revalidate, onSuspend: () => void) {
  const key = useNuxtApp()
  const coordinator = coordinators.get(key) ?? create(key)
  coordinators.set(key, coordinator)
  const consumer = { revalidate, suspend: onSuspend }
  coordinator.consumers.add(consumer)
  onScopeDispose(() => {
    coordinator.consumers.delete(consumer)
    if (coordinator.consumers.size) return
    cancel(coordinator)
    coordinator.detach()
  })
  return {
    suspended: coordinator.suspended,
    confirmed: coordinator.confirmed,
    restore: () => restore(coordinator),
    reconfirm: () => {
      suspend(coordinator)
      void restore(coordinator)
    },
  }
}
