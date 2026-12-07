<script setup lang="ts">
import { computed, useId } from 'vue'
import { ChevronRight, CircleAlert, CirclePause } from '@lucide/vue'
import type { TeachingReadFailure } from '~/composables/useTeachingQuery'
import {
  resolveOpenCheckNoticeModel,
  type OpenCheckNoticeActionVariant,
  type OpenCheckNoticeDensity,
} from '~/utils/learn-open-check-notice'

const props = withDefaults(defineProps<{
  failure: TeachingReadFailure
  density?: OpenCheckNoticeDensity
  anonymousShare?: boolean
}>(), {
  density: 'page',
  anonymousShare: false,
})

const model = computed(() => resolveOpenCheckNoticeModel({
  failure: props.failure,
  density: props.density,
  anonymousShare: props.anonymousShare,
}))

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const actionClasses: Record<OpenCheckNoticeActionVariant, string> = {
  primary: `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-primary px-5 py-2 text-sm font-semibold leading-[1.4] text-primary-foreground transition-opacity hover:opacity-90 motion-reduce:transition-none ${focusRing}`,
  secondary: `inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium leading-[1.4] text-foreground transition-colors hover:bg-accent hover:text-accent-foreground motion-reduce:transition-none ${focusRing}`,
  link: `inline-flex min-h-11 min-w-11 items-center gap-1 rounded-sm text-sm font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:decoration-accent ${focusRing}`,
  'link-sm': `inline-flex min-h-11 min-w-11 items-center gap-1 rounded-sm text-[13px] font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:decoration-accent ${focusRing}`,
}

const id = useId()

const describedBy = computed(() => {
  const ids = [`${id}-title`]
  if (model.value.topicLabel) ids.push(`${id}-topic`)
  if (model.value.body) ids.push(`${id}-body`)
  return ids.join(' ')
})
</script>

<template>
  <div
    v-if="density === 'compact'"
    role="status"
    :data-open-check-state="model.state"
    :data-open-check-density="density"
    class="mt-0.5 rounded-md border border-border bg-background px-2.5 pt-2.5 pb-0.5 text-left forced-colors:border-current"
    :class="{ 'pb-2.5': !model.action }"
  >
    <div class="flex items-start gap-2.5">
      <CirclePause
        v-if="model.icon === 'pause'"
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <CircleAlert
        v-else
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <p :id="`${id}-title`" class="font-inter text-xs font-medium leading-normal text-foreground">
          {{ model.headline }}
        </p>
        <p
          v-if="model.topicLabel"
          :id="`${id}-topic`"
          data-testid="open-check-topic"
          class="mt-0.5 break-words font-inter text-xs font-medium leading-normal text-muted-foreground"
        >
          {{ model.topicLabel }}
        </p>
        <p
          v-if="model.body"
          :id="`${id}-body`"
          class="mt-0.5 break-words font-inter text-xs font-medium leading-normal text-muted-foreground"
        >
          {{ model.body }}
        </p>
      </div>
    </div>
    <NuxtLink
      v-if="model.action"
      :to="model.action.href"
      :data-testid="model.action.kind === 'check' ? 'open-check-action-check' : 'open-check-action-today'"
      :aria-describedby="describedBy"
      :class="['mt-0.5', actionClasses[model.action.variant]]"
    >
      {{ model.action.label }}
    </NuxtLink>
  </div>

  <div
    v-else-if="density === 'embedded'"
    role="status"
    :data-open-check-state="model.state"
    :data-open-check-density="density"
    class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2 border-t border-border pt-3 text-left forced-colors:border-current"
  >
    <div class="flex min-w-0 flex-[1_1_12.5rem] items-start gap-2.5">
      <CirclePause
        v-if="model.icon === 'pause'"
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <CircleAlert
        v-else
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <p :id="`${id}-title`" class="text-sm font-semibold leading-[1.45] text-foreground">
          {{ model.headline }}
        </p>
        <p
          v-if="model.body"
          :id="`${id}-body`"
          class="break-words text-[13px] leading-normal text-muted-foreground"
        >
          {{ model.body }}
        </p>
      </div>
    </div>
    <NuxtLink
      v-if="model.action"
      :to="model.action.href"
      :data-testid="model.action.kind === 'check' ? 'open-check-action-check' : 'open-check-action-today'"
      :aria-describedby="describedBy"
      :class="['shrink-0', actionClasses[model.action.variant]]"
    >
      {{ model.action.label }}
    </NuxtLink>
  </div>

  <div
    v-else
    role="status"
    :data-open-check-state="model.state"
    :data-open-check-density="density"
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3.5 rounded-lg border border-border bg-background px-4 py-3.5 text-left forced-colors:border-current"
  >
    <div class="flex min-w-0 flex-[1_1_15rem] items-start gap-3">
      <CirclePause
        v-if="model.icon === 'pause'"
        class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <CircleAlert
        v-else
        class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <div class="min-w-0 space-y-1">
        <p :id="`${id}-title`" class="text-sm font-semibold leading-[1.45] text-foreground">
          {{ model.headline }}
        </p>
        <p
          v-if="model.topicLabel"
          :id="`${id}-topic`"
          data-testid="open-check-topic"
          class="break-words text-sm font-medium leading-normal text-foreground"
        >
          {{ model.topicLabel }}
        </p>
        <p
          v-if="model.body"
          :id="`${id}-body`"
          class="text-sm leading-[1.55] text-muted-foreground"
        >
          {{ model.body }}
        </p>
      </div>
    </div>
    <div v-if="model.action" class="shrink-0">
      <NuxtLink
        :to="model.action.href"
        :data-testid="model.action.kind === 'check' ? 'open-check-action-check' : 'open-check-action-today'"
        :aria-describedby="describedBy"
        :class="actionClasses[model.action.variant]"
      >
        {{ model.action.label }}
        <ChevronRight
          v-if="model.action.variant === 'primary'"
          class="size-4 shrink-0"
          aria-hidden="true"
        />
      </NuxtLink>
    </div>
  </div>
</template>
