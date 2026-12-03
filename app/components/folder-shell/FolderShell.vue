<script setup lang="ts">
import { useMagicKeys, whenever } from '@vueuse/core'
import type { Doc, Id } from '~~/convex/_generated/dataModel'
import { getColor, DEFAULT_COLOR_KEY } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import type { CSSProperties } from 'vue'

defineOptions({ name: 'FolderShell' })

const props = defineProps<{
  folderId: Id<'folders'>
  folder: Doc<'folders'> | null
  activeTab: 'chat' | 'flashcards' | 'quiz' | 'audio-overview' | 'documents' | 'learn'
  activeConversationId?: string | null
  activeVoidId?: string | null
}>()

const emit = defineEmits<{
  'update:activeTab': [value: 'chat' | 'flashcards' | 'quiz' | 'audio-overview' | 'documents' | 'learn']
  'new-void': []
  'select-void': [value: { type: 'chat' | 'flashcards' | 'audio-overview' | 'quiz' | 'course'; id: string }]
  'request-delete-void': [value: { type: 'chat' | 'flashcards' | 'audio-overview' | 'quiz' | 'course'; id: string; title: string }]
  'navigate-learn': []
}>()

const drawerOpen = ref(false)
const drawerSection = ref<'knowledge' | 'members'>('knowledge')
const isDesktop = ref(false)
const railCollapsed = ref(false)
const mobileRailHidden = ref(false)
const mobileRailExpanded = ref(false)
const RAIL_COLLAPSED_KEY = 'g4.folder-shell.rail-collapsed'
const MOBILE_RAIL_HIDDEN_KEY = 'g4.folder-shell.mobile-rail-hidden'
const MOBILE_RAIL_COMPACT_WIDTH = '4rem'
const cachedFolderColor = ref<string | null>(null)
const FOLDER_THEME_CACHE_PREFIX = 'g4.folder-shell.theme.'
const folderThemeCacheKey = computed(() => `${FOLDER_THEME_CACHE_PREFIX}${props.folderId as string}`)
const { mode, folderThemeEnabled } = useAppTheme()
const managedBodyThemeKeys = [
  '--foreground',
  '--primary',
  '--primary-foreground',
  '--ring',
  '--background',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--sidebar',
  '--sidebar-foreground',
  '--sidebar-accent',
  '--sidebar-accent-foreground',
  '--sidebar-border',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-ring',
] as const
const originalBodyThemeValues = new Map<string, string>()
let bodyThemeSnapshotCaptured = false

onMounted(() => {
  try {
    const stored = localStorage.getItem('g3.drawer.open')
    if (stored !== null) drawerOpen.value = stored === 'true'
    const sec = localStorage.getItem('g3.drawer.section')
    if (sec === 'knowledge' || sec === 'members') drawerSection.value = sec
    const rail = localStorage.getItem(RAIL_COLLAPSED_KEY)
    if (rail !== null) railCollapsed.value = rail === 'true'
    const mobileRail = localStorage.getItem(MOBILE_RAIL_HIDDEN_KEY)
    if (mobileRail !== null) mobileRailHidden.value = mobileRail === 'true'
    const cachedColor = localStorage.getItem(folderThemeCacheKey.value)
    if (cachedColor) cachedFolderColor.value = cachedColor
  } catch { /* ignore */ }
  const mq = window.matchMedia('(min-width: 1024px)')
  isDesktop.value = mq.matches
  const onChange = (e: MediaQueryListEvent) => {
    isDesktop.value = e.matches
    if (e.matches) mobileRailExpanded.value = false
  }
  mq.addEventListener('change', onChange)
  onBeforeUnmount(() => mq.removeEventListener('change', onChange))
})

watch(drawerOpen, (v) => { try { localStorage.setItem('g3.drawer.open', String(v)) } catch { /* ignore */ } })
watch(drawerSection, (v) => { try { localStorage.setItem('g3.drawer.section', v) } catch { /* ignore */ } })
watch(railCollapsed, (v) => { try { localStorage.setItem(RAIL_COLLAPSED_KEY, String(v)) } catch { /* ignore */ } })
watch(mobileRailHidden, (v) => { try { localStorage.setItem(MOBILE_RAIL_HIDDEN_KEY, String(v)) } catch { /* ignore */ } })
watch(folderThemeCacheKey, (key) => {
  if (!import.meta.client) return
  try {
    cachedFolderColor.value = localStorage.getItem(key)
  } catch {
    cachedFolderColor.value = null
  }
})
watch(() => props.folder?.color, (color) => {
  if (!import.meta.client || !color) return
  cachedFolderColor.value = color
  try {
    localStorage.setItem(folderThemeCacheKey.value, color)
  } catch {
    // ignore storage failures
  }
}, { immediate: true })

const keys = useMagicKeys()
const toggleKey = computed(() => Boolean(keys['Meta+B']?.value || keys['Ctrl+B']?.value))
whenever(toggleKey, () => { drawerOpen.value = !drawerOpen.value })

function closeDrawer() { drawerOpen.value = false }
function toggleDrawer() { drawerOpen.value = !drawerOpen.value }
function openDrawerSection(section: 'knowledge' | 'members') {
  if (drawerOpen.value && drawerSection.value === section) {
    drawerOpen.value = false
    return
  }
  drawerSection.value = section
  drawerOpen.value = true
}

function toggleRail() {
  if (isDesktop.value) {
    railCollapsed.value = !railCollapsed.value
    return
  }
  mobileRailExpanded.value = false
  mobileRailHidden.value = !mobileRailHidden.value
}

const railHidden = computed(() => !isDesktop.value && mobileRailHidden.value)
const railCompact = computed(() => isDesktop.value ? railCollapsed.value : !mobileRailExpanded.value)
const railWidth = computed(() => railHidden.value ? 0 : railCompact.value ? 64 : 240)
const shouldPushMainPane = computed(() => !isDesktop.value && mobileRailExpanded.value && !railHidden.value)
const mainPaneStyle = computed<CSSProperties>(() => (
  shouldPushMainPane.value
    ? {
        flex: `0 0 calc(100% - ${MOBILE_RAIL_COMPACT_WIDTH})`,
        minWidth: `calc(100% - ${MOBILE_RAIL_COMPACT_WIDTH})`,
      }
    : {}
))
const resolvedThemeColor = computed(() => props.folder?.color || cachedFolderColor.value || null)

function toggleMobileRailExpanded() {
  if (isDesktop.value || railHidden.value) return
  mobileRailExpanded.value = !mobileRailExpanded.value
}

function showMobileRailCompact() {
  if (isDesktop.value) return
  mobileRailHidden.value = false
  mobileRailExpanded.value = false
}

function expandMobileRail() {
  if (isDesktop.value) return
  mobileRailHidden.value = false
  mobileRailExpanded.value = true
}

function collapseMobileRailToCompact() {
  if (isDesktop.value || railHidden.value) return
  mobileRailExpanded.value = false
}

function hideMobileRail() {
  if (isDesktop.value) return
  mobileRailExpanded.value = false
  mobileRailHidden.value = true
}

function getMobileRailState() {
  if (isDesktop.value) return railCollapsed.value ? 'compact' : 'expanded'
  if (mobileRailHidden.value) return 'hidden'
  return mobileRailExpanded.value ? 'expanded' : 'compact'
}

defineExpose({
  showMobileRailCompact,
  expandMobileRail,
  collapseMobileRailToCompact,
  hideMobileRail,
  getMobileRailState,
})

watch(railHidden, (hidden) => {
  if (hidden) mobileRailExpanded.value = false
})

watch(isDesktop, (desktop) => {
  if (desktop) mobileRailExpanded.value = false
})

function onTabChange(tab: 'chat' | 'flashcards' | 'quiz' | 'audio-overview' | 'documents' | 'learn') {
  emit('update:activeTab', tab)
}

function captureOriginalBodyThemeValues() {
  if (!import.meta.client || bodyThemeSnapshotCaptured || !document.body) return
  const body = document.body
  for (const key of managedBodyThemeKeys) {
    originalBodyThemeValues.set(key, body.style.getPropertyValue(key))
  }
  bodyThemeSnapshotCaptured = true
}

function syncBodyTheme(style: Record<string, string>) {
  if (!import.meta.client || !document.body) return
  captureOriginalBodyThemeValues()
  const body = document.body
  const hasTheme = Object.keys(style).length > 0
  for (const key of managedBodyThemeKeys) {
    const nextValue = style[key]
    if (nextValue) {
      body.style.setProperty(key, nextValue)
    } else {
      body.style.removeProperty(key)
    }
  }
  if (hasTheme) {
    body.dataset.folderTheme = 'active'
  } else {
    delete body.dataset.folderTheme
  }
}

const themeStyle = computed(() => {
  if (!folderThemeEnabled.value || !resolvedThemeColor.value) return {} as Record<string, string>

  const hex = getColor(resolvedThemeColor.value || DEFAULT_COLOR_KEY).hex
  return folderThemeVars(hex, mode.value === 'dark')
})

onMounted(() => syncBodyTheme(themeStyle.value))

watch(themeStyle, (style) => {
  syncBodyTheme(style)
}, { immediate: true })

onBeforeUnmount(() => {
  if (!import.meta.client || !bodyThemeSnapshotCaptured || !document.body) return
  const body = document.body
  for (const key of managedBodyThemeKeys) {
    const original = originalBodyThemeValues.get(key) ?? ''
    if (original) {
      body.style.setProperty(key, original)
    } else {
      body.style.removeProperty(key)
    }
  }
  delete body.dataset.folderTheme
})

provide('folderShellThemeStyle', themeStyle)
</script>

<template>
  <div class="app-viewport-frame relative flex overflow-hidden bg-background text-foreground transition-colors duration-300" :style="themeStyle">
    <FolderShellRail
      :folder="folder"
      :folder-id="folderId"
      :active-tab="activeTab"
      :active-conversation-id="activeConversationId"
      :active-void-id="activeVoidId"
      :compact="railCompact"
      :hidden="railHidden"
      :mobile-expanded="mobileRailExpanded"
      :drawer-section="drawerOpen ? drawerSection : null"
      @update:active-tab="onTabChange"
      @open-drawer="openDrawerSection"
      @new-void="emit('new-void')"
      @select-void="(payload) => emit('select-void', payload)"
      @request-delete-void="(payload) => emit('request-delete-void', payload)"
      @navigate-learn="emit('navigate-learn')"
      @toggle-mobile-expanded="toggleMobileRailExpanded"
      @collapse-mobile-expanded="collapseMobileRailToCompact"
      @hide-mobile="hideMobileRail"
    />

    <div
      data-testid="folder-main-pane"
      class="relative flex min-w-0 flex-1 flex-col overflow-hidden transition-[flex,min-width] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
      :style="mainPaneStyle"
    >
      <slot
        name="top-bar"
        :drawer-open="drawerOpen"
        :toggle-drawer="toggleDrawer"
        :rail-collapsed="railCollapsed"
        :rail-hidden="railHidden"
        :toggle-rail="toggleRail"
      />
      <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <slot />
      </div>
    </div>

    <FolderShellHierarchyDrawer
      :open="drawerOpen"
      :folder-id="folderId"
      :folder="folder"
      :rail-width="railWidth"
      :full-width="!isDesktop"
      :section="drawerSection"
      @close="closeDrawer"
    />
  </div>
</template>
