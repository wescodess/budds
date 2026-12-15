import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import {
  HAS_M3_HARNESS_CAPABILITIES,
  HAS_M3_STARTER_TRACK_CAPABILITIES,
  LEARN_M3_DATA_EXPORT_EXCLUDED_COLLECTIONS,
  LEARN_M3_HARNESS_CAPABILITIES,
  LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE,
  LEARN_M3_HARNESS_COLLECTIONS,
  LEARN_M3_HARNESS_OWNER_COLLECTIONS,
  LEARN_M3_HARNESS_POLICY_VERSION,
  LEARN_M3_HARNESS_STORAGE_VERSION,
  LEARN_M3_STARTER_TRACK_CAPABILITIES,
  LEARN_M3_STARTER_TRACK_POLICY_VERSION,
  isLearnM3ByokVaultEnabled,
  isLearnM3HarnessCollection,
  isLearnM3HarnessEnabled,
  isLearnM3HarnessOwnerCollection,
  isLearnM3RemoteMcpEnabled,
  isLearnM3StarterTrackEnrollmentEnabled,
} from './learn-m3-capabilities'
import { PERSONAL_EXPORT_COLLECTIONS } from '../convex/lib/learnV2PersonalExportCollections'

describe('shared/learn-m3-capabilities (default-off parity lock)', () => {
  test('locks all M3 harness capability flags and getters to literal false by default', () => {
    expect(Object.isFrozen(LEARN_M3_HARNESS_CAPABILITIES)).toBe(true)
    expect(LEARN_M3_HARNESS_CAPABILITIES).toEqual({
      harnessPreferences: false,
      remoteMcp: false,
      byokVault: false,
    })
    expect(HAS_M3_HARNESS_CAPABILITIES).toBe(false)
    expect(Object.values(LEARN_M3_HARNESS_CAPABILITIES).some(Boolean)).toBe(HAS_M3_HARNESS_CAPABILITIES)
    expect(isLearnM3HarnessEnabled()).toBe(false)
    expect(isLearnM3RemoteMcpEnabled()).toBe(false)
    expect(isLearnM3ByokVaultEnabled()).toBe(false)

    expect(Object.isFrozen(LEARN_M3_STARTER_TRACK_CAPABILITIES)).toBe(true)
    expect(LEARN_M3_STARTER_TRACK_CAPABILITIES).toEqual({
      starterTrackEnrollment: false,
    })
    expect(HAS_M3_STARTER_TRACK_CAPABILITIES).toBe(false)
    expect(LEARN_M3_STARTER_TRACK_POLICY_VERSION).toBe('learn-v2.m3-starter-tracks.v1')
    expect(isLearnM3StarterTrackEnrollmentEnabled()).toBe(false)
  })

  test('pins storage/policy versions, cleanup batch size, and additive collection inventories', () => {
    expect(LEARN_M3_HARNESS_STORAGE_VERSION).toBe('learn-v2.m3-harness-storage.v1')
    expect(LEARN_M3_HARNESS_POLICY_VERSION).toBe('learn-v2.m3-harness.v1')
    expect(LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE).toBe(8)

    expect(Object.isFrozen(LEARN_M3_HARNESS_OWNER_COLLECTIONS)).toBe(true)
    expect(LEARN_M3_HARNESS_OWNER_COLLECTIONS).toHaveLength(7)
    expect(LEARN_M3_HARNESS_COLLECTIONS).toHaveLength(8)

    for (const table of LEARN_M3_HARNESS_OWNER_COLLECTIONS) {
      expect(isLearnM3HarnessOwnerCollection(table)).toBe(true)
      expect(isLearnM3HarnessCollection(table)).toBe(true)
    }
    expect(isLearnM3HarnessOwnerCollection('learnM3OAuthClients')).toBe(false)
    expect(isLearnM3HarnessCollection('learnM3OAuthClients')).toBe(true)
    expect(isLearnM3HarnessCollection('users')).toBe(false)
  })

  test('keeps every M3 collection strictly excluded from PERSONAL_EXPORT_COLLECTIONS', () => {
    const exportSet = new Set<string>(PERSONAL_EXPORT_COLLECTIONS)
    expect(LEARN_M3_DATA_EXPORT_EXCLUDED_COLLECTIONS).toEqual(LEARN_M3_HARNESS_COLLECTIONS)
    for (const table of LEARN_M3_DATA_EXPORT_EXCLUDED_COLLECTIONS) {
      expect(exportSet.has(table), `${table} must never be included in PERSONAL_EXPORT_COLLECTIONS`).toBe(false)
    }
  })

  test('evaluates single-flag combinations strictly independently through the real production predicate helpers', () => {
    const sourcePath = fileURLToPath(new URL('./learn-m3-capabilities.ts', import.meta.url))
    const originalSource = readFileSync(sourcePath, 'utf8')

    expect(originalSource).toMatch(/harnessPreferences:\s*false/u)
    expect(originalSource).toMatch(/remoteMcp:\s*false/u)
    expect(originalSource).toMatch(/byokVault:\s*false/u)
    expect(originalSource).toMatch(/export const HAS_M3_HARNESS_CAPABILITIES\s*=\s*false/u)
    expect(originalSource).toMatch(/starterTrackEnrollment:\s*false/u)
    expect(originalSource).toMatch(/export const HAS_M3_STARTER_TRACK_CAPABILITIES\s*=\s*false/u)

    const evaluateProductionPredicates = (flags: {
      hasAny: boolean
      harnessPreferences: boolean
      remoteMcp: boolean
      byokVault: boolean
    }) => {
      const substitutedSource = originalSource
        .replace(/(harnessPreferences:\s*)false/u, `$1${flags.harnessPreferences}`)
        .replace(/(remoteMcp:\s*)false/u, `$1${flags.remoteMcp}`)
        .replace(/(byokVault:\s*)false/u, `$1${flags.byokVault}`)
        .replace(/(export const HAS_M3_HARNESS_CAPABILITIES\s*=\s*)false/u, `$1${flags.hasAny}`)

      const compiled = ts.transpileModule(substitutedSource, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText

      const mod = { exports: {} as Record<string, unknown> }
      vm.runInNewContext(compiled, { exports: mod.exports, module: mod })

      const isHarness = mod.exports.isLearnM3HarnessEnabled as () => boolean
      const isRemoteMcp = mod.exports.isLearnM3RemoteMcpEnabled as () => boolean
      const isByokVault = mod.exports.isLearnM3ByokVaultEnabled as () => boolean

      return {
        harness: isHarness(),
        remoteMcp: isRemoteMcp(),
        byokVault: isByokVault(),
      }
    }

    expect(evaluateProductionPredicates({ hasAny: false, harnessPreferences: false, remoteMcp: false, byokVault: false })).toEqual({
      harness: isLearnM3HarnessEnabled(),
      remoteMcp: isLearnM3RemoteMcpEnabled(),
      byokVault: isLearnM3ByokVaultEnabled(),
    })
    expect(evaluateProductionPredicates({ hasAny: true, harnessPreferences: true, remoteMcp: false, byokVault: false })).toEqual({
      harness: true,
      remoteMcp: false,
      byokVault: false,
    })
    expect(evaluateProductionPredicates({ hasAny: true, harnessPreferences: false, remoteMcp: true, byokVault: false })).toEqual({
      harness: false,
      remoteMcp: true,
      byokVault: false,
    })
    expect(evaluateProductionPredicates({ hasAny: true, harnessPreferences: false, remoteMcp: false, byokVault: true })).toEqual({
      harness: false,
      remoteMcp: false,
      byokVault: true,
    })
    expect(evaluateProductionPredicates({ hasAny: false, harnessPreferences: true, remoteMcp: true, byokVault: true })).toEqual({
      harness: false,
      remoteMcp: false,
      byokVault: false,
    })
  })
})
