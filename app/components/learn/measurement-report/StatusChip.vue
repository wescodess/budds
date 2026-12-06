<script setup lang="ts">
import { FlaskConical } from '@lucide/vue'
import { STATUS, TONE, type StatusKey } from './model'

const { status, synthetic = false } = defineProps<{ status: StatusKey, synthetic?: boolean }>()
const meta = computed(() => STATUS[status])
const tone = computed(() => TONE[meta.value.tone])
</script>

<template>
  <span v-if="synthetic" class="inline-flex flex-wrap items-center gap-1">
    <UiBadge variant="outline" :data-status="status" :class="['gap-1.5 font-inter', tone.border, tone.text]">
      <component :is="meta.icon" :class="['size-3', tone.icon]" aria-hidden="true" />
      {{ meta.label }}
    </UiBadge>
    <UiBadge variant="outline" class="gap-1.5 border-dashed border-warning/60 font-inter text-foreground" data-testid="baseline-synthetic-chip">
      <FlaskConical class="size-3 text-warning" aria-hidden="true" />
      Synthetic
    </UiBadge>
  </span>
  <UiBadge v-else variant="outline" :data-status="status" :class="['gap-1.5 font-inter', tone.border, tone.text]">
    <component :is="meta.icon" :class="['size-3', tone.icon]" aria-hidden="true" />
    {{ meta.label }}
  </UiBadge>
</template>
