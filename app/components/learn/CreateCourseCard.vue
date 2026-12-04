<script setup lang="ts">
import { Plus } from '@lucide/vue'

defineEmits<{ create: [] }>()
</script>

<template>
  <button
    type="button"
    class="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-input bg-card p-5 text-muted-foreground transition-colors hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] motion-reduce:transition-none"
    data-testid="create-course-card"
    @click="$emit('create')"
  >
    <Plus class="size-6" aria-hidden="true" />
    <span class="text-sm font-medium text-foreground">Create Void</span>
  </button>
</template>
