import { defineAsyncComponent, type Component } from 'vue'

// Locked default-off tree-shaking seam so off-mode builds emit zero multimodal studio bundle chunks.
export const LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED = false as const

export const MultimodalStudioQuietVoidFolioEntry: Component | null = LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn-v2/multimodal/MultimodalStudioQuietVoidFolio.vue'))
  : null

export const loadLearnM4MultimodalStudioLive = LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
  ? () => import('~/composables/useLearnM4MultimodalStudioLive')
  : null
