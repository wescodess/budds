import { describe, expect, it } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { ConvexError } from 'convex/values'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useReportTransport } from '~/components/learn/measurement-report/useReportTransport'
import type { ReportTransport } from '~/components/learn/measurement-report/model'

const pending: { reject: (error: unknown) => void }[] = []
const call = () => new Promise<never>((_, reject) => { pending.push({ reject }) })
mockNuxtImport('useConvex', () => () => ({ mutation: call }))
mockNuxtImport('useConvexMutation', () => () => {
  const error = ref<unknown>(null)
  return {
    error, isLoading: ref(false),
    mutate: async () => {
      try { return await call() }
      catch (cause) { error.value = cause; return undefined }
    },
  }
})
const coded = (code: string) => Object.assign(new ConvexError({ code, message: 'redacted' }), { message: 'Server Error' })

describe('Report transport', () => {
  it('keeps each overlapping rejection with its own call', async () => {
    let transport: ReportTransport | null = null
    await mountSuspended(defineComponent({ setup: () => { transport = useReportTransport(); return () => h('div') } }))
    const first = transport!.readManifest('run_a' as never).catch((error: { data?: { code?: string } }) => error.data?.code)
    const second = transport!.readManifest('run_b' as never).catch((error: { data?: { code?: string } }) => error.data?.code)
    pending[0]!.reject(coded('report_access_denied'))
    pending[1]!.reject(coded('report_operational_failure'))
    expect(await first).toBe('report_access_denied')
    expect(await second).toBe('report_operational_failure')
  }, 20_000)
})
