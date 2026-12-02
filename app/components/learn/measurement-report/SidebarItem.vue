<script setup lang="ts">
import { ChartColumn } from '@lucide/vue'
import { useReportSessions } from './useReportSessions'

const { status } = useReportSessions({ full: false })
const hasGrant = computed(() => status.value === 'active')
const route = useRoute()
const to = '/app/learn/internal/baseline-report'
const active = computed(() => route.meta.navActive === 'baseline-report')
</script>

<template>
  <UiSidebarGroup v-if="hasGrant" data-testid="sidebar-baseline-report-group">
    <UiSidebarGroupLabel>Learn</UiSidebarGroupLabel>
    <UiSidebarGroupContent>
      <UiSidebarMenu>
        <UiSidebarMenuItem>
          <UiSidebarMenuButton as-child tooltip="Baseline report" :is-active="active" class="h-auto py-2 data-active:rounded-none data-active:border-l-2 data-active:border-primary data-active:bg-sidebar-accent data-active:font-medium">
            <NuxtLink :to="to" data-testid="sidebar-baseline-report" :aria-current="active ? 'page' : undefined">
              <ChartColumn class="size-4 text-primary" aria-hidden="true" />
              <span>Baseline report</span>
            </NuxtLink>
          </UiSidebarMenuButton>
        </UiSidebarMenuItem>
      </UiSidebarMenu>
      <p class="px-3 pt-1 font-inter text-xs font-medium text-muted-foreground group-data-[collapsible=icon]:hidden">Internal. Shown only with a viewer grant.</p>
    </UiSidebarGroupContent>
  </UiSidebarGroup>
</template>
