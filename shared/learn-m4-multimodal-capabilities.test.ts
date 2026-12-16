import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import {
  HAS_M4_MULTIMODAL_CAPABILITIES,
  LEARN_M4_MULTIMODAL_CAPABILITIES,
  LEARN_M4_MULTIMODAL_CLEANUP_BATCH_SIZE,
  LEARN_M4_MULTIMODAL_COLLECTIONS,
  LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS,
  LEARN_M4_MULTIMODAL_POLICY_VERSION,
  LEARN_M4_MULTIMODAL_STORAGE_VERSION,
  isLearnM4ActiveViewingVideoEnabled,
  isLearnM4AudioMilestoneLecturesEnabled,
  isLearnM4ConceptLabCacheEnabled,
  isLearnM4MaintenanceDrillsEnabled,
  isLearnM4MultimodalCollection,
  isLearnM4MultimodalStudioBackendEnabled,
  isLearnM4OralTeachBackEnabled,
} from './learn-m4-multimodal-capabilities'

describe('shared/learn-m4-multimodal-capabilities (default-off parity lock)', () => {
  test('locks all M4 Multimodal Studio capability flags and getters to literal false by default', () => {
    expect(Object.isFrozen(LEARN_M4_MULTIMODAL_CAPABILITIES)).toBe(true)
    expect(LEARN_M4_MULTIMODAL_CAPABILITIES).toEqual({
      studioBackend: false,
      audioMilestoneLectures: false,
      oralTeachBack: false,
      maintenanceDrills: false,
      activeViewingVideo: false,
      conceptLabCache: false,
    })
    expect(HAS_M4_MULTIMODAL_CAPABILITIES).toBe(false)
    expect(Object.values(LEARN_M4_MULTIMODAL_CAPABILITIES).some(Boolean)).toBe(HAS_M4_MULTIMODAL_CAPABILITIES)
    expect(isLearnM4MultimodalStudioBackendEnabled()).toBe(false)
    expect(isLearnM4AudioMilestoneLecturesEnabled()).toBe(false)
    expect(isLearnM4OralTeachBackEnabled()).toBe(false)
    expect(isLearnM4MaintenanceDrillsEnabled()).toBe(false)
    expect(isLearnM4ActiveViewingVideoEnabled()).toBe(false)
    expect(isLearnM4ConceptLabCacheEnabled()).toBe(false)
  })

  test('pins storage/policy versions, cleanup batch size, and child-first additive owner collections', () => {
    expect(LEARN_M4_MULTIMODAL_STORAGE_VERSION).toBe('learn-v2.m4-multimodal-storage.v1')
    expect(LEARN_M4_MULTIMODAL_POLICY_VERSION).toBe('learn-v2.m4-multimodal.v1')
    expect(LEARN_M4_MULTIMODAL_CLEANUP_BATCH_SIZE).toBe(8)
    expect(Object.isFrozen(LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS)).toBe(true)
    expect(LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS).toEqual([
      'learnM4MaintenanceDrillStates',
      'learnM4ConceptLabCache',
      'learnM4MultimodalArtifacts',
    ])
    expect(LEARN_M4_MULTIMODAL_COLLECTIONS).toHaveLength(3)
    for (const table of LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS) {
      expect(isLearnM4MultimodalCollection(table)).toBe(true)
    }
    expect(isLearnM4MultimodalCollection('users')).toBe(false)
  })

  test('remains strictly module-load-pure and evaluates backend/surface gates cleanly', () => {
    const sourcePath = fileURLToPath(new URL('./learn-m4-multimodal-capabilities.ts', import.meta.url))
    const originalSource = readFileSync(sourcePath, 'utf8')
    expect(originalSource).not.toMatch(/^\s*import\s/mu)
    expect(originalSource).not.toContain('process.env')
    expect(originalSource).not.toContain('convex/')

    const evaluate = (flags: Record<string, boolean>) => {
      let src = originalSource.replace(
        /(export const HAS_M4_MULTIMODAL_CAPABILITIES\s*=\s*)false/u,
        `$1${flags.hasAny ?? false}`,
      )
      for (const key of [
        'studioBackend',
        'audioMilestoneLectures',
        'oralTeachBack',
        'maintenanceDrills',
        'activeViewingVideo',
        'conceptLabCache',
      ]) {
        src = src.replace(new RegExp(`(${key}:\\s*)false`, 'u'), `$1${flags[key] ?? false}`)
      }
      const compiled = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText
      const mod = { exports: {} as Record<string, unknown> }
      vm.runInNewContext(compiled, { exports: mod.exports, module: mod })
      return {
        backend: (mod.exports.isLearnM4MultimodalStudioBackendEnabled as () => boolean)(),
        audio: (mod.exports.isLearnM4AudioMilestoneLecturesEnabled as () => boolean)(),
        oral: (mod.exports.isLearnM4OralTeachBackEnabled as () => boolean)(),
        drill: (mod.exports.isLearnM4MaintenanceDrillsEnabled as () => boolean)(),
        video: (mod.exports.isLearnM4ActiveViewingVideoEnabled as () => boolean)(),
        cache: (mod.exports.isLearnM4ConceptLabCacheEnabled as () => boolean)(),
      }
    }

    expect(evaluate({ hasAny: false, studioBackend: true, audioMilestoneLectures: true })).toEqual({
      backend: false,
      audio: false,
      oral: false,
      drill: false,
      video: false,
      cache: false,
    })
    expect(evaluate({ hasAny: true, studioBackend: true, audioMilestoneLectures: true, maintenanceDrills: true })).toEqual({
      backend: true,
      audio: true,
      oral: false,
      drill: true,
      video: false,
      cache: false,
    })
  })
})
