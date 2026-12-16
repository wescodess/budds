import { defineAsyncComponent, type Component } from 'vue'

// Locked default-off tree-shaking seam so off-mode builds emit zero M4 Void host markup or chunks.
export const LEARN_M4_VOID_HOST_ENTRY_ENABLED = false as const

export const LearnM4VoidHostEntry: Component | null = LEARN_M4_VOID_HOST_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn-v2/m4-host/LearnM4VoidHostPanel.vue'))
  : null
