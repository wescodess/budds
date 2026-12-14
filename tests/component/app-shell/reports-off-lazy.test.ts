import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { LEARN_MEASUREMENT_CAPABILITIES } from '~~/shared/learn-v2-measurement-storage-manifest'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, reports: false },
  }
})

const loaded = vi.hoisted(() => ({ sidebar: false, toJSONSchema: 0 }))
vi.mock('zod', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zod')>()
  const toJSONSchema = ((...args: Parameters<typeof actual.z.toJSONSchema>) => {
    loaded.toJSONSchema++
    return actual.z.toJSONSchema(...args)
  }) as typeof actual.z.toJSONSchema
  return { ...actual, toJSONSchema, z: { ...actual.z, toJSONSchema } }
})
vi.mock('~/components/learn/measurement-report/SidebarItem.vue', async (importOriginal) => {
  loaded.sidebar = true
  return importOriginal()
})

const route = ref({ path: '/app/learn', params: {} as Record<string, string>, meta: {} })
mockNuxtImport('useFolders', () => () => ({
  folders: ref(null),
  allFolders: ref([]),
  isLoading: ref(false),
  createFolder: vi.fn(),
  createSubfolder: vi.fn(),
  isCreating: ref(false),
}))
mockNuxtImport('useRoute', () => () => route.value)

describe('Report code stays out of the reports-off shell (#676)', () => {
  it('mounts the default layout without loading the report sidebar item or deriving the page limit', { timeout: 60_000 }, async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.reports).toBe(false)
    const DefaultLayout = await import('~/layouts/default.vue')
    const wrapper = await mountSuspended(DefaultLayout.default)
    await flushPromises()
    expect(loaded.sidebar).toBe(false)
    expect(loaded.toJSONSchema).toBe(0)
    wrapper.unmount()
  })

  it('derives the page limit on first use, once', async () => {
    const { reportPageLimit } = await import('~/components/learn/measurement-report/reportPages')
    expect(loaded.toJSONSchema).toBe(0)
    const limit = reportPageLimit()
    expect(limit).toBeGreaterThan(0)
    expect(reportPageLimit()).toBe(limit)
    expect(loaded.toJSONSchema).toBe(1)
  })
})
