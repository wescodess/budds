// Locked by unit test to HAS_M4_PHASE_F_CAPABILITIES
// (LEARN_M4_PHASE_F_CAPABILITIES.nextMovePlanner || LEARN_M4_PHASE_F_CAPABILITIES.milestoneSequencingExperiment)
// so off-mode builds emit zero Phase F planner or shared-contract chunks.
export const LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED = false as const

export const loadLearnM4PhaseFPlanner = LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED
  ? () => import('~/composables/useLearnM4PhaseFPlanner')
  : null
