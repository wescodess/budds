<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { AlertCircle, Check, CheckCircle2 } from '@lucide/vue'
import type { M2ResumePhase } from '#shared/learn-m2-timetable'
import {
  MC_BTN_OUTLINE,
  MC_BTN_PRIMARY,
  MC_FOCUS_RING,
  formatMinutesLabel,
  formatPhaseReceiptLabel,
} from '~/utils/learn-in-session-tutor'

withDefaults(defineProps<{
  resumePhase: M2ResumePhase
  activeMinutes: number
  draftSaveLabel: string
  pending?: boolean
  checkingAccess?: boolean
  confirmed?: boolean
  error?: string | null
}>(), {
  pending: false,
  checkingAccess: false,
  confirmed: false,
  error: null,
})

const emit = defineEmits<{
  'confirm-exit': []
  'cancel-exit': []
  'leave-to-today': []
}>()

const headingRef = ref<HTMLElement | null>(null)
const confirmedRef = ref<HTMLElement | null>(null)

async function focusHeading() {
  await nextTick()
  headingRef.value?.focus()
}

async function focusConfirmedNotice() {
  await nextTick()
  confirmedRef.value?.focus()
}

defineExpose({
  focusHeading,
  focusConfirmedNotice,
})
</script>

<template>
  <div
    role="region"
    aria-labelledby="tutor-exit-heading"
    data-testid="tutor-exit-panel"
    class="flex min-w-0 flex-col gap-4"
  >
    <div class="flex flex-col gap-1.5">
      <h2
        id="tutor-exit-heading"
        ref="headingRef"
        tabindex="-1"
        :class="`rounded font-dm-sans text-lg font-semibold leading-[1.4] text-foreground [overflow-wrap:anywhere] ${MC_FOCUS_RING}`"
      >
        Save and pause this session?
      </h2>
      <p class="text-sm leading-[1.62] text-foreground [overflow-wrap:anywhere]">
        Ending partway through never loses work or penalizes your progress. Resume from Today right where you stopped.
      </p>
    </div>

    <ul class="flex list-none flex-col divide-y divide-border border-y border-border">
      <li class="flex items-start gap-2.5 py-2.5">
        <Check class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium text-foreground">
            Session phase preserved
          </p>
          <p
            data-testid="tutor-exit-phase-preview"
            class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
          >
            {{ formatPhaseReceiptLabel(resumePhase) }}
          </p>
        </div>
      </li>
      <li class="flex items-start gap-2.5 py-2.5">
        <Check class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium text-foreground">
            Working draft saved
          </p>
          <p
            data-testid="tutor-exit-draft-preview"
            class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
          >
            {{ draftSaveLabel }}
          </p>
        </div>
      </li>
      <li class="flex items-start gap-2.5 py-2.5">
        <Check class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium text-foreground">
            Active study time logged
          </p>
          <p
            data-testid="tutor-exit-time-preview"
            class="font-inter text-xs font-medium tabular-nums text-muted-foreground"
          >
            {{ formatMinutesLabel(activeMinutes) }} recorded
          </p>
        </div>
      </li>
    </ul>

    <div
      v-if="error"
      role="alert"
      data-testid="tutor-exit-error"
      class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-error)] bg-background px-3.5 py-3"
    >
      <AlertCircle class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
      <p class="font-inter text-xs font-medium leading-[1.45] text-foreground [overflow-wrap:anywhere]">
        {{ error }}
      </p>
    </div>

    <div
      v-if="confirmed"
      role="status"
      data-testid="tutor-exit-done-notice"
      class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 border-l-green-700 bg-background px-3.5 py-3 dark:border-l-green-400"
    >
      <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
      <p
        ref="confirmedRef"
        tabindex="-1"
        :class="`rounded font-inter text-xs font-medium leading-[1.45] text-foreground [overflow-wrap:anywhere] ${MC_FOCUS_RING}`"
      >
        Session paused and saved. Safe to leave or resume anytime.
      </p>
    </div>

    <div class="flex flex-col gap-2">
      <button
        v-if="!confirmed"
        type="button"
        data-testid="tutor-confirm-exit-btn"
        :disabled="pending || checkingAccess"
        :class="`${MC_BTN_PRIMARY} w-full`"
        @click="emit('confirm-exit')"
      >
        {{ pending ? 'Saving session…' : 'Save and exit to Today' }}
      </button>
      <button
        v-else
        type="button"
        data-testid="tutor-leave-today-btn"
        :class="`${MC_BTN_PRIMARY} w-full`"
        @click="emit('leave-to-today')"
      >
        Return to Today
      </button>
      <button
        type="button"
        data-testid="tutor-cancel-exit-btn"
        :disabled="pending"
        :class="`${MC_BTN_OUTLINE} w-full`"
        @click="emit('cancel-exit')"
      >
        Keep studying
      </button>
    </div>
  </div>
</template>
