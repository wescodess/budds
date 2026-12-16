import {
  computed,
  effectScope,
  inject,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type EffectScope,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { Id } from '~~/convex/_generated/dataModel'
import type { MicroLabTemplateEnvelope, PublicMicroLabTemplate } from '#shared/learn-m4-microlabs'
import type { WasmLabTemplateEnvelope } from '#shared/learn-m4-wasm-sandbox'
import type { LearnM4MultimodalStudioController } from '~/composables/useLearnM4MultimodalStudio'
import type {
  LiveMultimodalConvexClientLike,
  useLearnM4MultimodalStudioLive,
} from '~/composables/useLearnM4MultimodalStudioLive'
import {
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED,
  loadLearnM4MultimodalStudioLive,
} from '~/lib/learn-m4-multimodal-entry'
import {
  LEARN_M4_MICROLAB_ENTRY_ENABLED,
  loadLearnM4MicroLabTemplates,
} from '~/lib/learn-m4-microlab-entry'
import {
  LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
  loadLearnM4CodeSandboxTemplates,
} from '~/lib/learn-m4-code-sandbox-entry'

export type LearnM4VoidSurfaceId = 'studio' | 'microlab' | 'code_sandbox'

export interface VoidHostSourceLike {
  readonly lifecycle?: string
  readonly originalUrl?: string | null
}

export interface VoidMicroLabOption {
  readonly id: string
  readonly title: string
  readonly source: 'cached' | 'reference'
  readonly template: PublicMicroLabTemplate | MicroLabTemplateEnvelope
}

export interface VoidCodeSandboxOption {
  readonly id: string
  readonly title: string
  readonly runtime: string
  readonly template: WasmLabTemplateEnvelope
}

type LiveMultimodalStudioInstance = ReturnType<typeof useLearnM4MultimodalStudioLive>

export interface CreateLearnM4VoidHostBridgeOptions {
  readonly learningVoidId: MaybeRefOrGetter<Id<'learningVoids'> | string | null | undefined>
  readonly blueprintRevisionId: MaybeRefOrGetter<Id<'learnBlueprintRevisions'> | string | null | undefined>
  readonly allowed: MaybeRefOrGetter<boolean>
  readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly readBlocked: MaybeRefOrGetter<boolean>
  readonly sources: MaybeRefOrGetter<readonly VoidHostSourceLike[]>
  readonly subjectTitle: MaybeRefOrGetter<string | null | undefined>
  readonly initialSurface?: MaybeRefOrGetter<string | null | undefined>
  readonly convexClient?: LiveMultimodalConvexClientLike | null
}

export interface LearnM4VoidHostBridge {
  readonly activeSurface: Readonly<Ref<LearnM4VoidSurfaceId | null>>
  readonly liveStudio: ComputedRef<LiveMultimodalStudioInstance | null>
  readonly studioController: ComputedRef<LearnM4MultimodalStudioController | null>
  readonly studioModuleLoading: Readonly<Ref<boolean>>
  readonly studioCheckingAccess: ComputedRef<boolean>
  readonly studioEnabled: ComputedRef<boolean>
  readonly microLabOptions: ComputedRef<readonly VoidMicroLabOption[]>
  readonly selectedMicroLabId: Readonly<Ref<string | null>>
  readonly activeMicroLabTemplate: ComputedRef<PublicMicroLabTemplate | MicroLabTemplateEnvelope | null>
  readonly microLabLoading: Readonly<Ref<boolean>>
  readonly codeSandboxOptions: ComputedRef<readonly VoidCodeSandboxOption[]>
  readonly selectedCodeSandboxId: Readonly<Ref<string | null>>
  readonly activeCodeSandboxTemplate: ComputedRef<WasmLabTemplateEnvelope | null>
  readonly codeSandboxLoading: Readonly<Ref<boolean>>
  readonly withdrawnCanonicalUrls: ComputedRef<readonly string[]>
  readonly openSurface: (surface: LearnM4VoidSurfaceId) => void
  readonly closeSurface: () => void
  readonly selectMicroLab: (labId: string) => void
  readonly selectCodeSandbox: (labId: string) => void
  readonly dispose: () => void
}

function normalizeSurfaceParam(raw: unknown): LearnM4VoidSurfaceId | null {
  if (raw === 'studio' && LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED) return 'studio'
  if (raw === 'microlab' && LEARN_M4_MICROLAB_ENTRY_ENABLED) return 'microlab'
  if ((raw === 'code_sandbox' || raw === 'code-sandbox') && LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED) {
    return 'code_sandbox'
  }
  return null
}

function normalizeOptionalId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Capability-gated Void workspace M4 host bridge.
 *
 * Strictly tree-shaken off when all three M4 entry flags
 * (`LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED`, `LEARN_M4_MICROLAB_ENTRY_ENABLED`,
 * `LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED`) are literal `false`.
 */
export function createLearnM4VoidHostBridge(
  options: CreateLearnM4VoidHostBridgeOptions,
): LearnM4VoidHostBridge {
  const convexClient: LiveMultimodalConvexClientLike | null = options.convexClient !== undefined
    ? options.convexClient
    : (import.meta.client ? (inject(CONVEX_INJECTION_KEY, null) as LiveMultimodalConvexClientLike | null) : null)

  const activeSurface = ref<LearnM4VoidSurfaceId | null>(null)
  const liveStudioRef = shallowRef<LiveMultimodalStudioInstance | null>(null)
  const studioModuleLoading = ref(false)
  const referenceMicroLabTemplates = shallowRef<readonly MicroLabTemplateEnvelope[]>([])
  const microLabLoading = ref(false)
  const selectedMicroLabId = ref<string | null>(null)
  const referenceCodeSandboxTemplates = shallowRef<readonly WasmLabTemplateEnvelope[]>([])
  const codeSandboxLoading = ref(false)
  const selectedCodeSandboxId = ref<string | null>(null)

  let bridgeScope: EffectScope | null = null
  let disposed = false
  let studioLoadGeneration = 0
  let microLabLoadGeneration = 0
  let codeSandboxLoadGeneration = 0

  const isAllowed = computed(() => Boolean(toValue(options.allowed)))
  const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const isReadBlocked = computed(() => Boolean(toValue(options.readBlocked)))
  const resolvedVoidId = computed(() => normalizeOptionalId(toValue(options.learningVoidId)))
  const resolvedBlueprintRevisionId = computed(() => normalizeOptionalId(toValue(options.blueprintRevisionId)))
  const effectiveAllowed = computed(() => isAllowed.value && !isReadBlocked.value)

  const withdrawnCanonicalUrls = computed<readonly string[]>(() => {
    const rawSources = toValue(options.sources) ?? []
    const urls: string[] = []
    const seen = new Set<string>()
    for (const src of rawSources) {
      if (src.lifecycle !== 'unavailable') continue
      const url = typeof src.originalUrl === 'string' ? src.originalUrl.trim() : ''
      if (!url) continue
      const key = url.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        urls.push(url)
      }
    }
    return urls
  })

  // ---- 1. Single live Multimodal Studio controller (G-01 / G-06 / G-07 / G-08) ----
  if (LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED && loadLearnM4MultimodalStudioLive && import.meta.client) {
    const captured = ++studioLoadGeneration
    studioModuleLoading.value = true
    bridgeScope = effectScope(true)
    void loadLearnM4MultimodalStudioLive()
      .then((mod) => {
        if (disposed || captured !== studioLoadGeneration || !bridgeScope) return
        const instance = bridgeScope.run(() => mod.useLearnM4MultimodalStudioLive({
          learningVoidId: resolvedVoidId,
          blueprintRevisionId: resolvedBlueprintRevisionId,
          allowed: effectiveAllowed,
          checkingAccess: isCheckingAccess,
          convexClient,
        }))
        if (!instance || disposed || captured !== studioLoadGeneration) return
        liveStudioRef.value = instance
      })
      .catch(() => {
        if (!disposed && captured === studioLoadGeneration) {
          liveStudioRef.value = null
        }
      })
      .finally(() => {
        if (!disposed && captured === studioLoadGeneration) {
          studioModuleLoading.value = false
        }
      })
  }

  // ---- 2. Validated cached + declarative Micro-Lab templates ----
  if (LEARN_M4_MICROLAB_ENTRY_ENABLED && loadLearnM4MicroLabTemplates && import.meta.client) {
    const captured = ++microLabLoadGeneration
    microLabLoading.value = true
    void loadLearnM4MicroLabTemplates()
      .then((mod) => {
        if (disposed || captured !== microLabLoadGeneration) return
        referenceMicroLabTemplates.value = mod.DECLARATIVE_MICROLAB_TEMPLATES
      })
      .catch(() => {
        if (!disposed && captured === microLabLoadGeneration) {
          referenceMicroLabTemplates.value = []
        }
      })
      .finally(() => {
        if (!disposed && captured === microLabLoadGeneration) {
          microLabLoading.value = false
        }
      })
  }

  // ---- 3. Approved WASM Code Sandbox reference templates ----
  if (LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED && loadLearnM4CodeSandboxTemplates && import.meta.client) {
    const captured = ++codeSandboxLoadGeneration
    codeSandboxLoading.value = true
    void loadLearnM4CodeSandboxTemplates()
      .then((mod) => {
        if (disposed || captured !== codeSandboxLoadGeneration) return
        referenceCodeSandboxTemplates.value = mod.WASM_SANDBOX_REFERENCE_TEMPLATES
      })
      .catch(() => {
        if (!disposed && captured === codeSandboxLoadGeneration) {
          referenceCodeSandboxTemplates.value = []
        }
      })
      .finally(() => {
        if (!disposed && captured === codeSandboxLoadGeneration) {
          codeSandboxLoading.value = false
        }
      })
  }

  // Synchronous wipe when access is revoked, read is blocked (open check), or void changes.
  watch(
    [() => effectiveAllowed.value, () => resolvedVoidId.value],
    ([allowedNow, nextVoid], [_prevAllowed, prevVoid]) => {
      if (!allowedNow || nextVoid !== prevVoid) {
        activeSurface.value = null
        selectedMicroLabId.value = null
        selectedCodeSandboxId.value = null
      }
    },
    { flush: 'sync' },
  )

  const studioController = computed<LearnM4MultimodalStudioController | null>(() =>
    liveStudioRef.value?.studio ?? null,
  )
  const studioCheckingAccess = computed<boolean>(() =>
    isCheckingAccess.value
    || studioModuleLoading.value
    || liveStudioRef.value?.liveStatus.value === 'pending',
  )
  const studioEnabled = computed<boolean>(() =>
    Boolean(
      LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
      && effectiveAllowed.value
      && liveStudioRef.value
      && liveStudioRef.value.studio.isEnabled.value,
    ),
  )

  // Prevent a blank Studio host container on live refusal, disablement, or module-load failure.
  watch(
    [() => activeSurface.value, () => studioEnabled.value, () => studioCheckingAccess.value],
    ([surface, enabledNow, studioCheckingNow]) => {
      if (surface === 'studio' && !studioCheckingNow && !enabledNow) {
        activeSurface.value = null
      }
    },
    { flush: 'sync' },
  )

  // Support deep-link query ?m4=studio|microlab|code_sandbox when allowed & not checking access.
  watch(
    [() => options.initialSurface ? toValue(options.initialSurface) : null, () => effectiveAllowed.value, () => isCheckingAccess.value],
    ([rawSurface, allowedNow, checkingNow]) => {
      if (!allowedNow || checkingNow) return
      const normalized = normalizeSurfaceParam(rawSurface)
      if (normalized) {
        openSurface(normalized)
      }
    },
    { immediate: true },
  )

  const microLabOptions = computed<readonly VoidMicroLabOption[]>(() => {
    if (!LEARN_M4_MICROLAB_ENTRY_ENABLED || !effectiveAllowed.value) return []
    const optionsList: VoidMicroLabOption[] = []
    const seenIds = new Set<string>()

    // Prefer validated server-cached concept micro-labs from the live Studio query first.
    const cachedEntries = liveStudioRef.value?.conceptLabCacheEntries.value ?? []
    for (const entry of cachedEntries) {
      if (!entry.cacheHitValid || entry.invalidatedByRightsWithdrawal || entry.availability !== 'available' || !entry.template) {
        continue
      }
      const labId = entry.template.labId
      if (seenIds.has(labId)) continue
      seenIds.add(labId)
      optionsList.push({
        id: labId,
        title: entry.template.title ?? entry.conceptSlug,
        source: 'cached',
        template: entry.template,
      })
    }

    // Include approved declarative reference micro-lab templates when not already covered by cache.
    for (const tpl of referenceMicroLabTemplates.value) {
      if (seenIds.has(tpl.labId)) continue
      seenIds.add(tpl.labId)
      optionsList.push({
        id: tpl.labId,
        title: tpl.title,
        source: 'reference',
        template: tpl,
      })
    }
    return optionsList
  })

  const activeMicroLabTemplate = computed<PublicMicroLabTemplate | MicroLabTemplateEnvelope | null>(() => {
    if (!LEARN_M4_MICROLAB_ENTRY_ENABLED || !effectiveAllowed.value) return null
    const list = microLabOptions.value
    if (list.length === 0) return null
    const selected = selectedMicroLabId.value
      ? list.find(item => item.id === selectedMicroLabId.value)
      : null
    return (selected ?? list[0])?.template ?? null
  })

  const codeSandboxOptions = computed<readonly VoidCodeSandboxOption[]>(() => {
    if (!LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED || !effectiveAllowed.value) return []
    return referenceCodeSandboxTemplates.value.map(tpl => ({
      id: tpl.labId,
      title: tpl.title,
      runtime: tpl.runtime,
      template: tpl,
    }))
  })

  const activeCodeSandboxTemplate = computed<WasmLabTemplateEnvelope | null>(() => {
    if (!LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED || !effectiveAllowed.value) return null
    const list = codeSandboxOptions.value
    if (list.length === 0) return null
    const selected = selectedCodeSandboxId.value
      ? list.find(item => item.id === selectedCodeSandboxId.value)
      : null
    return (selected ?? list[0])?.template ?? null
  })

  function openSurface(surface: LearnM4VoidSurfaceId): void {
    if (disposed || !effectiveAllowed.value || isCheckingAccess.value) return
    if (surface === 'studio') {
      if (!LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED) return
      if (!studioCheckingAccess.value && !studioEnabled.value) return
    }
    if (surface === 'microlab' && !LEARN_M4_MICROLAB_ENTRY_ENABLED) return
    if (surface === 'code_sandbox' && !LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED) return
    activeSurface.value = surface
  }

  function closeSurface(): void {
    activeSurface.value = null
  }

  function selectMicroLab(labId: string): void {
    if (!LEARN_M4_MICROLAB_ENTRY_ENABLED || !effectiveAllowed.value) return
    if (microLabOptions.value.some(item => item.id === labId)) {
      selectedMicroLabId.value = labId
    }
  }

  function selectCodeSandbox(labId: string): void {
    if (!LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED || !effectiveAllowed.value) return
    if (codeSandboxOptions.value.some(item => item.id === labId)) {
      selectedCodeSandboxId.value = labId
    }
  }

  function dispose(): void {
    disposed = true
    studioLoadGeneration += 1
    microLabLoadGeneration += 1
    codeSandboxLoadGeneration += 1
    activeSurface.value = null
    selectedMicroLabId.value = null
    selectedCodeSandboxId.value = null
    if (bridgeScope) {
      bridgeScope.stop()
      bridgeScope = null
    }
    liveStudioRef.value = null
    referenceMicroLabTemplates.value = []
    referenceCodeSandboxTemplates.value = []
  }

  onScopeDispose(dispose)

  return {
    activeSurface: readonly(activeSurface),
    liveStudio: computed(() => liveStudioRef.value),
    studioController,
    studioModuleLoading: readonly(studioModuleLoading),
    studioCheckingAccess,
    studioEnabled,
    microLabOptions,
    selectedMicroLabId: readonly(selectedMicroLabId),
    activeMicroLabTemplate,
    microLabLoading: readonly(microLabLoading),
    codeSandboxOptions,
    selectedCodeSandboxId: readonly(selectedCodeSandboxId),
    activeCodeSandboxTemplate,
    codeSandboxLoading: readonly(codeSandboxLoading),
    withdrawnCanonicalUrls,
    openSurface,
    closeSurface,
    selectMicroLab,
    selectCodeSandbox,
    dispose,
  }
}
