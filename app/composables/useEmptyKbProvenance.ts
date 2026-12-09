import { computed, nextTick, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  EMPTY_KB_AUTO_OPEN_DELAY_MS,
  canAwardMasteryForWorkspace,
  canPromoteSourceToT0,
  type DiscoveryPhase,
  type EmptyKbEntryMode,
  type EmptyKbWorkspaceStage,
  type LessonSourceItem,
  type LessonTeachingBlock,
  type RecoveryScenario,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'

export type EmptyKbProvenanceControllerOptions = {
  initialStage?: EmptyKbWorkspaceStage
  initialEntryMode?: EmptyKbEntryMode
  initialIntent: VoidIntentState
  initialDiscoveryPhase?: DiscoveryPhase
  initialAutoOpenPaused?: boolean
  initialSources: MaybeRefOrGetter<readonly LessonSourceItem[]>
  blocks?: MaybeRefOrGetter<readonly LessonTeachingBlock[]>
  initialPromotedSourceIds?: readonly string[]
  initialSourceTrayOpen?: boolean
  initialIntentEditorOpen?: boolean
  initialRecoveryScenario?: RecoveryScenario
  autoOpenDelayMs?: number
  reducedMotion?: boolean
  hasLiveUndoHandler?: boolean
  serverMasteryMeasurementAllowed?: MaybeRefOrGetter<boolean | undefined>
  onStartDiscovery?: (intent: VoidIntentState) => void | Promise<void>
  onSaveIntent?: (intent: VoidIntentState) => void | Promise<void>
  onPromoteSource?: (sourceId: string) => void | Promise<void>
  onUndoPromoteSource?: (sourceId: string) => void | Promise<void>
  onSaveReflection?: (reflection: string) => void | Promise<void>
  onUploadFile?: () => void
  onLinkFolder?: () => void
  onRetryDiscovery?: () => void | Promise<void>
  onStageSynced?: (stage: EmptyKbWorkspaceStage) => void
}

function detectReducedMotion(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useEmptyKbProvenance(options: EmptyKbProvenanceControllerOptions) {
  const stage = ref<EmptyKbWorkspaceStage>(options.initialStage ?? 'lesson')
  const entryMode = ref<EmptyKbEntryMode>(options.initialEntryMode ?? 'scope')
  const voidIntent = ref<VoidIntentState>({ ...options.initialIntent })
  const discoveryPhase = ref<DiscoveryPhase>(options.initialDiscoveryPhase ?? 'auto-opened')
  const autoOpenPaused = ref<boolean>(options.initialAutoOpenPaused ?? false)
  const sources = computed<LessonSourceItem[]>(() =>
    toValue(options.initialSources).map(source => ({ ...source })),
  )
  const blocks = computed<readonly LessonTeachingBlock[]>(() => toValue(options.blocks) ?? [])
  const promotedSourceIds = ref<Set<string>>(new Set(options.initialPromotedSourceIds ?? []))

  watch(
    sources,
    (nextSources) => {
      if (promotedSourceIds.value.size === 0) return
      const promotableT1Ids = new Set(
        nextSources.filter(source => source.tier === 'T1').map(source => source.id),
      )
      const pruned = new Set([...promotedSourceIds.value].filter(id => promotableT1Ids.has(id)))
      if (pruned.size !== promotedSourceIds.value.size) {
        promotedSourceIds.value = pruned
      }
    },
    { immediate: true },
  )
  const sourceTrayOpen = ref<boolean>(options.initialSourceTrayOpen ?? false)
  const uploadDrawerOpen = ref<boolean>(false)
  const intentEditorOpen = ref<boolean>(options.initialIntentEditorOpen ?? false)
  const intentSavedNotice = ref<boolean>(false)
  const recoveryScenario = ref<RecoveryScenario>(options.initialRecoveryScenario ?? 'budget')
  const exploratoryReflection = ref<string>('')
  const savedReflectionSnapshot = ref<string | null>(null)
  let lastServerReflection = ''
  const reflectionSaved = computed<boolean>(() =>
    savedReflectionSnapshot.value !== null && exploratoryReflection.value === savedReflectionSnapshot.value,
  )
  const actionBusy = ref<boolean>(false)
  const actionError = ref<string | null>(null)

  const autoOpenDelayMs = options.autoOpenDelayMs ?? EMPTY_KB_AUTO_OPEN_DELAY_MS
  const reducedMotion = detectReducedMotion(options.reducedMotion)

  // Monotonic generation tokens for async actions & auto-open timers (Learn Standard #14)
  let timerEpoch = 0
  let actionEpoch = 0
  const workspaceResetEpoch = ref<number>(0)
  let autoOpenTimer: ReturnType<typeof setTimeout> | null = null

  function clearAutoOpenTimer() {
    timerEpoch += 1
    if (autoOpenTimer !== null) {
      clearTimeout(autoOpenTimer)
      autoOpenTimer = null
    }
  }

  onScopeDispose(() => {
    clearAutoOpenTimer()
    actionEpoch += 1
  })

  const effectiveSources = computed<LessonSourceItem[]>(() => {
    const baseT0Count = sources.value.filter(source => source.tier === 'T0').length
    let promotedOffset = 0
    return sources.value.map((source) => {
      if (source.tier === 'T1' && promotedSourceIds.value.has(source.id)) {
        promotedOffset += 1
        const fallbackCitation = `[${baseT0Count + promotedOffset}]`
        const fallbackStatusNote = source.displayHost.trim()
          ? `${source.displayHost.trim()} · accepted study source`
          : 'Accepted study source'
        return {
          ...source,
          tier: 'T0',
          citationLabel: source.promotedCitationLabel ?? fallbackCitation,
          statusNote: source.promotedStatusNote ?? fallbackStatusNote,
          canUndo: true,
        }
      }
      return {
        ...source,
        canUndo: Boolean(options.hasLiveUndoHandler && source.tier === 'T0' && source.canUndo === true),
      }
    })
  })

  const authoritativeT0SourceIds = computed<ReadonlySet<string>>(() =>
    new Set(sources.value.filter(source => source.tier === 'T0').map(source => source.id)),
  )

  const acceptedSourceCount = computed(() =>
    effectiveSources.value.filter(source => source.tier === 'T0').length,
  )

  const candidateSourceCount = computed(() =>
    effectiveSources.value.filter(source => source.tier === 'T1').length,
  )

  const hasT0EvidenceBlock = computed(() => {
    // ADR-0007 / ADR-0009: mastery measurement requires authoritative T0 source
    // authority backing an entailment-verified T0 teaching block — never
    // unverified T1 prose or local-only acceptance feedback before re-verification.
    if (authoritativeT0SourceIds.value.size === 0) return false
    return blocks.value.some((block) => {
      if (block.tier !== 'T0' || !authoritativeT0SourceIds.value.has(block.sourceId)) return false
      const source = sources.value.find(item => item.id === block.sourceId)
      if (!source) return false
      return source.hasEntailmentVerifiedT0Block !== false
    })
  })

  const masteryMeasurementAllowed = computed(() => {
    const serverAllowed = toValue(options.serverMasteryMeasurementAllowed)
    if (serverAllowed === false) return false
    return canAwardMasteryForWorkspace({
      acceptedT0Count: authoritativeT0SourceIds.value.size,
      hasT0EvidenceBlock: hasT0EvidenceBlock.value,
    })
  })

  function isSourcePromoted(sourceId: string): boolean {
    return promotedSourceIds.value.has(sourceId)
  }

  function scheduleAutoOpenIfEligible() {
    clearAutoOpenTimer()
    if (stage.value !== 'discovery' || discoveryPhase.value !== 'searching' || autoOpenPaused.value || reducedMotion) {
      return
    }
    const scheduledEpoch = timerEpoch
    autoOpenTimer = setTimeout(() => {
      autoOpenTimer = null
      if (scheduledEpoch !== timerEpoch) return
      if (stage.value !== 'discovery' || discoveryPhase.value !== 'searching' || autoOpenPaused.value) return
      discoveryPhase.value = 'auto-opened'
      autoOpenPaused.value = false
    }, autoOpenDelayMs)
  }

  function applyStage(nextStage: EmptyKbWorkspaceStage, opts?: { enterFreshDiscovery?: boolean }) {
    clearAutoOpenTimer()
    stage.value = nextStage
    intentEditorOpen.value = false
    intentSavedNotice.value = false
    actionError.value = null
    if (nextStage === 'empty') {
      sourceTrayOpen.value = false
    }
    if (nextStage === 'discovery' && opts?.enterFreshDiscovery) {
      autoOpenPaused.value = false
      discoveryPhase.value = 'searching'
      scheduleAutoOpenIfEligible()
    }
  }

  function setStage(nextStage: EmptyKbWorkspaceStage, opts?: { enterFreshDiscovery?: boolean }) {
    actionEpoch += 1
    actionBusy.value = false
    applyStage(nextStage, opts)
  }

  function setDiscoveryPhase(phase: DiscoveryPhase, opts?: { scheduleAutoOpen?: boolean }) {
    clearAutoOpenTimer()
    discoveryPhase.value = phase
    if (phase === 'auto-opened') {
      autoOpenPaused.value = false
    }
    if (phase === 'searching' && opts?.scheduleAutoOpen) {
      scheduleAutoOpenIfEligible()
    }
  }

  function togglePauseAutoOpen() {
    autoOpenPaused.value = !autoOpenPaused.value
    discoveryPhase.value = 'searching'
    if (autoOpenPaused.value) {
      clearAutoOpenTimer()
    } else {
      scheduleAutoOpenIfEligible()
    }
  }

  function pauseAndHideAutoOpen() {
    autoOpenPaused.value = true
    discoveryPhase.value = 'searching'
    clearAutoOpenTimer()
  }

  function syncFromWorkspace(patch: {
    stage?: EmptyKbWorkspaceStage
    intent?: VoidIntentState
    reflection?: string
    reflectionSaved?: boolean
    forceReflection?: boolean
    recoveryScenario?: RecoveryScenario
    clearActionError?: boolean
    resetActionEpoch?: boolean
  }) {
    if (patch.resetActionEpoch) {
      actionEpoch += 1
      workspaceResetEpoch.value += 1
      actionBusy.value = false
      actionError.value = null
      intentEditorOpen.value = false
      intentSavedNotice.value = false
      sourceTrayOpen.value = false
      uploadDrawerOpen.value = false
      promotedSourceIds.value = new Set()
      clearAutoOpenTimer()
    }
    if (patch.intent) {
      voidIntent.value = { ...patch.intent }
    }
    if (patch.reflection !== undefined) {
      const isDraftClean = exploratoryReflection.value === lastServerReflection
      if (patch.forceReflection === true || isDraftClean) {
        exploratoryReflection.value = patch.reflection
      }
      lastServerReflection = patch.reflection
      savedReflectionSnapshot.value = patch.reflectionSaved ? patch.reflection : null
    }
    if (patch.recoveryScenario) {
      recoveryScenario.value = patch.recoveryScenario
    }
    if (patch.clearActionError) {
      actionError.value = null
    }
    if (patch.stage && patch.stage !== stage.value) {
      applyStage(patch.stage)
      options.onStageSynced?.(patch.stage)
    }
  }

  function setIntentEditorOpen(open: boolean) {
    intentEditorOpen.value = open
    if (open) {
      intentSavedNotice.value = false
    }
  }

  async function startDiscovery(): Promise<boolean> {
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    const snapshot: VoidIntentState = { ...voidIntent.value }
    try {
      await options.onStartDiscovery?.(snapshot)
      await nextTick()
      if (token !== actionEpoch) return false
      applyStage('discovery', { enterFreshDiscovery: true })
      return true
    }
    catch {
      if (token !== actionEpoch) return false
      actionError.value = 'Could not start source discovery.'
      return false
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  async function saveIntent(nextIntent: VoidIntentState) {
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    const snapshot: VoidIntentState = {
      title: nextIntent.title,
      familiarity: nextIntent.familiarity,
      focus: nextIntent.focus,
    }
    try {
      await options.onSaveIntent?.(snapshot)
      await nextTick()
      if (token !== actionEpoch) return
      voidIntent.value = snapshot
      intentEditorOpen.value = false
      intentSavedNotice.value = true
    }
    catch {
      if (token !== actionEpoch) return
      actionError.value = 'Could not save your Void intent.'
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  async function promoteSourceToT0(sourceId: string) {
    const source = sources.value.find(item => item.id === sourceId)
    if (!source || !canPromoteSourceToT0(source.tier) || promotedSourceIds.value.has(sourceId)) {
      return false
    }
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    try {
      await options.onPromoteSource?.(sourceId)
      await nextTick()
      if (token !== actionEpoch) return false
      const currentSource = sources.value.find(item => item.id === sourceId)
      if (!currentSource) return false
      if (currentSource.tier === 'T0') return true
      if (!canPromoteSourceToT0(currentSource.tier)) return false
      const nextSet = new Set(promotedSourceIds.value)
      nextSet.add(sourceId)
      promotedSourceIds.value = nextSet
      return true
    }
    catch {
      if (token !== actionEpoch) return false
      actionError.value = 'Could not accept this source into your study sources.'
      return false
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  async function undoPromoteSource(sourceId: string) {
    const isLocalPromoted = promotedSourceIds.value.has(sourceId)
    const isLiveUndoableT0 = Boolean(
      options.hasLiveUndoHandler
      && sources.value.some(item => item.id === sourceId && item.tier === 'T0' && item.canUndo === true),
    )
    if (!isLocalPromoted && !isLiveUndoableT0) return false
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    try {
      await options.onUndoPromoteSource?.(sourceId)
      await nextTick()
      if (token !== actionEpoch) return false
      if (promotedSourceIds.value.has(sourceId)) {
        const nextSet = new Set(promotedSourceIds.value)
        nextSet.delete(sourceId)
        promotedSourceIds.value = nextSet
      }
      return true
    }
    catch {
      if (token !== actionEpoch) return false
      actionError.value = 'Could not undo source acceptance.'
      return false
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  async function saveExploratoryReflection() {
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    const text = exploratoryReflection.value
    try {
      await options.onSaveReflection?.(text)
      await nextTick()
      if (token !== actionEpoch) return
      if (exploratoryReflection.value === text) {
        lastServerReflection = text
        savedReflectionSnapshot.value = text
      }
    }
    catch {
      if (token !== actionEpoch) return
      actionError.value = 'Could not save your exploratory note.'
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  async function retryDiscovery(): Promise<boolean> {
    const token = ++actionEpoch
    actionBusy.value = true
    actionError.value = null
    try {
      await options.onRetryDiscovery?.()
      await nextTick()
      if (token !== actionEpoch) return false
      applyStage('discovery', { enterFreshDiscovery: true })
      return true
    }
    catch {
      if (token !== actionEpoch) return false
      actionError.value = 'Could not retry discovery right now.'
      return false
    }
    finally {
      if (token === actionEpoch) {
        actionBusy.value = false
      }
    }
  }

  return {
    stage,
    entryMode,
    voidIntent,
    discoveryPhase,
    autoOpenPaused,
    reducedMotion,
    sources,
    effectiveSources,
    authoritativeT0SourceIds,
    promotedSourceIds,
    acceptedSourceCount,
    candidateSourceCount,
    masteryMeasurementAllowed,
    sourceTrayOpen,
    uploadDrawerOpen,
    intentEditorOpen,
    intentSavedNotice,
    recoveryScenario,
    exploratoryReflection,
    reflectionSaved,
    actionBusy,
    actionError,
    workspaceResetEpoch,
    isSourcePromoted,
    syncFromWorkspace,
    setIntentEditorOpen,
    setStage,
    setDiscoveryPhase,
    togglePauseAutoOpen,
    pauseAndHideAutoOpen,
    startDiscovery,
    saveIntent,
    promoteSourceToT0,
    undoPromoteSource,
    saveExploratoryReflection,
    retryDiscovery,
    clearAutoOpenTimer,
    triggerUploadFile: () => options.onUploadFile?.(),
    triggerLinkFolder: () => options.onLinkFolder?.(),
  }
}
