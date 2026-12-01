<script setup lang="ts">
import { STATUS, SYNTHETIC_ICON, TONE, type StatusKey } from './model'

const { status, synthetic = null } = defineProps<{ status: StatusKey, synthetic?: 'synthetic_only' | 'contains_synthetic' | null }>()
const meta = computed(() => STATUS[status])
const tone = computed(() => TONE[meta.value.tone])
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-1" :data-status="status">
    <UiBadge variant="outline" :class="['gap-1.5 font-inter', tone.border, tone.text]">
      <component :is="meta.icon" :class="['size-3', tone.icon]" aria-hidden="true" />
      {{ meta.label }}
    </UiBadge>
    <UiBadge
      v-if="synthetic"
      variant="outline"
      data-testid="baseline-synthetic-chip"
      class="gap-1.5 border-dashed border-warning/60 font-inter text-foreground"
    >
      <component :is="SYNTHETIC_ICON" class="size-3 text-warning" aria-hidden="true" />
      {{ synthetic === 'synthetic_only' ? 'Synthetic' : 'Includes synthetic' }}
    </UiBadge>
  </span>
</template>
