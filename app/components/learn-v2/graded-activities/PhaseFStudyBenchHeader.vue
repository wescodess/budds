<script setup lang="ts">
import { ArrowLeft, Lock } from '@lucide/vue'
import type { PhaseFOpportunityMode } from '~/utils/learn-phase-f-graded-activity'

const props = defineProps<{
  subjectTitle: string
  sessionTitle: string
  opportunityMode: PhaseFOpportunityMode
  isScored: boolean
  leaveDisabled: boolean
}>()

const emit = defineEmits<{
  leave: []
}>()
</script>

<template>
  <header
    data-testid="phase-f-study-bench-header"
    class="border-b border-border bg-background"
  >
    <div class="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-x-[18px] gap-y-2.5 px-3 py-2.5 sm:px-6 sm:py-3">
      <div class="order-1 flex min-w-0 flex-1 basis-[180px] items-center gap-2.5 min-[880px]:basis-[260px]">
        <span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        <div class="min-w-0">
          <p
            data-testid="phase-f-header-eyebrow"
            class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground"
          >
            {{ props.opportunityMode === 'test_only' ? `Test-only check · ${props.subjectTitle}` : `Today · ${props.subjectTitle}` }}
          </p>
          <p
            data-testid="phase-f-header-session-title"
            class="break-words font-dm-sans text-sm font-semibold text-foreground"
          >
            {{ props.sessionTitle }}
          </p>
        </div>
      </div>

      <ol
        v-if="props.opportunityMode === 'standard'"
        data-testid="phase-f-step-strip"
        aria-label="Session progress"
        class="order-3 flex basis-full flex-wrap items-center gap-1.5 min-[880px]:order-2 min-[880px]:basis-auto"
      >
        <li class="inline-flex items-center gap-1.5 font-inter text-xs font-medium text-muted-foreground">
          <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" />
          <span>Study</span>
        </li>
        <li class="text-muted-foreground/60" aria-hidden="true">›</li>
        <li
          data-testid="phase-f-step-graded"
          :aria-current="props.isScored ? undefined : 'step'"
          :class="[
            'inline-flex items-center gap-1.5 font-inter text-xs',
            props.isScored ? 'font-medium text-muted-foreground' : 'font-semibold text-foreground',
          ]"
        >
          <span
            :class="[
              'size-[7px] shrink-0 rounded-full',
              props.isScored ? 'bg-green-700 dark:bg-green-400' : 'bg-primary',
            ]"
            aria-hidden="true"
          />
          <span>Graded activity</span>
        </li>
        <li class="text-muted-foreground/60" aria-hidden="true">›</li>
        <li
          data-testid="phase-f-step-next"
          :aria-current="props.isScored ? 'step' : undefined"
          :class="[
            'inline-flex items-center gap-1.5 font-inter text-xs',
            props.isScored ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground',
          ]"
        >
          <span
            :class="[
              'size-[7px] shrink-0 rounded-full',
              props.isScored ? 'bg-primary' : 'bg-border',
            ]"
            aria-hidden="true"
          />
          <span>Next teaching</span>
        </li>
      </ol>

      <span
        v-else
        data-testid="phase-f-test-only-pill"
        class="order-3 inline-flex items-center gap-1.5 rounded-lg border border-input bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground min-[880px]:order-2"
      >
        <Lock class="size-3.5 shrink-0" aria-hidden="true" />
        <span>Test-only check</span>
      </span>

      <button
        type="button"
        data-testid="phase-f-leave-button"
        :disabled="props.leaveDisabled"
        class="order-2 inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none min-[880px]:order-3"
        @click="emit('leave')"
      >
        <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
        <span>Leave</span>
      </button>
    </div>
  </header>
</template>
