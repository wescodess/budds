<script setup lang="ts">
import { ChevronRight, MapIcon } from '@lucide/vue'
import type { LearnTodayPlanContext, LearnTodayPlanNotice } from '~/utils/learn-today-plan'

const { notice, context } = defineProps<{ notice: LearnTodayPlanNotice, context: LearnTodayPlanContext }>()

const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const styles = {
  primary: `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 ${ring}`,
  secondary: `inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground ${ring}`,
  link: `inline-flex min-h-11 min-w-11 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 ${ring}`,
} as const

const copy = computed(() => {
  if (notice.kind === 'capacity') {
    const body = { check: 'Start with your check, then pick what’s next from your learning plans.', session: 'Start here, or pick another session from your learning plans.', alongside: 'Pick your next session from your learning plans. Your plan hasn’t changed.', none: 'Pick your next session from your learning plans. Your plan hasn’t changed.' }[context]
    return { title: 'Your plan has more sessions than Today can list', body, action: context === 'none' ? 'primary' : 'secondary' } as const
  }
  if (context === 'none') return { title: 'Today can’t list a session right now', body: 'Your plan hasn’t changed. You can pick a session from your learning plans.', action: 'primary' } as const
  return { title: null, body: 'Your other sessions are in your learning plans.', action: 'link' } as const
})

const id = useId()
</script>

<template>
  <div data-testid="learn-v2-plan-notice" :data-plan-notice="notice.kind" data-tone="neutral" class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background px-4 py-3 forced-colors:border-current">
    <div class="flex min-w-0 flex-1 basis-60 items-start gap-3">
      <MapIcon class="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-0">
        <p v-if="copy.title" :id="`${id}-title`" class="font-medium text-foreground">{{ copy.title }}</p>
        <p :id="`${id}-body`" :class="['text-sm leading-6', copy.title ? 'text-muted-foreground' : 'text-foreground']">{{ copy.body }}</p>
      </div>
    </div>
    <NuxtLink :to="notice.route" data-testid="learn-v2-plan-action" :aria-describedby="copy.title ? `${id}-title ${id}-body` : `${id}-body`" :class="styles[copy.action]">
      Open learning plans<ChevronRight v-if="copy.action === 'primary'" class="h-4 w-4 shrink-0" aria-hidden="true" />
    </NuxtLink>
  </div>
</template>
