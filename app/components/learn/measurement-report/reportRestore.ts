import { onScopeDispose, ref } from 'vue'

export type Revalidate = (signal: AbortSignal) => Promise<boolean>

const RETRY_MS = [1_000, 2_000, 4_000, 8_000]
export const CONFIRM_TIMEOUT_MS = 20_000

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

function confirmOnce(revalidate: Revalidate, parent: AbortSignal) {
  const attempt = new AbortController()
  const stop = () => attempt.abort()
  parent.addEventListener('abort', stop)
  const timer = setTimeout(stop, CONFIRM_TIMEOUT_MS)
  const aborted = new Promise<boolean>((resolve) => { attempt.signal.addEventListener('abort', () => resolve(false)) })
  return Promise.race([revalidate(attempt.signal).catch(() => false), aborted]).then((confirmed) => {
    clearTimeout(timer)
    parent.removeEventListener('abort', stop)
    const result = confirmed && !attempt.signal.aborted
    attempt.abort()
    return result
  })
}

export function useReportRestore(revalidate: Revalidate, onSuspend: () => void) {
  const suspended = ref(false)
  const exhausted = ref(false)
  const confirmed = ref(0)
  let current: AbortController | null = null
  let disposed = false

  function cancel() {
    current?.abort()
    current = null
  }

  function suspend() {
    cancel()
    exhausted.value = false
    suspended.value = true
    onSuspend()
  }

  async function restore() {
    if (disposed || current || !suspended.value || !navigator.onLine) return
    const run = new AbortController()
    current = run
    exhausted.value = false
    for (let index = 0; ; index++) {
      const ok = await confirmOnce(revalidate, run.signal)
      if (run.signal.aborted) return
      if (ok) {
        current = null
        suspended.value = false
        confirmed.value++
        return
      }
      if (index >= RETRY_MS.length || !navigator.onLine) break
      await sleep(RETRY_MS[index]!, run.signal)
      if (run.signal.aborted) return
    }
    current = null
    exhausted.value = navigator.onLine
  }

  function reconfirm() {
    suspend()
    void restore()
  }

  const hidden = () => suspend()
  const shown = (event: PageTransitionEvent) => {
    if (event.persisted) reconfirm()
    else void restore()
  }
  const resumed = () => {
    if (document.visibilityState !== 'hidden') void restore()
  }
  const online = () => void restore()
  window.addEventListener('pagehide', hidden)
  window.addEventListener('pageshow', shown)
  window.addEventListener('online', online)
  document.addEventListener('visibilitychange', resumed)
  onScopeDispose(() => {
    disposed = true
    cancel()
    window.removeEventListener('pagehide', hidden)
    window.removeEventListener('pageshow', shown)
    window.removeEventListener('online', online)
    document.removeEventListener('visibilitychange', resumed)
  })

  return { suspended, exhausted, confirmed, restore, reconfirm }
}
