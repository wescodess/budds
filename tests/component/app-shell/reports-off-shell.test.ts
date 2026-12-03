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

const DEV_LEARN_PAYLOAD = {
  before: ['$sauth:hydration-reconcile-queued', '$sauth:prerender-ready-reset-queued', '$sauth:ready', '$sauth:session', '$sauth:user'],
  added: ['$sapp-theme-mode', '$sfolder-theme-enabled'],
}

describe('Ordinary shell while reports are off', () => {
  it('keeps dev\'s head and payload on /app/learn: the same payload keys, no report title or controller', { timeout: 60_000 }, async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.reports).toBe(false)
    const before = Object.keys(useNuxtApp().payload.state)
    const DefaultLayout = await import('~/layouts/default.vue')
    const wrapper = await mountSuspended(DefaultLayout.default)
    await flushPromises()
    const added = Object.keys(useNuxtApp().payload.state).filter(key => !before.includes(key))
    expect({ before: [...before].sort(), added: [...added].sort() }).toEqual(DEV_LEARN_PAYLOAD)
    expect(wrapper.find('[data-testid="sidebar-baseline-report-group"]').exists()).toBe(false)
    expect(document.title).not.toBe('Budds')
    wrapper.unmount()
  })
})
