/**
 * Module-load-pure Phase G capability flags, frozen policy versions, budget
 * ceilings, and additive collection inventory. Zero runtime dependencies so
 * ordinary Learn V2 / deletion / export paths short-circuit on
 * `HAS_PHASE_G_CAPABILITIES` with zero extra reads, index scans, or writes.
 */

export const LEARN_PHASE_G_CAPABILITIES = Object.freeze({
  discoveryWaterfall: false,
  sharedPublicSourceCache: false,
  curatedOerCatalog: false,
  nominatedUrlDiscovery: false,
  citationHopDiscovery: false,
  openDatabaseWikimedia: false,
  openDatabaseCrossref: false,
  freeWebSearch: false,
  paidOverflowExaLite: false,
  sharedReservationLedger: false,
} as const)

export type LearnPhaseGCapabilityKey = keyof typeof LEARN_PHASE_G_CAPABILITIES

/**
 * Module-load-pure companion to `Object.values(LEARN_PHASE_G_CAPABILITIES).some(Boolean)`.
 * Locked by unit tests to match the capability map verbatim.
 */
export const HAS_PHASE_G_CAPABILITIES = false

export const LEARN_PHASE_G_STORAGE_VERSION = 'learn-v2.phase-g-storage.v1' as const
export const LEARN_PHASE_G_WATERFALL_POLICY_VERSION = 'learn-v2.phase-g-waterfall.v1' as const
export const LEARN_PHASE_G_PROVENANCE_POLICY_VERSION = 'learn-v2.phase-g-provenance.v1' as const
export const LEARN_PHASE_G_LEDGER_POLICY_VERSION = 'learn-v2.phase-g-ledger.v1' as const

export const LEARN_PHASE_G_POLICY_VERSIONS = Object.freeze({
  storage: LEARN_PHASE_G_STORAGE_VERSION,
  waterfall: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
  provenance: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  ledger: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
} as const)

/**
 * Shared product-wide monthly search spend ceiling in micro-USD (USD 25.00 / mo).
 * Enforced transactionally before paid/possibly-paid discovery egress (ADR-0014).
 */
export const LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD = 25_000_000 as const

/**
 * Maximum possible charge per Exa Lite web discovery call in micro-USD
 * ($4.00 per 1,000 searches = $0.004 = 4,000 micro-USD).
 */
export const LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD = 4_000 as const

/**
 * Shared worst-case qualified charge floor per Exa Lite web discovery call
 * (ADR-0014 / M5). Paid Exa profiles below this floor are rejected at approval
 * and reservation time so reserve, dispatch, adapter, and settlement agree.
 */
export const EXA_QUALIFIED_WORST_CASE_MICRO_USD = LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD

export const LEARN_PHASE_G_CLEANUP_BATCH_SIZE = 8 as const

/**
 * Additive Phase G discovery & reservation ledger tables in `convex/schema.ts`.
 * `phaseGSearchBudgetPeriods`, `phaseGSearchProviderWindows`, and
 * `phaseGSearchLaneCounters` are product/provider accounting tables and are
 * intentionally excluded from learner personal exports.
 */
export const LEARN_PHASE_G_COLLECTIONS = Object.freeze([
  'phaseGSearchReservations',
  'phaseGSearchProviderWindows',
  'phaseGSearchBudgetPeriods',
  'phaseGSearchLaneCounters',
  'phaseGProviderProfiles',
  'phaseGProviderAccountStates',
  'phaseGProviderDispatchLeases',
  'phaseGSearchBillingEvidenceReceipts',
  'phaseGSearchRateEvents',
  'phaseGSearchAlerts',
  'phaseGSharedPublicSources',
  'phaseGSnapshotRightsKeys',
  'phaseGFolderlessVoids',
  'phaseGFolderlessSources',
] as const)

export type LearnPhaseGCollection = typeof LEARN_PHASE_G_COLLECTIONS[number]

const phaseGCollectionSet = new Set<string>(LEARN_PHASE_G_COLLECTIONS)

export function isLearnPhaseGCollection(value: string): value is LearnPhaseGCollection {
  return phaseGCollectionSet.has(value)
}
