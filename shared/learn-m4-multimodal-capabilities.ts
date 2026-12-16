/**
 * Module-load-pure Milestone M4-05B Multimodal Studio capability flags and
 * additive owner collection inventory (`+0` off-mode parity; zero Convex/Vue/env imports).
 */
export const LEARN_M4_MULTIMODAL_CAPABILITIES = Object.freeze({
  studioBackend: false,
  audioMilestoneLectures: false,
  oralTeachBack: false,
  maintenanceDrills: false,
  activeViewingVideo: false,
  conceptLabCache: false,
} as const)

export type LearnM4MultimodalCapabilityKey = keyof typeof LEARN_M4_MULTIMODAL_CAPABILITIES
export const HAS_M4_MULTIMODAL_CAPABILITIES = false as const
export const LEARN_M4_MULTIMODAL_STORAGE_VERSION = 'learn-v2.m4-multimodal-storage.v1' as const
export const LEARN_M4_MULTIMODAL_POLICY_VERSION = 'learn-v2.m4-multimodal.v1' as const
export const LEARN_M4_MULTIMODAL_CLEANUP_BATCH_SIZE = 8 as const

export const isLearnM4MultimodalStudioBackendEnabled = (): boolean => HAS_M4_MULTIMODAL_CAPABILITIES && LEARN_M4_MULTIMODAL_CAPABILITIES.studioBackend
export const isLearnM4AudioMilestoneLecturesEnabled = (): boolean => isLearnM4MultimodalStudioBackendEnabled() && LEARN_M4_MULTIMODAL_CAPABILITIES.audioMilestoneLectures
export const isLearnM4OralTeachBackEnabled = (): boolean => isLearnM4MultimodalStudioBackendEnabled() && LEARN_M4_MULTIMODAL_CAPABILITIES.oralTeachBack
export const isLearnM4MaintenanceDrillsEnabled = (): boolean => isLearnM4MultimodalStudioBackendEnabled() && LEARN_M4_MULTIMODAL_CAPABILITIES.maintenanceDrills
export const isLearnM4ActiveViewingVideoEnabled = (): boolean => isLearnM4MultimodalStudioBackendEnabled() && LEARN_M4_MULTIMODAL_CAPABILITIES.activeViewingVideo
export const isLearnM4ConceptLabCacheEnabled = (): boolean => isLearnM4MultimodalStudioBackendEnabled() && LEARN_M4_MULTIMODAL_CAPABILITIES.conceptLabCache

export const LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS = Object.freeze([
  'learnM4MaintenanceDrillStates',
  'learnM4ConceptLabCache',
  'learnM4MultimodalArtifacts',
] as const)

export type LearnM4MultimodalOwnerCollection = typeof LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS[number]
export const LEARN_M4_MULTIMODAL_COLLECTIONS = LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS
export type LearnM4MultimodalCollection = typeof LEARN_M4_MULTIMODAL_COLLECTIONS[number]

const m4MultimodalCollectionSet = new Set<string>(LEARN_M4_MULTIMODAL_COLLECTIONS)
export const isLearnM4MultimodalCollection = (value: string): value is LearnM4MultimodalCollection => m4MultimodalCollectionSet.has(value)
