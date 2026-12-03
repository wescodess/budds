import { describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { LEARN_MEASUREMENT_CAPABILITIES } from '~~/shared/learn-v2-measurement-storage-manifest'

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

describe('Ordinary shell while reports are off', () => {
  it('keeps dev\'s head and payload on /app/learn: no report title, controller or state', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.reports).toBe(false)
    const before = Object.keys(useNuxtApp().payload.state)
    const DefaultLayout = await import('~/layouts/default.vue')
    const wrapper = await mountSuspended(DefaultLayout.default)
    await flushPromises()
    const added = Object.keys(useNuxtApp().payload.state).filter(key => !before.includes(key))
    expect(added.filter(key => key.includes('learn-report'))).toEqual([])
    expect(wrapper.find('[data-testid="sidebar-baseline-report-group"]').exists()).toBe(false)
    expect(document.title).not.toBe('Budds')
    wrapper.unmount()
  })
})
