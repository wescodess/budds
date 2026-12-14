import { computed, nextTick, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import { createSsrActionStub, createSsrMutationStub } from '~/utils/convexSsrMutation'
import { isConvexIdValidationError } from '~/utils/learn-deep-link-recovery'
import {
  DEFAULT_EMPTY_KB_DISCOVERY_LANES,
  createInitialEmptyKbIntent,
} from '~/utils/learn-empty-kb-defaults'
import {
  buildExecutedDiscoveryLanes,
  buildInFlightDiscoveryLanes,
  classifyDiscoveryOutcome,
  ensureOpaqueCandidateId,
  isCommittedWorkspaceSource,
  isEmptyKbAccessWithdrawnError,
  normalizeFamiliarity,
  normalizeT2OrientationBlock,
  projectLiveWorkspaceToUi,
  reconcileCommittedDiscoverySources,
  validateEmptyKbUploadFile,
  type LiveClientDiscoveryResult,
  type LiveClientT2OrientationBlock,
  type LiveFolderlessSourceProjection,
  type LiveFolderlessWorkspaceProjection,
} from '~/utils/learn-empty-kb-live-adapter'
import type {
  DiscoveryLaneState,
  EmptyKbWorkspaceStage,
  RecoveryScenario,
  VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'

export type EmptyKbWorkspaceHydrationPatch = {
  stage?: EmptyKbWorkspaceStage
  intent?: VoidIntentState
  reflection?: string
  reflectionSaved?: boolean
  forceReflection?: boolean
  recoveryScenario?: RecoveryScenario
  clearActionError?: boolean
  resetActionEpoch?: boolean
}

export type EmptyKbFileUploadedEvent = {
  folderId: string
  folderName: string
  documentId: string
  filename: string
}

export type UseEmptyKbLiveWorkspaceOptions = {
  initialOutcome?: MaybeRefOrGetter<string | undefined>
  selectedFolderId?: MaybeRefOrGetter<string | undefined>
  getCurrentStage?: () => EmptyKbWorkspaceStage
  onWorkspaceHydrated?: (patch: EmptyKbWorkspaceHydrationPatch) => void
  onStageTransition?: (stage: EmptyKbWorkspaceStage, recoveryScenario?: RecoveryScenario) => void
  onFileUploaded?: (payload: EmptyKbFileUploadedEvent) => void
}

function makeClientKey(prefix: string): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}:${suffix}`.slice(0, 128)
}

function readQueryVoidId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isDeadOrInvalidVoidIdError(error: unknown): boolean {
  if (isConvexIdValidationError(error)) return true
  if (!(error instanceof Error)) return false
  const lower = error.message.toLowerCase()
  return lower.includes('folderless void not found')
    || (lower.includes('folderlessvoidid') && (
      lower.includes('validator')
      || lower.includes('argumentvalidationerror')
      || lower.includes('invalid')
      || lower.includes('v.id')
    ))
    || lower.includes('v.id("phasegfolderlessvoids")')
    || lower.includes("v.id('phasegfolderlessvoids')")
}

function isTerminalWorkspaceStage(stage: EmptyKbWorkspaceStage): boolean {
  return stage === 'lesson' || stage === 'not-measurable' || stage === 'recovery'
}

export const EMPTY_KB_ACCESS_WITHDRAWN_NOTICE = 'This study workspace is not available right now. Saved notes and sources are hidden until access is restored.'

const ASSESSMENT_PAUSED_NOTICE = 'Source discovery is paused while an assessment is open. Finish your check and try again.'

function isAccessRefusalPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const record = payload as { enabled?: unknown, reason?: unknown }
  return record.enabled === false || record.reason === 'phase_g_disabled'
}

class EmptyKbAccessWithdrawnError extends Error {
  constructor() {
    super('Study workspace access withdrawn')
    this.name = 'EmptyKbAccessWithdrawnError'
  }
}

async function invokeConvexCall<TArgs, TResult>(
  callable: {
    mutate: (args: TArgs) => Promise<TResult | undefined>
    error: { value: Error | null | undefined }
  },
  args: TArgs,
): Promise<TResult> {
  callable.error.value = null
  const result = await callable.mutate(args)
  if (callable.error.value) {
    const err = callable.error.value
    callable.error.value = null
    throw err
  }
  return result as TResult
}

export function useEmptyKbLiveWorkspace(options: UseEmptyKbLiveWorkspaceOptions = {}) {
  const route = useRoute()
  const router = useRouter()
  const { allFolders } = useFolders()

  const clientDraftKey = ref(makeClientKey('folderless-draft'))
  const folderlessVoidId = ref<string | null>(readQueryVoidId(route.query.folderlessVoidId))
  const voidRevision = ref<number>(1)
  const intentRevision = ref<number>(1)
  const lastAppliedVoidId = ref<string | null>(null)
  const lastAppliedRevision = ref<number>(0)
  const hasHydratedWorkspace = ref(false)

  const currentIntent = ref<VoidIntentState>(createInitialEmptyKbIntent(toValue(options.initialOutcome) ?? ''))
  const liveSources = ref<LiveFolderlessSourceProjection[]>([])
  const discoveryLanes = ref<DiscoveryLaneState[]>(DEFAULT_EMPTY_KB_DISCOVERY_LANES.map(lane => ({ ...lane })))
  const allowLabelledT2Teaching = ref(true)
  const t2OrientationBlock = ref<LiveClientT2OrientationBlock | null>(null)
  const assessmentPaused = ref(false)
  const reflectionRedacted = ref(false)
  const serverHasEntailmentVerifiedT0Block = ref(false)
  const serverMasteryMeasurementAllowed = ref<boolean>(false)
  const liveNotice = ref<string | null>(null)

  const uploadBusy = ref(false)
  const uploadNotice = ref<string | null>(null)
  const uploadError = ref<string | null>(null)
  const uploadedFolderId = ref<string | null>(null)
  const uploadedFolderName = ref<string | null>(null)

  // Monotonic generation tokens (Learn Standard #14)
  let workspaceSyncEpoch = 0
  let workspaceT2SuppressionEpoch = 0
  let workspaceT2Suppressed = false
  let discoveryEpoch = 0
  let discoveryInFlight = false
  let mutationEpoch = 0
  let intentSaveEpoch = 0
  let intentSaveInFlight = false
  let uploadEpoch = 0
  let disposed = false

  onScopeDispose(() => {
    disposed = true
    workspaceSyncEpoch += 1
    discoveryEpoch += 1
    discoveryInFlight = false
    mutationEpoch += 1
    intentSaveEpoch += 1
    intentSaveInFlight = false
    uploadEpoch += 1
  })

  const createOrResumeMutation = import.meta.client
    ? useConvexMutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid)
    : createSsrMutationStub<typeof api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid>()

  const updateIntentMutation = import.meta.client
    ? useConvexMutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent)
    : createSsrMutationStub<typeof api.learnPhaseGEmptyKb.updateFolderlessVoidIntent>()

  const promoteSourceMutation = import.meta.client
    ? useConvexMutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0)
    : createSsrMutationStub<typeof api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0>()

  const undoPromoteMutation = import.meta.client
    ? useConvexMutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion)
    : createSsrMutationStub<typeof api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion>()

  const saveReflectionMutation = import.meta.client
    ? useConvexMutation(api.learnPhaseGEmptyKb.saveFolderlessReflection)
    : createSsrMutationStub<typeof api.learnPhaseGEmptyKb.saveFolderlessReflection>()

  const discoverSourcesAction = import.meta.client
    ? useConvexAction(api.learnPhaseGDiscoveryAction.discoverSources)
    : createSsrActionStub<typeof api.learnPhaseGDiscoveryAction.discoverSources>()

  const createFolderMutation = import.meta.client
    ? useConvexMutation(api.folders.createFolder)
    : createSsrMutationStub<typeof api.folders.createFolder>()

  const generateUploadUrlMutation = import.meta.client
    ? useConvexMutation(api.documents.generateUploadUrl)
    : createSsrMutationStub<typeof api.documents.generateUploadUrl>()

  const createDocumentMutation = import.meta.client
    ? useConvexMutation(api.documents.createDocument)
    : createSsrMutationStub<typeof api.documents.createDocument>()

  const workspaceQueryEnabled = computed(() => Boolean(import.meta.client && folderlessVoidId.value))
  const workspaceQueryArgs = computed(() => ({
    folderlessVoidId: (folderlessVoidId.value ?? '') as Id<'phaseGFolderlessVoids'>,
  }))

  const workspaceQuery = useLearnDeepLinkQuery(
    api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace,
    workspaceQueryArgs,
    { enabled: workspaceQueryEnabled },
  )

  const workspaceReadError = computed<string | null>(() => {
    if (!folderlessVoidId.value || hasHydratedWorkspace.value) return null
    const err = workspaceQuery.error.value
    if (!err || isDeadOrInvalidVoidIdError(err) || isEmptyKbAccessWithdrawnError(err)) return null
    return 'Could not load your saved study workspace. Try again or start a new topic.'
  })

  const projectedUi = computed(() => projectLiveWorkspaceToUi(
    liveSources.value,
    currentIntent.value,
    {
      allowLabelledT2Teaching: allowLabelledT2Teaching.value,
      allowVerifiedT0Blocks: serverHasEntailmentVerifiedT0Block.value,
      assessmentPaused: assessmentPaused.value || reflectionRedacted.value,
      t2OrientationBlock: t2OrientationBlock.value,
    },
  ))

  const uiSources = computed(() => projectedUi.value.uiSources)
  const uiBlocks = computed(() => projectedUi.value.blocks)
  const excerptsRedacted = computed(() => projectedUi.value.excerptsRedacted)
  const exploratoryBridge = computed(() => projectedUi.value.exploratoryBridge)
  const practice = computed(() => projectedUi.value.practice)
  const recovery = computed(() => projectedUi.value.recovery)

  function normalizeProjectedWorkspace(raw: unknown): LiveFolderlessWorkspaceProjection | null {
    if (!raw || typeof raw !== 'object') return null
    const record = raw as Record<string, unknown>
    if (typeof record.voidId !== 'string' || typeof record.revision !== 'number') return null
    const rawIntent = (record.intent ?? {}) as Record<string, unknown>
    const rawSources = Array.isArray(record.sources) ? record.sources : []
    const rawProvenance = (record.provenance ?? {}) as Record<string, unknown>

    const sources: LiveFolderlessSourceProjection[] = rawSources
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .filter(isCommittedWorkspaceSource)
      .map((s) => {
      const publicLocator = typeof s.publicLocator === 'string' ? s.publicLocator : ''
      const title = typeof s.title === 'string' ? s.title : ''
      const publicSourceId = ensureOpaqueCandidateId(
        typeof s.publicSourceId === 'string' ? s.publicSourceId : undefined,
        publicLocator,
        title,
      )
      return {
        id: typeof s.id === 'string' ? s.id : undefined,
        publicSourceId,
        tier: s.tier === 'T0' ? 'T0' : 'T1',
        originalTier: s.originalTier === 'T0' ? 'T0' : 'T1',
        canUndo: s.canUndo === true,
        title,
        displayHost: typeof s.displayHost === 'string' ? s.displayHost : '',
        publicLocator,
        attribution: typeof s.attribution === 'string' ? s.attribution : '',
        ...(typeof s.publisher === 'string' ? { publisher: s.publisher } : {}),
        ...(typeof s.license === 'string' ? { license: s.license } : {}),
        ...(typeof s.licenseUrl === 'string' ? { licenseUrl: s.licenseUrl } : {}),
        rightsStatus: s.rightsStatus === 'permitted' || s.rightsStatus === 'prohibited' ? s.rightsStatus : 'unknown',
        ...(s.rightsProvenance === 'link_license' || s.rightsProvenance === 'html_license' || s.rightsProvenance === 'none'
          ? { rightsProvenance: s.rightsProvenance }
          : {}),
        verifiedContentType: s.verifiedContentType === 'application/pdf' || s.verifiedContentType === 'text/plain'
          ? s.verifiedContentType
          : 'text/html',
        verifiedExcerpt: typeof s.verifiedExcerpt === 'string' ? s.verifiedExcerpt : '',
        ...(s.rightsWithdrawn === true ? { rightsWithdrawn: true as const } : {}),
        ...(s.excerptRedactedForAssessment === true ? { excerptRedactedForAssessment: true as const } : {}),
        hasEntailmentVerifiedT0Block: s.hasEntailmentVerifiedT0Block === true,
        promotedAt: typeof s.promotedAt === 'number' ? s.promotedAt : null,
        intentRevision: typeof s.intentRevision === 'number' ? s.intentRevision : 1,
        revision: s.revision as number,
      }
    })

    const stageValue = record.stage
    const stage: EmptyKbWorkspaceStage = stageValue === 'empty'
      || stageValue === 'discovery'
      || stageValue === 'lesson'
      || stageValue === 'not-measurable'
      || stageValue === 'recovery'
      ? stageValue
      : 'empty'

    return {
      voidId: record.voidId,
      revision: record.revision,
      intentRevision: typeof record.intentRevision === 'number' ? record.intentRevision : 1,
      lastDiscoveryIntentRevision: typeof record.lastDiscoveryIntentRevision === 'number' ? record.lastDiscoveryIntentRevision : null,
      stage,
      status: typeof record.status === 'string' ? record.status : 'active',
      intent: {
        title: typeof rawIntent.title === 'string' ? rawIntent.title : '',
        familiarity: normalizeFamiliarity(typeof rawIntent.familiarity === 'string' ? rawIntent.familiarity : undefined),
        focus: typeof rawIntent.focus === 'string' ? rawIntent.focus : '',
      },
      exploratoryReflection: typeof record.exploratoryReflection === 'string' ? record.exploratoryReflection : '',
      ...(record.reflectionRedactedForAssessment === true ? { reflectionRedactedForAssessment: true as const } : {}),
      reflectionUpdatedAt: typeof record.reflectionUpdatedAt === 'number' ? record.reflectionUpdatedAt : null,
      sources,
      ...(typeof record.allowLabelledT2Teaching === 'boolean'
        ? { allowLabelledT2Teaching: record.allowLabelledT2Teaching }
        : {}),
      ...('t2OrientationBlock' in record
        ? { t2OrientationBlock: normalizeT2OrientationBlock(record.t2OrientationBlock) }
        : {}),
      provenance: {
        policyVersion: typeof rawProvenance.policyVersion === 'string' ? rawProvenance.policyVersion : '',
        acceptedT0Count: typeof rawProvenance.acceptedT0Count === 'number' ? rawProvenance.acceptedT0Count : 0,
        candidateT1Count: typeof rawProvenance.candidateT1Count === 'number' ? rawProvenance.candidateT1Count : 0,
        authoritativeT0SourceIds: Array.isArray(rawProvenance.authoritativeT0SourceIds)
          ? rawProvenance.authoritativeT0SourceIds.map(String)
          : [],
        authoritativeT0PublicSourceIds: Array.isArray(rawProvenance.authoritativeT0PublicSourceIds)
          ? rawProvenance.authoritativeT0PublicSourceIds.map(String)
          : [],
        hasEntailmentVerifiedT0Block: rawProvenance.hasEntailmentVerifiedT0Block === true,
        masteryMeasurementAllowed: rawProvenance.masteryMeasurementAllowed === true,
        canAwardMastery: rawProvenance.canAwardMastery === true,
        t2Label: typeof rawProvenance.t2Label === 'string' ? rawProvenance.t2Label : 'not source-checked',
      },
      createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
    }
  }

  function applyAuthoritativeWorkspace(
    workspace: LiveFolderlessWorkspaceProjection,
    opts: {
      hydrateStage?: boolean
      forceReflection?: boolean
    } = {},
  ) {
    if (
      lastAppliedVoidId.value === workspace.voidId
      && workspace.revision < lastAppliedRevision.value
    ) {
      return
    }

    const isInitialOrVoidSwitch = !hasHydratedWorkspace.value || lastAppliedVoidId.value !== workspace.voidId
    const wasReflectionRedacted = reflectionRedacted.value

    lastAppliedVoidId.value = workspace.voidId
    lastAppliedRevision.value = workspace.revision
    folderlessVoidId.value = workspace.voidId
    voidRevision.value = workspace.revision
    intentRevision.value = workspace.intentRevision
    currentIntent.value = { ...workspace.intent }
    liveSources.value = workspace.sources

    const hasWithdrawnSource = workspace.sources.some(
      source => source.rightsWithdrawn === true || source.rightsStatus === 'prohibited',
    )
    const activeSourceCount = workspace.sources.filter(
      source => source.rightsWithdrawn !== true && source.rightsStatus !== 'prohibited',
    ).length
    const activeT0Count = workspace.sources.filter(
      source => source.tier === 'T0' && source.rightsWithdrawn !== true && source.rightsStatus !== 'prohibited',
    ).length

    const isReflectionRedacted = workspace.reflectionRedactedForAssessment === true
    reflectionRedacted.value = isReflectionRedacted
    const assessmentOpen = isReflectionRedacted
      || workspace.sources.some(source => source.excerptRedactedForAssessment === true)
    const workspaceSuppressesT2ForAssessment = assessmentOpen || (
      workspace.allowLabelledT2Teaching === false
      && (
        activeSourceCount === 0
        || workspace.stage === 'not-measurable'
        || workspace.stage === 'recovery'
      )
    )
    if (workspaceSuppressesT2ForAssessment) {
      workspaceT2Suppressed = true
      workspaceT2SuppressionEpoch += 1
    }
    else if (workspace.allowLabelledT2Teaching === true && !assessmentOpen) {
      workspaceT2Suppressed = false
      assessmentPaused.value = false
      if (liveNotice.value === ASSESSMENT_PAUSED_NOTICE) {
        liveNotice.value = null
      }
    }
    if (workspace.allowLabelledT2Teaching !== undefined) {
      allowLabelledT2Teaching.value = workspace.allowLabelledT2Teaching
    }
    if (
      assessmentOpen
      || workspace.allowLabelledT2Teaching === false
      || workspace.t2OrientationBlock === null
    ) {
      t2OrientationBlock.value = null
    }
    else if (workspace.t2OrientationBlock) {
      t2OrientationBlock.value = workspace.t2OrientationBlock
    }
    serverHasEntailmentVerifiedT0Block.value = workspace.provenance.hasEntailmentVerifiedT0Block === true
    serverMasteryMeasurementAllowed.value = workspace.provenance.masteryMeasurementAllowed === true
      && workspace.provenance.hasEntailmentVerifiedT0Block === true
      && workspace.provenance.acceptedT0Count > 0

    const patch: EmptyKbWorkspaceHydrationPatch = {
      intent: { ...workspace.intent },
      reflection: isReflectionRedacted ? '' : workspace.exploratoryReflection,
      reflectionSaved: !isReflectionRedacted && workspace.reflectionUpdatedAt !== null,
      forceReflection: Boolean(
        opts.forceReflection
        || isInitialOrVoidSwitch
        || isReflectionRedacted
        || (wasReflectionRedacted && !isReflectionRedacted),
      ),
    }

    const activeStage = options.getCurrentStage?.() ?? 'empty'
    if (hasWithdrawnSource && activeT0Count === 0 && activeStage !== 'not-measurable') {
      patch.stage = 'recovery'
      patch.recoveryScenario = 'rights'
    }
    else if (opts.hydrateStage) {
      if (workspace.stage === 'lesson' && activeSourceCount === 0) {
        patch.stage = 'not-measurable'
      }
      else {
        patch.stage = workspace.stage
      }
    }

    hasHydratedWorkspace.value = true
    options.onWorkspaceHydrated?.(patch)
  }

  function resetEmptyWorkspaceState(opts: { emitHydration?: boolean, nextVoidId?: string | null } = {}) {
    clientDraftKey.value = makeClientKey('folderless-draft')
    folderlessVoidId.value = opts.nextVoidId ?? null
    lastAppliedVoidId.value = null
    lastAppliedRevision.value = 0
    voidRevision.value = 1
    intentRevision.value = 1
    hasHydratedWorkspace.value = false
    liveNotice.value = null
    discoveryLanes.value = DEFAULT_EMPTY_KB_DISCOVERY_LANES.map(lane => ({ ...lane }))
    liveSources.value = []
    serverHasEntailmentVerifiedT0Block.value = false
    serverMasteryMeasurementAllowed.value = false
    reflectionRedacted.value = false
    assessmentPaused.value = false
    allowLabelledT2Teaching.value = true
    t2OrientationBlock.value = null
    uploadEpoch += 1
    workspaceT2Suppressed = false
    workspaceT2SuppressionEpoch += 1
    uploadBusy.value = false
    uploadNotice.value = null
    uploadError.value = null
    uploadedFolderId.value = null
    uploadedFolderName.value = null
    if (opts.emitHydration) {
      currentIntent.value = createInitialEmptyKbIntent(toValue(options.initialOutcome) ?? '')
      options.onWorkspaceHydrated?.({
        stage: 'empty',
        intent: { ...currentIntent.value },
        reflection: '',
        reflectionSaved: false,
        forceReflection: true,
        clearActionError: true,
        resetActionEpoch: true,
      })
    }
  }

  async function clearVoidIdFromRoute() {
    if (route.query.folderlessVoidId === undefined) return
    const nextQuery = { ...route.query }
    delete nextQuery.folderlessVoidId
    await router.replace({ query: nextQuery })
  }

  async function retryWorkspaceRead(): Promise<void> {
    if (!folderlessVoidId.value) return
    await workspaceQuery.refresh()
  }

  function invalidateAllEpochs() {
    workspaceSyncEpoch += 1
    discoveryEpoch += 1
    discoveryInFlight = false
    mutationEpoch += 1
    intentSaveEpoch += 1
    intentSaveInFlight = false
  }

  /**
   * Server withdrew access (`enabled: false`, Phase G rollback, pilot-scope or
   * Learn V2 refusal, sign-out, account deletion). Wipes every hydrated value
   * (intent, reflection, sources, T2 orientation, lanes), invalidates all
   * in-flight work, drops the Void id from the route so reload cannot
   * re-expose it, and shows a neutral learner-safe notice.
   */
  function withdrawWorkspaceAccess() {
    if (disposed) return
    invalidateAllEpochs()
    resetEmptyWorkspaceState({ emitHydration: true })
    liveNotice.value = EMPTY_KB_ACCESS_WITHDRAWN_NOTICE
    void clearVoidIdFromRoute().catch(() => {})
  }

  /**
   * Runs a Phase G call and converts authoritative access refusals into a
   * workspace wipe. Callers see `EmptyKbAccessWithdrawnError` and, because all
   * epochs were bumped, drop it as stale.
   */
  async function callPhaseG<TArgs, TResult>(
    callable: {
      mutate: (args: TArgs) => Promise<TResult | undefined>
      error: { value: Error | null | undefined }
    },
    args: TArgs,
  ): Promise<TResult> {
    let result: TResult
    try {
      result = await invokeConvexCall(callable, args)
    }
    catch (error) {
      if (isEmptyKbAccessWithdrawnError(error)) {
        withdrawWorkspaceAccess()
        throw new EmptyKbAccessWithdrawnError()
      }
      throw error
    }
    if (isAccessRefusalPayload(result)) {
      withdrawWorkspaceAccess()
      throw new EmptyKbAccessWithdrawnError()
    }
    return result
  }

  async function resetToFreshWorkspace(): Promise<void> {
    invalidateAllEpochs()
    resetEmptyWorkspaceState({ emitHydration: true })
    await clearVoidIdFromRoute()
  }

  watch(
    () => readQueryVoidId(route.query.folderlessVoidId),
    (nextId) => {
      if (nextId === folderlessVoidId.value) return
      invalidateAllEpochs()
      resetEmptyWorkspaceState({
        emitHydration: true,
        nextVoidId: nextId,
      })
    },
  )

  watch(
    () => workspaceQuery.error.value,
    async (err) => {
      if (!err || !folderlessVoidId.value) return
      if (isEmptyKbAccessWithdrawnError(err)) {
        withdrawWorkspaceAccess()
        return
      }
      if (!isDeadOrInvalidVoidIdError(err)) return
      const token = ++workspaceSyncEpoch
      await nextTick()
      if (disposed || token !== workspaceSyncEpoch) return
      if (!folderlessVoidId.value) return
      const activeStage = options.getCurrentStage?.() ?? 'empty'
      const shouldEmitHydration = hasHydratedWorkspace.value || activeStage !== 'empty'
      invalidateAllEpochs()
      resetEmptyWorkspaceState({ emitHydration: shouldEmitHydration })
      if (!shouldEmitHydration) {
        options.onWorkspaceHydrated?.({ resetActionEpoch: true })
      }
      await clearVoidIdFromRoute()
    },
    { immediate: true },
  )

  watch(
    () => workspaceQuery.data.value,
    async (payload) => {
      if (!folderlessVoidId.value) return
      if (!payload || typeof payload !== 'object') return
      if (isAccessRefusalPayload(payload)) {
        withdrawWorkspaceAccess()
        return
      }
      const token = ++workspaceSyncEpoch
      const record = payload as { enabled?: boolean, workspace?: unknown }
      if (record.enabled !== true) return
      const workspace = normalizeProjectedWorkspace(record.workspace)
      await nextTick()
      if (disposed || token !== workspaceSyncEpoch) return
      if (!folderlessVoidId.value) return
      if (!workspace) {
        const activeStage = options.getCurrentStage?.() ?? 'empty'
        const shouldEmitHydration = hasHydratedWorkspace.value || activeStage !== 'empty'
        invalidateAllEpochs()
        resetEmptyWorkspaceState({ emitHydration: shouldEmitHydration })
        if (!shouldEmitHydration) {
          options.onWorkspaceHydrated?.({ resetActionEpoch: true })
        }
        await clearVoidIdFromRoute()
        return
      }
      if (workspace.voidId !== folderlessVoidId.value) return
      const activeStage = options.getCurrentStage?.() ?? 'empty'
      const shouldHydrateStage = !discoveryInFlight && (
        !hasHydratedWorkspace.value
        || activeStage === 'empty'
        || (
          activeStage === 'discovery'
          && !intentSaveInFlight
          && isTerminalWorkspaceStage(workspace.stage)
        )
      )
      applyAuthoritativeWorkspace(workspace, { hydrateStage: shouldHydrateStage })
    },
    { immediate: true },
  )

  async function persistVoidIdInRoute(voidId: string) {
    if (readQueryVoidId(route.query.folderlessVoidId) === voidId) return
    await router.replace({
      query: {
        ...route.query,
        folderlessVoidId: voidId,
      },
    })
  }

  function tryHydrateExternalSupersedingTerminal(
    targetVoidId: string,
    expectedRevision: number,
  ): boolean {
    if (folderlessVoidId.value !== targetVoidId) return false
    const latestPayload = workspaceQuery.data.value as { enabled?: boolean, workspace?: unknown } | null
    const latestWorkspace = latestPayload?.enabled
      ? normalizeProjectedWorkspace(latestPayload.workspace)
      : null
    if (
      latestWorkspace
      && latestWorkspace.voidId === targetVoidId
      && latestWorkspace.revision > expectedRevision
      && isTerminalWorkspaceStage(latestWorkspace.stage)
    ) {
      applyAuthoritativeWorkspace(latestWorkspace, { hydrateStage: true })
      return true
    }
    return false
  }

  function applyDiscoveryOutcome(
    result: LiveClientDiscoveryResult | null,
    outcome: ReturnType<typeof classifyDiscoveryOutcome>,
    preserveNewerWorkspaceT2Suppression = false,
  ) {
    // Lane UI comes strictly from server-confirmed `executedLanes`.
    discoveryLanes.value = buildExecutedDiscoveryLanes(result?.executedLanes)
    if (preserveNewerWorkspaceT2Suppression) {
      allowLabelledT2Teaching.value = false
      assessmentPaused.value = true
      t2OrientationBlock.value = null
      liveNotice.value = ASSESSMENT_PAUSED_NOTICE
      return
    }
    allowLabelledT2Teaching.value = outcome.allowLabelledT2Teaching
    assessmentPaused.value = outcome.assessmentPaused
    t2OrientationBlock.value = outcome.allowLabelledT2Teaching && !outcome.assessmentPaused
      ? normalizeT2OrientationBlock(result?.t2OrientationBlock)
      : null
    if (outcome.assessmentPaused) {
      liveNotice.value = ASSESSMENT_PAUSED_NOTICE
    }
  }

  function transitionAfterDiscovery(outcome: ReturnType<typeof classifyDiscoveryOutcome>) {
    if (outcome.nextStage === 'empty') return
    const activeStage = options.getCurrentStage?.() ?? 'discovery'
    if (activeStage === 'discovery') {
      options.onStageTransition?.(outcome.nextStage, outcome.recoveryScenario ?? undefined)
    }
    else if (outcome.nextStage === 'recovery' && outcome.recoveryScenario === 'rights') {
      options.onStageTransition?.('recovery', 'rights')
    }
  }

  async function runLiveDiscoveryAction(
    targetVoidId: string,
    expectedRevision: number,
    runToken: number,
  ): Promise<void> {
    const startT2SuppressionEpoch = workspaceT2SuppressionEpoch
    discoveryInFlight = true
    // Truthful in-flight state: no client timer ever advances lanes (and never
    // into paid web search) before the server confirms what ran.
    discoveryLanes.value = buildInFlightDiscoveryLanes()
    liveNotice.value = null
    assessmentPaused.value = false

    try {
      // Yield one tick so EmptyKbProvenanceWorkspace commits stage='discovery'
      // before an immediately-resolved discovery action can settle.
      await nextTick()
      if (disposed || runToken !== discoveryEpoch) return

      const rawResult = await callPhaseG(discoverSourcesAction, {
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: targetVoidId as Id<'phaseGFolderlessVoids'>,
          expectedVoidRevision: expectedRevision,
        },
        idempotencyKey: makeClientKey('folderless-discovery'),
      })

      await nextTick()
      if (disposed || runToken !== discoveryEpoch) return

      const result = (rawResult ?? null) as LiveClientDiscoveryResult | null
      const isDenialOrUnavailableFailure = !result || (
        result.ok === false
        && result.reason !== 'assessment_help_denied'
      )
      if (isDenialOrUnavailableFailure && tryHydrateExternalSupersedingTerminal(targetVoidId, expectedRevision)) {
        return
      }

      const outcome = classifyDiscoveryOutcome(result)
      if (outcome.accessWithdrawn) {
        withdrawWorkspaceAccess()
        return
      }
      const preserveNewerWorkspaceT2Suppression = workspaceT2Suppressed
        && workspaceT2SuppressionEpoch > startT2SuppressionEpoch
      applyDiscoveryOutcome(result, outcome, preserveNewerWorkspaceT2Suppression)

      if (result && !outcome.assessmentPaused && !preserveNewerWorkspaceT2Suppression) {
        // Only committed handles from this run (plus accepted T0) stay selectable.
        liveSources.value = reconcileCommittedDiscoverySources(
          liveSources.value,
          Array.isArray(result.candidates) ? result.candidates : [],
          intentRevision.value,
        )
      }

      transitionAfterDiscovery(outcome)
    }
    catch (error) {
      await nextTick()
      if (disposed || runToken !== discoveryEpoch) return
      const outcome = classifyDiscoveryOutcome(null, error)
      if (outcome.accessWithdrawn) {
        withdrawWorkspaceAccess()
        return
      }
      if (!outcome.assessmentPaused && tryHydrateExternalSupersedingTerminal(targetVoidId, expectedRevision)) {
        return
      }
      const preserveNewerWorkspaceT2Suppression = workspaceT2Suppressed
        && workspaceT2SuppressionEpoch > startT2SuppressionEpoch
      applyDiscoveryOutcome(null, outcome, preserveNewerWorkspaceT2Suppression)
      transitionAfterDiscovery(outcome)
    }
    finally {
      if (runToken === discoveryEpoch) {
        discoveryInFlight = false
      }
    }
  }

  async function ensureVoidForIntent(
    intent: VoidIntentState,
    token: number,
  ): Promise<{ voidId: string, revision: number }> {
    if (workspaceReadError.value) {
      throw new Error('Could not load your saved study workspace')
    }
    const title = intent.title.trim()
    const focus = intent.focus.trim()
    const familiarity = normalizeFamiliarity(intent.familiarity)

    if (folderlessVoidId.value) {
      try {
        const intentChanged = title !== currentIntent.value.title
          || focus !== currentIntent.value.focus
          || familiarity !== currentIntent.value.familiarity

        if (intentChanged) {
          const updated = await callPhaseG(updateIntentMutation, {
            folderlessVoidId: folderlessVoidId.value as Id<'phaseGFolderlessVoids'>,
            expectedRevision: voidRevision.value,
            title,
            familiarity,
            focus,
          }) as { enabled?: boolean, voidId?: string | null, revision?: number | null, workspace?: unknown } | undefined

          await nextTick()
          if (disposed || token !== mutationEpoch) {
            throw new Error('Stale folderless Void update cancelled')
          }
          if (!updated?.enabled || !updated.voidId || typeof updated.revision !== 'number') {
            throw new Error('Folderless Void intent update unavailable')
          }
          const workspace = normalizeProjectedWorkspace(updated.workspace)
          if (workspace) {
            applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
          }
          else {
            voidRevision.value = updated.revision
            currentIntent.value = { title, familiarity, focus }
          }
          return { voidId: updated.voidId, revision: updated.revision }
        }

        const resumed = await callPhaseG(createOrResumeMutation, {
          folderlessVoidId: folderlessVoidId.value as Id<'phaseGFolderlessVoids'>,
          clientDraftKey: clientDraftKey.value,
          title,
          familiarity,
          focus,
        }) as { enabled?: boolean, voidId?: string | null, revision?: number | null, workspace?: unknown } | undefined

        await nextTick()
        if (disposed || token !== mutationEpoch) {
          throw new Error('Stale folderless Void resume cancelled')
        }
        if (!resumed?.enabled || !resumed.voidId || typeof resumed.revision !== 'number') {
          throw new Error('Folderless Void resume unavailable')
        }
        const workspace = normalizeProjectedWorkspace(resumed.workspace)
        if (workspace) {
          applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
        }
        else {
          voidRevision.value = resumed.revision
        }
        return { voidId: resumed.voidId, revision: resumed.revision }
      }
      catch (error) {
        if (!isDeadOrInvalidVoidIdError(error) || disposed || token !== mutationEpoch) {
          throw error
        }
        resetEmptyWorkspaceState({ emitHydration: false })
        await clearVoidIdFromRoute()
        if (disposed || token !== mutationEpoch) {
          throw new Error('Stale folderless Void recovery cancelled', { cause: error })
        }
      }
    }

    const created = await callPhaseG(createOrResumeMutation, {
      clientDraftKey: clientDraftKey.value,
      title,
      familiarity,
      focus,
    }) as { enabled?: boolean, voidId?: string | null, revision?: number | null, workspace?: unknown } | undefined

    await nextTick()
    if (disposed || token !== mutationEpoch) {
      throw new Error('Stale folderless Void creation cancelled')
    }
    if (!created?.enabled || !created.voidId || typeof created.revision !== 'number') {
      throw new Error('Folderless Void creation unavailable')
    }

    const workspace = normalizeProjectedWorkspace(created.workspace)
    if (workspace) {
      applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
    }
    else {
      folderlessVoidId.value = created.voidId
      voidRevision.value = created.revision
      currentIntent.value = { title, familiarity, focus }
    }

    await persistVoidIdInRoute(created.voidId)
    return { voidId: created.voidId, revision: created.revision }
  }

  function reconcileInterruptedDiscovery() {
    if (!folderlessVoidId.value) return
    const latestPayload = workspaceQuery.data.value as { enabled?: boolean, workspace?: unknown } | null
    const latestWorkspace = latestPayload?.enabled
      ? normalizeProjectedWorkspace(latestPayload.workspace)
      : null
    if (
      latestWorkspace
      && latestWorkspace.voidId === folderlessVoidId.value
      && latestWorkspace.revision >= Math.max(lastAppliedRevision.value, voidRevision.value)
      && isTerminalWorkspaceStage(latestWorkspace.stage)
    ) {
      applyAuthoritativeWorkspace(latestWorkspace, { hydrateStage: true })
      return
    }
    const nextRunToken = ++discoveryEpoch
    void runLiveDiscoveryAction(folderlessVoidId.value, voidRevision.value, nextRunToken)
  }

  async function startDiscoveryHandler(intent: VoidIntentState): Promise<void> {
    const token = ++mutationEpoch
    const runToken = ++discoveryEpoch
    discoveryInFlight = false

    try {
      const { voidId, revision } = await ensureVoidForIntent(intent, token)
      if (disposed || token !== mutationEpoch || runToken !== discoveryEpoch) return

      void runLiveDiscoveryAction(voidId, revision, runToken)
    }
    catch (error) {
      if (disposed || token !== mutationEpoch) return
      throw error
    }
  }

  async function retryDiscoveryHandler(): Promise<void> {
    const token = ++mutationEpoch
    const runToken = ++discoveryEpoch
    discoveryInFlight = false

    try {
      const { voidId, revision } = await ensureVoidForIntent(currentIntent.value, token)
      if (disposed || token !== mutationEpoch || runToken !== discoveryEpoch) return

      void runLiveDiscoveryAction(voidId, revision, runToken)
    }
    catch (error) {
      if (disposed || token !== mutationEpoch) return
      throw error
    }
  }

  async function saveIntentHandler(intent: VoidIntentState): Promise<void> {
    const token = ++mutationEpoch
    const saveToken = ++intentSaveEpoch
    intentSaveInFlight = true
    const title = intent.title.trim()
    const focus = intent.focus.trim()
    const familiarity = normalizeFamiliarity(intent.familiarity)
    const topicOrFocusChanged = title !== currentIntent.value.title || focus !== currentIntent.value.focus
    const activeStage = options.getCurrentStage?.() ?? 'empty'
    const shouldRestartDiscovery = discoveryInFlight || activeStage === 'discovery'

    try {
      if (shouldRestartDiscovery) {
        // Cancel any in-flight discovery BEFORE awaiting the intent mutation so a settling
        // run cannot hijack stage or wipe out the open intent editor / "Saved" notice.
        discoveryEpoch += 1
        discoveryInFlight = false
      }

      if (!folderlessVoidId.value) {
        try {
          const created = await ensureVoidForIntent({ title, familiarity, focus }, token)
          if (disposed || token !== mutationEpoch) return
          if (shouldRestartDiscovery) {
            const nextRunToken = ++discoveryEpoch
            void runLiveDiscoveryAction(created.voidId, created.revision, nextRunToken)
          }
          return
        }
        catch (error) {
          if (disposed || token !== mutationEpoch) return
          throw error
        }
      }

      let updated: { enabled?: boolean, voidId?: string | null, revision?: number | null, intentRevision?: number | null, workspace?: unknown } | undefined
      try {
        updated = await callPhaseG(updateIntentMutation, {
          folderlessVoidId: folderlessVoidId.value as Id<'phaseGFolderlessVoids'>,
          expectedRevision: voidRevision.value,
          title,
          familiarity,
          focus,
        }) as typeof updated
      }
      catch (error) {
        if (disposed || token !== mutationEpoch) return
        if (!isDeadOrInvalidVoidIdError(error)) {
          if (shouldRestartDiscovery) {
            reconcileInterruptedDiscovery()
          }
          throw error
        }
        resetEmptyWorkspaceState({ emitHydration: false })
        await clearVoidIdFromRoute()
        if (disposed || token !== mutationEpoch) return
        try {
          const created = await ensureVoidForIntent({ title, familiarity, focus }, token)
          if (disposed || token !== mutationEpoch) return
          if (shouldRestartDiscovery) {
            const nextRunToken = ++discoveryEpoch
            void runLiveDiscoveryAction(created.voidId, created.revision, nextRunToken)
          }
          else if (topicOrFocusChanged && activeStage !== 'empty') {
            const nextRunToken = ++discoveryEpoch
            options.onStageTransition?.('discovery')
            void runLiveDiscoveryAction(created.voidId, created.revision, nextRunToken)
          }
          return
        }
        catch (recoveryError) {
          if (disposed || token !== mutationEpoch) return
          throw recoveryError
        }
      }

      await nextTick()
      if (disposed || token !== mutationEpoch) return

      if (!updated?.enabled || !updated.voidId || typeof updated.revision !== 'number') {
        if (shouldRestartDiscovery) {
          reconcileInterruptedDiscovery()
        }
        throw new Error('Could not persist Void intent')
      }

      if (topicOrFocusChanged) {
        // Cancel any in-flight prior-topic discovery run (backend A13 alignment).
        discoveryEpoch += 1
        discoveryInFlight = false
      }

      const workspace = normalizeProjectedWorkspace(updated.workspace)
      if (workspace) {
        applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
      }
      else {
        voidRevision.value = updated.revision
        if (typeof updated.intentRevision === 'number') {
          intentRevision.value = updated.intentRevision
        }
        currentIntent.value = { title, familiarity, focus }
        if (topicOrFocusChanged) {
          liveSources.value = liveSources.value.filter(source => source.tier === 'T0')
        }
      }

      if (shouldRestartDiscovery) {
        const nextRunToken = ++discoveryEpoch
        void runLiveDiscoveryAction(updated.voidId, updated.revision, nextRunToken)
        return
      }

      const resultingSources = workspace?.sources ?? liveSources.value
      const hasWithdrawnSource = resultingSources.some(
        source => source.rightsWithdrawn === true || source.rightsStatus === 'prohibited',
      )
      const activeSourceCount = resultingSources.filter(
        source => source.rightsWithdrawn !== true && source.rightsStatus !== 'prohibited',
      ).length

      if (topicOrFocusChanged && activeSourceCount === 0 && !hasWithdrawnSource && activeStage !== 'empty') {
        const nextRunToken = ++discoveryEpoch
        options.onStageTransition?.('discovery')
        void runLiveDiscoveryAction(updated.voidId, updated.revision, nextRunToken)
      }
    }
    finally {
      if (saveToken === intentSaveEpoch) {
        intentSaveInFlight = false
      }
    }
  }

  async function promoteSourceHandler(publicSourceId: string): Promise<void> {
    if (!folderlessVoidId.value) {
      throw new Error('Folderless Void is not ready')
    }
    // Only committed handles are selectable; never guess a source revision.
    const source = liveSources.value.find(item => item.publicSourceId === publicSourceId)
    if (!source) {
      throw new Error('Study source is no longer available')
    }
    const token = ++mutationEpoch
    const expectedSourceRevision = source.revision

    let promoted: { enabled?: boolean, promoted?: boolean, workspace?: unknown } | undefined
    try {
      promoted = await callPhaseG(promoteSourceMutation, {
        folderlessVoidId: folderlessVoidId.value as Id<'phaseGFolderlessVoids'>,
        publicSourceId,
        ...(source.id ? { sourceId: source.id as Id<'phaseGFolderlessSources'> } : {}),
        expectedSourceRevision,
        declaredTier: 'T1',
      }) as typeof promoted
    }
    catch (error) {
      if (disposed || token !== mutationEpoch) return
      throw error
    }

    await nextTick()
    if (disposed || token !== mutationEpoch) return

    if (!promoted?.enabled || !promoted.promoted) {
      throw new Error('Source promotion unavailable')
    }

    const workspace = normalizeProjectedWorkspace(promoted.workspace)
    if (workspace) {
      applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
    }
  }

  async function undoPromoteSourceHandler(publicSourceId: string): Promise<void> {
    if (!folderlessVoidId.value) {
      throw new Error('Folderless Void is not ready')
    }
    // Only committed handles are selectable; never guess a source revision.
    const source = liveSources.value.find(item => item.publicSourceId === publicSourceId)
    if (!source) {
      throw new Error('Study source is no longer available')
    }
    const token = ++mutationEpoch
    const expectedSourceRevision = source.revision

    let undone: { enabled?: boolean, undone?: boolean, workspace?: unknown } | undefined
    try {
      undone = await callPhaseG(undoPromoteMutation, {
        folderlessVoidId: folderlessVoidId.value as Id<'phaseGFolderlessVoids'>,
        publicSourceId,
        ...(source.id ? { sourceId: source.id as Id<'phaseGFolderlessSources'> } : {}),
        expectedSourceRevision,
      }) as typeof undone
    }
    catch (error) {
      if (disposed || token !== mutationEpoch) return
      throw error
    }

    await nextTick()
    if (disposed || token !== mutationEpoch) return

    if (!undone?.enabled || !undone.undone) {
      throw new Error('Source undo unavailable')
    }

    const workspace = normalizeProjectedWorkspace(undone.workspace)
    if (workspace) {
      applyAuthoritativeWorkspace(workspace, { hydrateStage: false })
    }
  }

  async function saveReflectionHandler(reflection: string): Promise<void> {
    if (reflectionRedacted.value) {
      throw new Error('Reflection editing is paused while an assessment is open')
    }
    const token = ++mutationEpoch
    let saved: { enabled?: boolean, saved?: boolean, workspace?: unknown } | undefined
    try {
      const targetVoidId = folderlessVoidId.value
        ?? (await ensureVoidForIntent(currentIntent.value, token)).voidId
      if (disposed || token !== mutationEpoch) return

      saved = await callPhaseG(saveReflectionMutation, {
        folderlessVoidId: targetVoidId as Id<'phaseGFolderlessVoids'>,
        expectedRevision: voidRevision.value,
        reflection,
      }) as typeof saved
    }
    catch (error) {
      if (disposed || token !== mutationEpoch) return
      throw error
    }

    await nextTick()
    if (disposed || token !== mutationEpoch) return

    if (!saved?.enabled || !saved.saved) {
      throw new Error('Could not save exploratory reflection')
    }

    const workspace = normalizeProjectedWorkspace(saved.workspace)
    if (workspace) {
      applyAuthoritativeWorkspace(workspace, { hydrateStage: false, forceReflection: true })
    }
  }

  async function uploadStudyFile(file: File): Promise<EmptyKbFileUploadedEvent | null> {
    const validation = validateEmptyKbUploadFile(file)
    if (!validation.ok) {
      uploadError.value = validation.message
      uploadNotice.value = null
      return null
    }

    const token = ++uploadEpoch
    uploadBusy.value = true
    uploadError.value = null
    uploadNotice.value = null

    try {
      const explicitFolderId = toValue(options.selectedFolderId)?.trim() || ''
      const existingFolders = allFolders.value ?? []
      let targetFolderId = explicitFolderId || uploadedFolderId.value || ''
      let targetFolderName = uploadedFolderName.value || ''

      if (targetFolderId) {
        const matched = existingFolders.find(folder => String(folder._id) === targetFolderId)
        targetFolderName = matched?.name ?? targetFolderName ?? 'Study sources'
      }
      else {
        const derivedName = (currentIntent.value.title.trim() || 'Study sources').slice(0, 100)
        const existingMatch = existingFolders.find(
          folder => folder.name.trim().toLowerCase() === derivedName.toLowerCase(),
        )
        if (existingMatch) {
          targetFolderId = String(existingMatch._id)
          targetFolderName = existingMatch.name
        }
        else {
          const createdId = await invokeConvexCall(createFolderMutation, {
            name: derivedName,
            description: 'Created from folderless study workspace',
          }) as Id<'folders'> | undefined
          await nextTick()
          if (disposed || token !== uploadEpoch) return null
          if (!createdId) {
            throw new Error('Could not prepare study folder')
          }
          targetFolderId = String(createdId)
          targetFolderName = derivedName
        }
      }

      const uploadUrl = await invokeConvexCall(generateUploadUrlMutation, {}) as string | undefined
      await nextTick()
      if (disposed || token !== uploadEpoch) return null
      if (!uploadUrl) {
        throw new Error('Could not prepare file upload')
      }

      const response = await fetch(uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': validation.contentType },
        body: file,
      })
      if (disposed || token !== uploadEpoch) return null
      if (!response.ok) {
        throw new Error('File upload failed')
      }
      const uploadBody = await response.json() as { storageId?: string }
      if (disposed || token !== uploadEpoch) return null
      if (!uploadBody?.storageId) {
        throw new Error('Upload response missing file reference')
      }

      const documentId = await invokeConvexCall(createDocumentMutation, {
        folderId: targetFolderId as Id<'folders'>,
        filename: file.name,
        fileId: uploadBody.storageId as Id<'_storage'>,
        fileSize: file.size,
      }) as Id<'documents'> | undefined

      await nextTick()
      if (disposed || token !== uploadEpoch) return null
      if (!documentId) {
        throw new Error('Could not attach uploaded file')
      }

      uploadedFolderId.value = targetFolderId
      uploadedFolderName.value = targetFolderName || 'Study sources'
      uploadNotice.value = `Uploaded ${file.name} to ${uploadedFolderName.value}. Your file is being indexed for study.`

      const payload: EmptyKbFileUploadedEvent = {
        folderId: targetFolderId,
        folderName: uploadedFolderName.value,
        documentId: String(documentId),
        filename: file.name,
      }
      options.onFileUploaded?.(payload)
      return payload
    }
    catch {
      await nextTick()
      if (disposed || token !== uploadEpoch) return null
      uploadError.value = 'Could not upload this file right now. Please try again.'
      return null
    }
    finally {
      if (!disposed && token === uploadEpoch) {
        uploadBusy.value = false
      }
    }
  }

  return {
    folderlessVoidId,
    voidRevision,
    intentRevision,
    currentIntent,
    discoveryLanes,
    exploratoryBridge,
    uiSources,
    uiBlocks,
    practice,
    recovery,
    excerptsRedacted,
    reflectionRedacted,
    serverMasteryMeasurementAllowed,
    liveNotice,
    workspaceReadError,
    retryWorkspaceRead,
    resetToFreshWorkspace,
    uploadBusy,
    uploadNotice,
    uploadError,
    uploadedFolderId,
    startDiscoveryHandler,
    retryDiscoveryHandler,
    saveIntentHandler,
    promoteSourceHandler,
    undoPromoteSourceHandler,
    saveReflectionHandler,
    uploadStudyFile,
  }
}
