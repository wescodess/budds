import { beforeAll, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { SidebarMenuButton, SidebarMenuSubButton, SidebarProvider } from '~/components/ui/sidebar'

const mockAllFolders = ref<any[]>([])
const mockRoute = ref<{ path: string, params: Record<string, string>, meta: Record<string, unknown> }>({
  path: '/',
  params: {},
  meta: {},
})

mockNuxtImport('useFolders', () => () => ({
  folders: ref(null),
  allFolders: mockAllFolders,
  allFoldersLoading: ref(false),
  isLoading: ref(false),
  createFolder: vi.fn(),
  createSubfolder: vi.fn(),
  deleteFolder: vi.fn(),
  isCreating: ref(false),
}))

mockNuxtImport('useRoute', () => () => mockRoute.value)

vi.mock('~/components/learn/measurement-report/useReportSessions', () => ({
  useReportSessions: () => ({ status: ref('active') }),
}))

beforeAll(async () => {
  await import('~/layouts/default.vue')
})

describe('Shared sidebar button active state', () => {
  it('emits data-active="true" with DESIGN.md active classes on active SidebarMenuButton and omits it when inactive', async () => {
    const Wrapper = defineComponent({
      setup: () => () =>
        h(SidebarProvider, null, {
          default: () => [
            h(SidebarMenuButton, { isActive: true, 'data-testid': 'btn-active' }, () => 'Active item'),
            h(SidebarMenuButton, { isActive: false, 'data-testid': 'btn-inactive' }, () => 'Inactive item'),
          ],
        }),
    })

    const wrapper = await mountSuspended(Wrapper)
    const active = wrapper.get('[data-testid="btn-active"]')
    const inactive = wrapper.get('[data-testid="btn-inactive"]')

    expect(active.attributes('data-active')).toBe('true')
    expect(active.classes()).toEqual(expect.arrayContaining([
      'data-[active=true]:rounded-none',
      'data-[active=true]:border-l-2',
      'data-[active=true]:border-sidebar-primary',
      'data-[active=true]:bg-sidebar-accent',
      'data-[active=true]:font-medium',
      'data-[active=true]:text-sidebar-accent-foreground',
    ]))
    expect(inactive.attributes('data-active')).toBeUndefined()
  })

  it('emits data-active="true" with matching active classes on SidebarMenuSubButton and omits it when inactive', async () => {
    const Wrapper = defineComponent({
      setup: () => () =>
        h(SidebarProvider, null, {
          default: () => [
            h(SidebarMenuSubButton, { isActive: true, 'data-testid': 'sub-active' }, () => 'Active sub'),
            h(SidebarMenuSubButton, { isActive: false, 'data-testid': 'sub-inactive' }, () => 'Inactive sub'),
          ],
        }),
    })

    const wrapper = await mountSuspended(Wrapper)
    const active = wrapper.get('[data-testid="sub-active"]')
    const inactive = wrapper.get('[data-testid="sub-inactive"]')

    expect(active.attributes('data-active')).toBe('true')
    expect(active.classes()).toEqual(expect.arrayContaining([
      'data-[active=true]:rounded-none',
      'data-[active=true]:border-l-2',
      'data-[active=true]:border-sidebar-primary',
      'data-[active=true]:bg-sidebar-accent',
      'data-[active=true]:text-sidebar-accent-foreground',
    ]))
    expect(inactive.attributes('data-active')).toBeUndefined()
  })

  it('styles the Baseline report sidebar item through the shared SidebarMenuButton data-active="true" contract', async () => {
    const SidebarItem = (await import('~/components/learn/measurement-report/SidebarItem.vue')).default

    mockRoute.value = { path: '/app/learn/internal/baseline-report', params: {}, meta: { navActive: 'baseline-report' } }
    const activeWrapper = await mountSuspended(defineComponent({
      setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }),
    }))
    const activeLink = activeWrapper.get('[data-testid="sidebar-baseline-report"]')
    expect(activeLink.attributes('data-active')).toBe('true')
    expect(activeLink.attributes('aria-current')).toBe('page')
    expect(activeLink.classes()).toEqual(expect.arrayContaining([
      'data-[active=true]:rounded-none',
      'data-[active=true]:border-l-2',
      'data-[active=true]:border-sidebar-primary',
      'data-[active=true]:bg-sidebar-accent',
    ]))
    expect(activeLink.classes().some(cls => cls.startsWith('data-active:'))).toBe(false)

    mockRoute.value = { path: '/app/learn', params: {}, meta: {} }
    const inactiveWrapper = await mountSuspended(defineComponent({
      setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }),
    }))
    const inactiveLink = inactiveWrapper.get('[data-testid="sidebar-baseline-report"]')
    expect(inactiveLink.attributes('data-active')).toBeUndefined()
    expect(inactiveLink.attributes('aria-current')).toBeUndefined()
  })
})

describe('Default app shell — sidebar active state, targets, and DESIGN.md rules', () => {
  it('marks only the active folder (including root ancestor for subfolders) with data-active="true"', async () => {
    mockAllFolders.value = [
      { _id: 'root-1', name: 'Math', parentId: undefined, userId: 'u1', documentCount: 0 },
      { _id: 'sub-1', name: 'Calculus', parentId: 'root-1', userId: 'u1', documentCount: 0 },
      { _id: 'root-2', name: 'History', parentId: undefined, userId: 'u1', documentCount: 0 },
    ]
    mockRoute.value = { path: '/app/folders/root-1', params: { id: 'root-1' }, meta: {} }
    const DefaultLayout = (await import('~/layouts/default.vue')).default

    const rootWrapper = await mountSuspended(DefaultLayout)
    const root1 = rootWrapper.get('[data-testid="sidebar-folder-root-1"]')
    const root2 = rootWrapper.get('[data-testid="sidebar-folder-root-2"]')
    expect(root1.attributes('data-active')).toBe('true')
    expect(root1.attributes('aria-current')).toBe('page')
    expect(root1.classes()).toContain('data-[active=true]:border-sidebar-primary')
    expect(root2.attributes('data-active')).toBeUndefined()
    expect(root2.attributes('aria-current')).toBeUndefined()

    mockRoute.value = { path: '/app/folders/sub-1', params: { id: 'sub-1' }, meta: {} }
    const subWrapper = await mountSuspended(DefaultLayout)
    expect(subWrapper.get('[data-testid="sidebar-folder-root-1"]').attributes('data-active')).toBe('true')
    expect(subWrapper.get('[data-testid="sidebar-folder-root-1"]').attributes('aria-current')).toBeUndefined()
    expect(subWrapper.get('[data-testid="sidebar-folder-root-2"]').attributes('data-active')).toBeUndefined()
  })

  it('gives skip-to-content and header Home breadcrumb links >= 24px target sizing and focus rings', async () => {
    mockAllFolders.value = [
      { _id: 'root-1', name: 'Math', parentId: undefined, userId: 'u1', documentCount: 0 },
    ]
    mockRoute.value = { path: '/app/folders/root-1', params: { id: 'root-1' }, meta: {} }
    const DefaultLayout = (await import('~/layouts/default.vue')).default
    const wrapper = await mountSuspended(DefaultLayout)

    const skipLink = wrapper.get('[data-testid="skip-to-content"]')
    expect(skipLink.classes()).toEqual(expect.arrayContaining([
      'sr-only',
      'min-h-10',
      'min-w-10',
      'focus:not-sr-only',
      'focus:min-h-10',
      'focus:ring-2',
    ]))

    const homeLink = wrapper.get('[data-testid="breadcrumb-nav"] a[href="/"]')
    expect(homeLink.classes()).toEqual(expect.arrayContaining([
      'inline-flex',
      'min-h-7',
      'min-w-7',
      'items-center',
      'focus-visible:ring-2',
    ]))
  })

  it('uses a non-primary Create Folder button, non-uppercase brand caption, and clear Back to Home desktop header link', async () => {
    mockAllFolders.value = []
    mockRoute.value = { path: '/app/learn/internal/baseline-report', params: {}, meta: { navActive: 'baseline-report' } }
    const DefaultLayout = (await import('~/layouts/default.vue')).default
    const wrapper = await mountSuspended(DefaultLayout)

    const createButton = wrapper.get('[data-testid="new-root-folder-button"]')
    expect(createButton.classes()).toContain('bg-secondary')
    expect(createButton.classes()).toContain('border-sidebar-border')
    expect(createButton.classes()).not.toContain('bg-primary')

    const caption = wrapper.findAll('p').find(node => node.text().trim() === 'Learning compiler')
    expect(caption).toBeDefined()
    expect(caption!.classes()).toEqual(expect.arrayContaining(['font-inter', 'text-xs', 'font-medium', 'text-muted-foreground']))
    expect(caption!.classes()).not.toContain('uppercase')
    expect(caption!.classes()).not.toContain('tracking-widest')

    const backHome = wrapper.get('[data-testid="breadcrumb-home-back"]')
    expect(backHome.attributes('href')).toBe('/')
    expect(backHome.text()).toContain('Back to Home')
    expect(backHome.classes()).toEqual(expect.arrayContaining(['inline-flex', 'min-h-7', 'min-w-7', 'items-center']))
  })
})
