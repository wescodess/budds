import { defineAsyncComponent, type Component } from 'vue'

// Locked default-off tree-shaking seam so off-mode builds emit zero code sandbox bundle chunks.
export const LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED = false as const

export const CodeSandboxQuietVoidSheetEntry: Component | null = LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn-v2/microlabs/CodeSandboxQuietVoidSheet.vue'))
  : null
