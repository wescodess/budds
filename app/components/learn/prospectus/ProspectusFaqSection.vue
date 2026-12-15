<script setup lang="ts">
import { ChevronDown } from '@lucide/vue'
import {
  PROSPECTUS_FAQ_ITEMS,
  PROSPECTUS_FOCUS_RING,
} from '~/utils/learn-m3-prospectus'
</script>

<template>
  <section
    id="faq-section"
    aria-labelledby="faq-heading"
    data-testid="prospectus-faq-section"
    class="border-b border-border py-7 sm:py-9"
  >
    <div class="mx-auto w-full max-w-[1120px] px-3.5 sm:px-6">
      <div class="mb-4">
        <h2
          id="faq-heading"
          class="break-words text-2xl font-bold leading-tight tracking-tight text-foreground"
        >
          Questions learners ask before starting
        </h2>
      </div>

      <div class="border-t border-border">
        <details
          v-for="item in PROSPECTUS_FAQ_ITEMS"
          :key="item.id"
          :open="item.defaultOpen"
          :data-testid="`prospectus-faq-${item.id}`"
          class="group border-b border-border"
        >
          <summary
            class="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-1 py-3.5 text-[15px] font-semibold text-foreground marker:content-none [&::-webkit-details-marker]:hidden"
            :class="PROSPECTUS_FOCUS_RING"
          >
            <span class="min-w-0 flex-1 break-words">{{ item.question }}</span>
            <ChevronDown
              class="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </summary>
          <p class="max-w-[72ch] break-words px-1 pb-4 text-sm text-muted-foreground">
            {{ item.answer }}
          </p>
        </details>
      </div>
    </div>
  </section>
</template>
