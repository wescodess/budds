import type { Ref } from 'vue'

export const VERIFICATION_RETRY_DELAYS_MS = [500, 1_500, 4_000] as const

export function isVerificationIncomplete(result: unknown) {
  if (!result || typeof result !== 'object') return false
  const value = result as { kind?: unknown, reasonCode?: unknown, status?: unknown, code?: unknown, retryable?: unknown }
  return (value.kind === 'retryable' && value.reasonCode === 'verification_incomplete')
    || (value.status === 'blocked' && value.code === 'verification_incomplete' && value.retryable === true)
}

export function useVerificationRetry(isOnline: Readonly<Ref<boolean>>) {
  let generation = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let wake: ((resume: boolean) => void) | null = null

  function cancel() {
    generation += 1
    if (timer) clearTimeout(timer)
    timer = null
    const resolve = wake
    wake = null
    resolve?.(false)
  }

  function live(run: number) {
    return run === generation && !disposed && isOnline.value
  }

  function pause(ms: number, run: number) {
    return new Promise<boolean>((resolve) => {
      wake = resolve
      timer = setTimeout(() => {
        timer = null
        wake = null
        resolve(live(run))
      }, ms)
    })
  }

  async function run<T>(attempt: () => Promise<T>): Promise<T> {
    cancel()
    const current = generation
    let result = await attempt()
    for (const delay of VERIFICATION_RETRY_DELAYS_MS) {
      if (!isVerificationIncomplete(result) || !live(current) || !await pause(delay, current)) return result
      result = await attempt()
    }
    return result
  }

  watch(isOnline, (online) => { if (!online) cancel() })
  onScopeDispose(() => {
    disposed = true
    cancel()
  })

  return { run, cancel, disposed: () => disposed }
}
