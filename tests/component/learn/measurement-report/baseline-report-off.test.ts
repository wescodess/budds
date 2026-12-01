import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { LEARN_MEASUREMENT_CAPABILITIES } from '~~/shared/learn-v2-measurement-storage-manifest'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'

const query = vi.fn(() => ({ data: ref(null), pending: ref(false) }))
const showError = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
const mutation = vi.fn(() => ({ mutate: vi.fn(), error: ref(null), isLoading: ref(false) }))
mockNuxtImport('useConvexQuery', () => (...args: unknown[]) => query(...(args as [])))
mockNuxtImport('useConvexMutation', () => (...args: unknown[]) => mutation(...(args as [])))

describe('Baseline report while reports are off', () => {
  it('keeps the sidebar item and route inert without reading or writing report data', async () => {
    expect(LEARN_MEASUREMENT_CAPABILITIES.reports).toBe(false)
    const sidebar = await mountSuspended(defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) }))
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    const Page = await import('~/pages/app/learn/internal/baseline-report.vue')
    const page = await mountSuspended(Page.default)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(false)
    expect(query).not.toHaveBeenCalled()
    expect(mutation).not.toHaveBeenCalled()
    page.unmount()
    sidebar.unmount()
  })
})
