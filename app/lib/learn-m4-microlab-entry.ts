import { defineAsyncComponent, type Component } from 'vue'

// Locked default-off tree-shaking seam so off-mode builds emit zero micro-lab bundle chunks.
export const LEARN_M4_MICROLAB_ENTRY_ENABLED = false as const

export const MicroLabQuietVoidSheetEntry: Component | null = LEARN_M4_MICROLAB_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn-v2/microlabs/MicroLabQuietVoidSheet.vue'))
  : null

export const loadLearnM4MicroLabTemplates = LEARN_M4_MICROLAB_ENTRY_ENABLED
  ? () => import('#shared/learn-m4-microlabs')
  : null
