import { defineAsyncComponent, type Component } from 'vue'

// Locked default-off Phase F graded activities entry seam so off-mode builds tree-shake the chunk.
export const LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED = false as const

export const PhaseFGradedActivityEntry: Component | null = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn-v2/graded-activities/PhaseFGradedActivityEntry.vue'))
  : null
