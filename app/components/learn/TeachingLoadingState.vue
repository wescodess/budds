<script setup lang="ts">
import { Loader2 } from '@lucide/vue'

defineProps<{
  label: string
}>()
</script>

<template>
  <div class="w-full space-y-2.5 text-left">
    <div
      role="status"
      class="flex items-center gap-2.5 rounded-lg border border-border bg-background px-3.5 py-3 forced-colors:border-current"
    >
      <Loader2
        class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span class="text-sm font-semibold leading-[1.45] text-foreground">{{ label }}</span>
    </div>
    <div class="space-y-2" aria-hidden="true">
      <div class="h-16 rounded-md border border-border bg-muted" />
      <div class="h-16 rounded-md border border-border bg-muted" />
    </div>
  </div>
</template>
