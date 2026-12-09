<script setup lang="ts">
import { CircleAlert } from '@lucide/vue'
import {
  HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_GHOST,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
} from '~/utils/learn-how-youre-learning'

const props = withDefaults(defineProps<{
  open: boolean
  stripId: string
  tone?: 'attention' | 'error' | 'success'
  headline: string
  consequence: string
  confirmLabel: string
  confirmVariant?: 'outline' | 'danger'
  pending?: boolean
  pendingLabel?: string
  error?: string | null
  successHeadline?: string | null
  successBody?: string | null
}>(), {
  tone: 'attention',
  confirmVariant: 'outline',
  pending: false,
  pendingLabel: 'Working…',
  error: null,
  successHeadline: null,
  successBody: null,
})

const emit = defineEmits<{
  confirm: []
  dismiss: []
}>()

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !props.pending) {
    event.stopPropagation()
    emit('dismiss')
  }
}
</script>

<template>
  <div
    v-if="open"
    :id="stripId"
    :data-testid="stripId"
    role="region"
    :aria-label="headline"
    tabindex="-1"
    :class="[
      'mt-3 flex min-w-0 flex-col gap-2 rounded-r-lg border-l-2 bg-background px-3.5 py-3 forced-colors:border-current',
      successHeadline
        ? 'border-[var(--learn-success)]'
        : tone === 'error'
          ? 'border-[var(--learn-error)]'
          : 'border-[var(--learn-attention)]',
    ]"
    @keydown="onKeydown"
  >
    <div aria-live="polite" class="flex min-w-0 flex-col gap-1.5">
      <template v-if="successHeadline">
        <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
          {{ successHeadline }}
        </p>
        <p
          v-if="successBody"
          class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ successBody }}
        </p>
        <slot name="outcome" />
        <div class="pt-1">
          <button
            type="button"
            :data-testid="`${stripId}-close`"
            :class="HOW_YOURE_LEARNING_BUTTON_GHOST"
            @click="emit('dismiss')"
          >
            Done
          </button>
        </div>
      </template>

      <template v-else>
        <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
          {{ headline }}
        </p>
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
          {{ consequence }}
        </p>

        <div
          v-if="error"
          role="alert"
          :data-testid="`${stripId}-error`"
          class="flex min-w-0 items-start gap-2"
        >
          <CircleAlert
            class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]"
            aria-hidden="true"
          />
          <p class="font-inter text-xs font-medium leading-normal text-foreground break-words [overflow-wrap:anywhere]">
            {{ error }}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            :data-testid="`${stripId}-confirm`"
            :disabled="pending"
            :class="confirmVariant === 'danger' ? HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE : HOW_YOURE_LEARNING_BUTTON_OUTLINE"
            @click="emit('confirm')"
          >
            {{ pending ? pendingLabel : confirmLabel }}
          </button>
          <button
            type="button"
            :data-testid="`${stripId}-cancel`"
            :disabled="pending"
            :class="HOW_YOURE_LEARNING_BUTTON_GHOST"
            @click="emit('dismiss')"
          >
            Cancel
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
