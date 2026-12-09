import { defineAsyncComponent, type Component } from 'vue'

export const phaseGEmptyKbEnabled = true
export const EmptyKbCreateEntry: Component | null = defineAsyncComponent(
  () => import('~/components/learn/empty-kb-provenance/EmptyKbCreateEntry.vue'),
)
