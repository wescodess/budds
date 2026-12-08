<script setup lang="ts">
import { useId } from 'vue'
import { ChevronRight, CircleAlert, Compass, Loader2, RotateCw } from '@lucide/vue'
import type { LearnDeepLinkRecoveryMode } from '~/utils/learn-deep-link-recovery'

withDefaults(defineProps<{
  mode: LearnDeepLinkRecoveryMode
  retrying?: boolean
  learnHref?: string
  learnLinkTestId?: string
  retryTestId?: string
}>(), {
  retrying: false,
  learnHref: '/app/learn',
  learnLinkTestId: 'learn-deep-link-back-to-learn',
  retryTestId: 'learn-deep-link-retry',
})

const emit = defineEmits<{
  retry: []
}>()

const id = useId()
const titleId = `${id}-title`

const focusRing = 'focus-visible:outline-2 focus-visible:outline-transparent focus-visible:outline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const primaryActionClass = `inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold leading-[1.4] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-65 motion-reduce:transition-none md:w-auto ${focusRing}`
const outlineActionClass = `inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-input bg-background px-[18px] py-2.5 text-sm font-medium leading-[1.4] text-foreground transition-colors hover:bg-secondary motion-reduce:transition-none md:w-auto ${focusRing}`
</script>

<template>
  <div
    class="mx-auto w-full max-w-3xl px-4 py-8 md:px-6 md:pt-14 md:pb-12"
    :data-recovery-mode="mode"
  >
    <p class="mb-3 font-inter text-xs font-medium leading-normal text-muted-foreground">
      Learn
    </p>

    <section
      :role="mode === 'error' ? 'alert' : 'status'"
      :data-tone="mode === 'unavailable' ? 'neutral' : undefined"
      :aria-labelledby="titleId"
      class="flex flex-col items-stretch justify-between gap-4 rounded-lg border border-border bg-card px-4 py-[18px] text-left forced-colors:border-current md:flex-row md:items-center md:gap-x-6 md:gap-y-5 md:px-6 md:py-5"
    >
      <div class="flex min-w-0 flex-1 items-start gap-3.5">
        <Compass
          v-if="mode === 'unavailable'"
          class="mt-0.5 size-5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <CircleAlert
          v-else
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-error)]"
          aria-hidden="true"
        />

        <div class="min-w-0">
          <h1
            :id="titleId"
            class="font-dm-sans text-lg font-semibold leading-[1.35] text-balance text-foreground"
          >
            {{ mode === 'unavailable' ? 'This study link isn’t available' : 'Couldn’t load this study link' }}
          </h1>
          <p class="mt-1 max-w-[48ch] text-sm leading-[1.6] text-pretty text-muted-foreground">
            {{
              mode === 'unavailable'
                ? 'This link can’t be opened from your account. Head back to Learn to open your study spaces.'
                : 'Something interrupted the connection while opening this page. Try again, or return to Learn.'
            }}
          </p>
        </div>
      </div>

      <div class="flex shrink-0 flex-col items-stretch gap-2.5 md:flex-row md:items-center">
        <template v-if="mode === 'unavailable'">
          <NuxtLink
            :to="learnHref"
            :data-testid="learnLinkTestId"
            :class="primaryActionClass"
          >
            <span>Back to Learn</span>
            <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
          </NuxtLink>
        </template>
        <template v-else>
          <button
            type="button"
            :disabled="retrying"
            :data-testid="retryTestId"
            :class="primaryActionClass"
            @click="emit('retry')"
          >
            <Loader2
              v-if="retrying"
              class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <RotateCw
              v-else
              class="size-4 shrink-0"
              aria-hidden="true"
            />
            <span>{{ retrying ? 'Checking link…' : 'Try again' }}</span>
          </button>
          <NuxtLink
            :to="learnHref"
            :data-testid="learnLinkTestId"
            :class="outlineActionClass"
          >
            <span>Back to Learn</span>
          </NuxtLink>
        </template>
      </div>
    </section>

    <p class="mt-3.5 pl-0.5 font-inter text-xs font-medium leading-normal text-muted-foreground">
      {{
        mode === 'unavailable'
          ? 'Your study spaces in Learn aren’t affected.'
          : 'Your saved progress stays intact while the connection recovers.'
      }}
    </p>
  </div>
</template>
