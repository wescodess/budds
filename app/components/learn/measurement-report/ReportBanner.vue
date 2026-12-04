<script setup lang="ts">
import type { Component } from 'vue'
import { TONE, type Tone } from './model'

const { live = true } = defineProps<{ tone: Tone, icon: Component, title: string, body: string, testid: string, live?: boolean }>()
</script>

<template>
  <div
    :role="!live ? undefined : tone === 'destructive' ? 'alert' : 'status'"
    :data-tone="tone === 'muted' ? 'neutral' : undefined"
    :data-testid="testid"
    :class="['grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1 rounded-2xl border bg-card px-5 py-4', TONE[tone].border]"
  >
    <component :is="icon" :class="['mt-0.5 size-4 shrink-0', TONE[tone].icon]" aria-hidden="true" />
    <div class="min-w-0">
      <p class="font-medium">{{ title }}</p>
      <p class="mt-0.5 text-sm text-foreground">{{ body }}</p>
      <slot />
    </div>
  </div>
</template>
