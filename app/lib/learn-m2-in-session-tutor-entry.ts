import { defineAsyncComponent, type Component } from 'vue'

// Locked by unit test to isLearnM2TutorEnabled() so off-mode builds tree-shake the entry chunk.
export const LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED: boolean = false

export const InSessionTutorEntry: Component | null = LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn/in-session-tutor/InSessionTutorEntry.vue'))
  : null
