/**
 * Module-load-pure Milestone M2 Daily Loop capability flags, storage version,
 * and additive collection inventory. Zero runtime or environment dependencies
 * so ordinary Learn V2 / deletion / export / retirement paths short-circuit on
 * `HAS_M2_DAILY_LOOP_CAPABILITIES` with exact +0 off-mode parity.
 */

export const LEARN_M2_DAILY_LOOP_CAPABILITIES = Object.freeze({
  dailyLoop: false,
  expandingMaps: false,
  inSessionTutor: false,
} as const)

export const LEARN_M2_CAPABILITIES = LEARN_M2_DAILY_LOOP_CAPABILITIES

export type LearnM2DailyLoopCapabilityKey = keyof typeof LEARN_M2_DAILY_LOOP_CAPABILITIES
export type LearnM2CapabilityKey = keyof typeof LEARN_M2_CAPABILITIES

/**
 * Module-load-pure companion to `Object.values(LEARN_M2_DAILY_LOOP_CAPABILITIES).some(Boolean)`.
 * Locked by unit tests to match the capability map verbatim.
 */
export const HAS_M2_DAILY_LOOP_CAPABILITIES = false

/**
 * Module-load-pure companion to `LEARN_M2_CAPABILITIES.expandingMaps`.
 * Locked by unit tests to guarantee exact +0 off-mode parity when default-off.
 */
export const HAS_M2_EXPANDING_MAPS_CAPABILITY = false

export const LEARN_M2_DAILY_LOOP_STORAGE_VERSION = 'learn-v2.m2-daily-loop-storage.v1' as const
export const LEARN_M2_DAILY_LOOP_POLICY_VERSION = 'learn-v2.m2-daily-loop.v1' as const
export const LEARN_M2_EXPANDING_MAPS_POLICY_VERSION = 'learn-v2.m2-expanding-maps.v1' as const
export const LEARN_M2_TUTOR_POLICY_VERSION = 'learn-v2.m2-tutor.v1' as const
export const LEARN_M2_DAILY_LOOP_CLEANUP_BATCH_SIZE = 8 as const

export function isLearnM2ExpandingMapsEnabled(): boolean {
  return HAS_M2_EXPANDING_MAPS_CAPABILITY && LEARN_M2_CAPABILITIES.expandingMaps
}

/**
 * Child-first ordered additive M2 tables in `convex/schema.ts` for bounded
 * account deletion, owner personal export, and pilot retirement isolation.
 */
export const LEARN_M2_DAILY_LOOP_COLLECTIONS = Object.freeze([
  'learnSessionTutorTurns',
  'learnSessionWorkingState',
  'learnMisconceptionResolutions',
  'learnSubjectPortfolioProfiles',
  'learnWeeklyAvailabilityProfiles',
] as const)

export type LearnM2DailyLoopCollection = typeof LEARN_M2_DAILY_LOOP_COLLECTIONS[number]

const m2CollectionSet = new Set<string>(LEARN_M2_DAILY_LOOP_COLLECTIONS)

export function isLearnM2DailyLoopCollection(value: string): value is LearnM2DailyLoopCollection {
  return m2CollectionSet.has(value)
}
