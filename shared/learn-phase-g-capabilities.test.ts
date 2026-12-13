import { describe, expect, test } from 'vitest'
import {
  EXA_QUALIFIED_WORST_CASE_MICRO_USD,
  HAS_PHASE_G_CAPABILITIES,
  isLearnPhaseGCollection,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CLEANUP_BATCH_SIZE,
  LEARN_PHASE_G_COLLECTIONS,
  LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD,
  LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
  LEARN_PHASE_G_POLICY_VERSIONS,
  LEARN_PHASE_G_STORAGE_VERSION,
} from './learn-phase-g-capabilities'

describe('Phase G default-off capability boundary (#642 dark-merge bar)', () => {
  test('ships every Phase G capability flag off and locks HAS_PHASE_G_CAPABILITIES', () => {
    expect(Object.isFrozen(LEARN_PHASE_G_CAPABILITIES)).toBe(true)
    expect(Object.values(LEARN_PHASE_G_CAPABILITIES).every(flag => flag === false)).toBe(true)
    expect(HAS_PHASE_G_CAPABILITIES).toBe(false)
    expect(HAS_PHASE_G_CAPABILITIES).toBe(Object.values(LEARN_PHASE_G_CAPABILITIES).some(Boolean))
  })

  test('locks frozen policy versions, $25/mo shared ceiling, and $0.004 Exa Lite cap', () => {
    expect(Object.isFrozen(LEARN_PHASE_G_POLICY_VERSIONS)).toBe(true)
    expect(LEARN_PHASE_G_STORAGE_VERSION).toBe('learn-v2.phase-g-storage.v1')
    expect(LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD).toBe(25_000_000)
    expect(LEARN_PHASE_G_EXA_LITE_MAX_CHARGE_MICRO_USD).toBe(4_000)
    expect(EXA_QUALIFIED_WORST_CASE_MICRO_USD).toBe(4_000)
    expect(LEARN_PHASE_G_CLEANUP_BATCH_SIZE).toBe(8)
  })

  test('freezes the Phase G collection inventory and validates membership', () => {
    expect(Object.isFrozen(LEARN_PHASE_G_COLLECTIONS)).toBe(true)
    expect(LEARN_PHASE_G_COLLECTIONS).toEqual([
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
    ])
    for (const table of LEARN_PHASE_G_COLLECTIONS) {
      expect(isLearnPhaseGCollection(table)).toBe(true)
    }
    expect(isLearnPhaseGCollection('searchReservations')).toBe(false)
    expect(isLearnPhaseGCollection('users')).toBe(false)
  })
})
