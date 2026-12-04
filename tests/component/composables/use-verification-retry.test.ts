import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { isVerificationIncomplete, useVerificationRetry, VERIFICATION_RETRY_DELAYS_MS } from '~/composables/useVerificationRetry'

const incomplete = { kind: 'retryable', version: 'learn-v2.responses.v1', reasonCode: 'verification_incomplete' }

function setup(online = true) {
  const isOnline = ref(online)
  const scope = effectScope()
  const retry = scope.run(() => useVerificationRetry(isOnline))!
  return { isOnline, scope, retry }
}

describe('useVerificationRetry', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('recognises only the incomplete-verification receipt shapes', () => {
    expect(isVerificationIncomplete(incomplete)).toBe(true)
    expect(isVerificationIncomplete({ status: 'blocked', code: 'verification_incomplete', retryable: true })).toBe(true)
    expect(isVerificationIncomplete({ status: 'blocked', code: 'verification_incomplete', retryable: false })).toBe(false)
    expect(isVerificationIncomplete({ kind: 'rejected', reasonCode: 'verification_incomplete' })).toBe(false)
    expect(isVerificationIncomplete({ kind: 'retryable', reasonCode: 'other' })).toBe(false)
    expect(isVerificationIncomplete({ kind: 'ok' })).toBe(false)
    expect(isVerificationIncomplete(undefined)).toBe(false)
  })

  it('retries on the bounded schedule and settles with the last incomplete result', async () => {
    const { scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValue(incomplete)
    const result = retry.run(attempt)
    await vi.advanceTimersByTimeAsync(0)
    expect(attempt).toHaveBeenCalledTimes(1)
    for (const [index, delay] of VERIFICATION_RETRY_DELAYS_MS.entries()) {
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(attempt).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(attempt).toHaveBeenCalledTimes(index + 2)
    }
    await expect(result).resolves.toBe(incomplete)
    expect(vi.getTimerCount()).toBe(0)
    scope.stop()
  })

  it('returns the first non-incomplete result without scheduling another attempt', async () => {
    const { scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValueOnce(incomplete).mockResolvedValueOnce({ kind: 'ok' })
    const result = retry.run(attempt)
    await vi.advanceTimersByTimeAsync(VERIFICATION_RETRY_DELAYS_MS[0])
    await expect(result).resolves.toEqual({ kind: 'ok' })
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    scope.stop()
  })

  it('clears the pending backoff and stops on scope disposal', async () => {
    const { scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValue(incomplete)
    const result = retry.run(attempt)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    scope.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(retry.disposed()).toBe(true)
    await expect(result).resolves.toBe(incomplete)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('schedules nothing when disposal lands while an attempt is in flight', async () => {
    const { scope, retry } = setup()
    let finish!: (value: unknown) => void
    const attempt = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue(incomplete)
    const result = retry.run(attempt)
    scope.stop()
    finish(incomplete)
    await expect(result).resolves.toBe(incomplete)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempt).toHaveBeenCalledTimes(1)
  })

  it('clears the pending backoff when the connection drops and does not resume on reconnect', async () => {
    const { isOnline, scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValue(incomplete)
    const result = retry.run(attempt)
    await vi.advanceTimersByTimeAsync(0)
    isOnline.value = false
    await nextTick()
    expect(vi.getTimerCount()).toBe(0)
    await expect(result).resolves.toBe(incomplete)
    isOnline.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempt).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('leaves no pending timer when a later retry rejects', async () => {
    const { scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValueOnce(incomplete).mockRejectedValueOnce(new Error('network'))
    const result = retry.run(attempt)
    const settled = expect(result).rejects.toThrow('network')
    await vi.advanceTimersByTimeAsync(VERIFICATION_RETRY_DELAYS_MS[0])
    await settled
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempt).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('leaves no pending timer when a later retry throws synchronously', async () => {
    const { scope, retry } = setup()
    const attempt = vi.fn().mockResolvedValueOnce(incomplete).mockImplementationOnce(() => { throw new Error('boom') })
    const result = retry.run(attempt)
    const settled = expect(result).rejects.toThrow('boom')
    await vi.advanceTimersByTimeAsync(VERIFICATION_RETRY_DELAYS_MS[0])
    await settled
    expect(vi.getTimerCount()).toBe(0)
    scope.stop()
  })

  it('abandons an in-flight run on cancel', async () => {
    const { scope, retry } = setup()
    let finish!: (value: unknown) => void
    const attempt = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue(incomplete)
    const result = retry.run(attempt)
    retry.cancel()
    finish(incomplete)
    await expect(result).resolves.toBe(incomplete)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attempt).toHaveBeenCalledTimes(1)
    scope.stop()
  })
})
