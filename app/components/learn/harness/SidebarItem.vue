<script setup lang="ts">
import { Settings } from '@lucide/vue'
import { HAS_M3_HARNESS_CAPABILITIES } from '~~/shared/learn-m3-capabilities'

const enabled = computed(() => HAS_M3_HARNESS_CAPABILITIES)
const route = useRoute()
const to = '/app/settings/harness'
const active = computed(() =>
  route.meta.navActive === 'harness-settings'
  || route.path === to,
)
</script>

<template>
  <UiSidebarGroup v-if="enabled" data-testid="sidebar-harness-settings-group">
    <UiSidebarGroupLabel>Settings</UiSidebarGroupLabel>
    <UiSidebarGroupContent>
      <UiSidebarMenu>
        <UiSidebarMenuItem>
          <UiSidebarMenuButton
            as-child
            tooltip="Settings · Harness"
            :is-active="active"
            class="h-auto min-h-11 py-2"
          >
            <NuxtLink
              :to="to"
              data-testid="sidebar-harness-settings"
              :aria-current="active ? 'page' : undefined"
            >
              <Settings class="size-4 text-primary" aria-hidden="true" />
              <span>Settings · Harness</span>
            </NuxtLink>
          </UiSidebarMenuButton>
        </UiSidebarMenuItem>
      </UiSidebarMenu>
    </UiSidebarGroupContent>
  </UiSidebarGroup>
</template>
