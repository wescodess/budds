<script setup lang="ts">
import { STATUS, TONE, type StatusKey } from './model'

const { status } = defineProps<{ status: StatusKey }>()
const meta = computed(() => STATUS[status])
const tone = computed(() => TONE[meta.value.tone])
</script>

<template>
  <UiBadge variant="outline" :data-status="status" :class="['gap-1.5 font-inter', tone.border, tone.text]">
    <component :is="meta.icon" :class="['size-3', tone.icon]" aria-hidden="true" />
    {{ meta.label }}
  </UiBadge>
</template>
