import { defineAsyncComponent, type Component } from 'vue'

// Locked by unit test to HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop.
export const LEARN_M2_DAILY_LOOP_ENTRY_ENABLED = false

export const LearnM2DailyLoopEntry: Component | null = LEARN_M2_DAILY_LOOP_ENTRY_ENABLED
  ? defineAsyncComponent(() => import('~/components/learn/daily-loop/DailyLoopEntry.vue'))
  : null
