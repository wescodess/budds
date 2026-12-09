<script setup lang="ts">
import { Compass } from '@lucide/vue'
import { isHowYoureLearningEnabled } from '~/utils/learn-how-youre-learning'

const enabled = computed(() => isHowYoureLearningEnabled())
const route = useRoute()
const to = '/app/learn/how-youre-learning'
const active = computed(() =>
  route.meta.navActive === 'how-youre-learning'
  || route.path === to,
)
</script>

<template>
  <UiSidebarGroup v-if="enabled" data-testid="sidebar-how-youre-learning-group">
    <UiSidebarGroupLabel>Learn</UiSidebarGroupLabel>
    <UiSidebarGroupContent>
      <UiSidebarMenu>
        <UiSidebarMenuItem>
          <UiSidebarMenuButton
            as-child
            tooltip="How you're learning"
            :is-active="active"
            class="h-auto min-h-11 py-2"
          >
            <NuxtLink
              :to="to"
              data-testid="sidebar-how-youre-learning"
              :aria-current="active ? 'page' : undefined"
            >
              <Compass class="size-4 text-primary" aria-hidden="true" />
              <span>How you're learning</span>
            </NuxtLink>
          </UiSidebarMenuButton>
        </UiSidebarMenuItem>
      </UiSidebarMenu>
    </UiSidebarGroupContent>
  </UiSidebarGroup>
</template>
