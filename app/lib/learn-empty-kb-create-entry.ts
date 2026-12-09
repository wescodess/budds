import { defineAsyncComponent, type Component } from 'vue'

// Locked by unit test to HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall.
export const PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED: boolean = false

export const EmptyKbCreateEntry: Component | null = PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn/empty-kb-provenance/EmptyKbCreateEntry.vue'))
  : null
