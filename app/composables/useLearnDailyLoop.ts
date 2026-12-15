import { computed, effectScope, onScopeDispose, ref, shallowRef, toValue, watch, type ComputedRef, type EffectScope, type MaybeRefOrGetter, type Ref } from 'vue'
import { api } from '#convex/api'
import {
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  M2_DEFAULT_MIN_REST_MINUTES,
  M2_ENERGY_MODE_MINUTES,
  computeDailyEnergyPlan,
  localDateAtInstant,
  validateWeeklyAvailabilityBudget,
  type DailyEnergyPlanResult,
  type M2DailyEnergyMode,
  type M2MisconceptionStatus,
  type M2SubjectLifecycle,
  type M2SubjectPriority,
  type MissedSessionReflowResult,
  type SubjectFeasibilityResult,
} from '~~/shared/learn-m2-timetable'
import type { M2ParentPostAdvanceLifecycle } from '~~/shared/learn-m2-expanding-maps'
import { LEARN_M2_ICS_MIME_TYPE } from '~~/shared/learn-m2-ics-export'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import {
  DAILY_LOOP_MAX_CANDIDATE_TITLE_CHARS,
  buildAdvanceIdempotencyKey,
  buildFeasibilityTradeoffOptions,
  buildSevenDayRibbon,
  downloadTextArtifact,
  expandDailyWindowsForTargetCap,
  formatBudgetMinutes,
  formatDailyLoopError,
  formatEnergyModeLabel,
  formatMinutesCompact,
  formatSlotDateTime,
  isAccessRefusalError,
  isDisabledEnvelope,
  isLearnM2DailyLoopEnabled,
  isWithdrawnSourceError,
  sanitizeEnergySelectionResponse,
  sanitizeFeasibilityResponse,
  sanitizeIcsExportResponse,
  sanitizeMisconceptionRegisterResponse,
  sanitizePortfolioResponse,
  sanitizeProgressionProposalResponse,
  sanitizeReflowResponse,
  sanitizeTimetableResponse,
  sanitizeTranscriptExportResponse,
  sanitizeWeeklyBudgetResponse,
  sanitizeWeeklyReviewResponse,
  validateAdvanceNextLevelPayload,
  validateHorizonDaysClient,
  validateMisconceptionUpdatePayload,
  validateMoveToMaintenancePayload,
  validatePortfolioSettingsPayload,
  type DailyLoopFeasibilityTradeoffOption,
  type DailyLoopIcsExportDto,
  type DailyLoopMisconceptionItemDto,
  type DailyLoopMisconceptionRegisterDto,
  type DailyLoopPane,
  type DailyLoopPortfolioResponseDto,
  type DailyLoopPortfolioSubjectDto,
  type DailyLoopProgressionProposalDto,
  type DailyLoopTimetableResponseDto,
  type DailyLoopWeekRibbonCell,
  type DailyLoopWeeklyBudgetProfileDto,
  type DailyLoopWeeklyReviewSummaryDto,
} from '~/utils/learn-daily-loop'

export interface LearnDailyLoopClient {
  query: <TResult = unknown>(ref: unknown, args: Record<string, unknown>) => Promise<TResult>
  mutation: <TResult = unknown>(ref: unknown, args: Record<string, unknown>) => Promise<TResult>
}

export interface LearnDailyLoopAccessOverride {
  allowed: MaybeRefOrGetter<boolean>
  checkingAccess: MaybeRefOrGetter<boolean>
}

export interface UseLearnDailyLoopOptions {
  enabled?: MaybeRefOrGetter<boolean | undefined>
  client?: LearnDailyLoopClient | null
  access?: LearnDailyLoopAccessOverride | null
  nowUtcMs?: MaybeRefOrGetter<number | undefined>
  initialPane?: DailyLoopPane
  downloadHandler?: (filename: string, content: string, mimeType: string) => boolean
}

export interface DailyLoopFeasibilityPreviewState {
  readonly candidateVoidId: string | null
  readonly candidateTitle: string
  readonly lifecycle: M2SubjectLifecycle
  readonly priority: M2SubjectPriority
  readonly requestedWeeklyMinutes: number
  readonly feasibility: SubjectFeasibilityResult
}

export interface DailyLoopActionFeedback {
  readonly tone: 'success' | 'attention' | 'error' | 'primary'
  readonly message: string
}

export interface UseLearnDailyLoopReturn {
  enabled: ComputedRef<boolean>
  allowed: ComputedRef<boolean>
  checkingAccess: ComputedRef<boolean>
  serverDisabled: Ref<boolean>
  accessDenied: Ref<boolean>
  expandingMapsDisabledByServer: Ref<boolean>
  isRenderable: ComputedRef<boolean>
  canInteract: ComputedRef<boolean>
  ctaDisabled: ComputedRef<boolean>
  activePane: Ref<DailyLoopPane>
  selectedSubjectId: Ref<string | null>
  misconceptionFilter: Ref<'all' | M2MisconceptionStatus>
  loading: Ref<boolean>
  busyAction: Ref<string | null>
  syncError: Ref<string | null>
  actionFeedback: Ref<DailyLoopActionFeedback | null>
  liveAnnouncement: Ref<string>
  portfolio: Ref<DailyLoopPortfolioResponseDto | null>
  weeklyBudget: Ref<DailyLoopWeeklyBudgetProfileDto | null>
  timetableState: Ref<DailyLoopTimetableResponseDto | null>
  weeklyReview: Ref<DailyLoopWeeklyReviewSummaryDto | null>
  misconceptionRegister: Ref<DailyLoopMisconceptionRegisterDto | null>
  activeEnergyMode: ComputedRef<M2DailyEnergyMode>
  activeEnergyPlan: ComputedRef<DailyEnergyPlanResult | null>
  todayLocalDate: ComputedRef<string>
  weekRibbon: ComputedRef<readonly DailyLoopWeekRibbonCell[]>
  reflowState: Ref<{
    applied: boolean
    deferred: boolean
    inventoryTruncated: boolean
    result: MissedSessionReflowResult | null
  }>
  feasibilityPreview: Ref<DailyLoopFeasibilityPreviewState | null>
  tradeoffOptions: ComputedRef<readonly DailyLoopFeasibilityTradeoffOption[]>
  selectedTradeoffId: Ref<string | null>
  easingDecision: Ref<'accepted' | 'kept' | null>
  acceptedEasingTargetMinutes: Ref<number | null>
  confirmedPracticeKeys: Ref<Record<string, boolean>>
  progressionProposals: Ref<Record<string, DailyLoopProgressionProposalDto>>
  progressionLoadingIds: Ref<Record<string, boolean>>
  withdrawnLockedSubjectIds: Ref<readonly string[]>
  lastIcsExport: Ref<DailyLoopIcsExportDto | null>
  lastTranscriptExportAt: Ref<number | null>
  selectPane: (pane: DailyLoopPane, focusSubjectId?: string | null) => void
  refreshAll: () => Promise<boolean>
  selectEnergyMode: (mode: M2DailyEnergyMode) => Promise<boolean>
  previewMissedReflow: () => Promise<boolean>
  applyMissedReflow: () => Promise<boolean>
  deferMissedReflow: () => void
  previewSubjectActivation: (
    subject: DailyLoopPortfolioSubjectDto,
    overrides?: { lifecycle?: M2SubjectLifecycle, priority?: M2SubjectPriority, requestedWeeklyMinutes?: number },
  ) => Promise<SubjectFeasibilityResult | null>
  cancelFeasibilityPreview: () => void
  selectTradeoffOption: (optionId: string) => void
  confirmFeasibilityTradeoff: () => Promise<boolean>
  updateSubjectSettings: (input: {
    learningVoidId: string
    lifecycle: M2SubjectLifecycle
    priority: M2SubjectPriority
    targetWeeklyMinutes?: number
  }) => Promise<boolean>
  saveWeeklyBudgetCap: (weeklyMinutesCap: number) => Promise<boolean>
  acceptLighterWeek: () => Promise<boolean>
  keepCurrentPace: () => void
  updateMisconception: (input: {
    resolutionKey?: string
    tag: string
    objectiveId?: string | null
    conceptKey?: string | null
    status: M2MisconceptionStatus
    learnerNote?: string
  }) => Promise<boolean>
  confirmMisconceptionPractice: (item: DailyLoopMisconceptionItemDto) => Promise<boolean>
  loadProgressionProposal: (learningVoidId: string) => Promise<DailyLoopProgressionProposalDto | null>
  moveSubjectToMaintenance: (
    learningVoidId: string,
    overrides?: { maintenanceCadenceDays?: number, targetWeeklyMinutes?: number },
  ) => Promise<boolean>
  advanceSubjectToNextLevel: (
    learningVoidId: string,
    options: {
      parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle
      nextTitle?: string
      targetWeeklyMinutes?: number
      maintenanceCadenceDays?: number
    },
  ) => Promise<boolean>
  exportIcsSchedule: (learningVoidId?: string) => Promise<DailyLoopIcsExportDto | null>
  exportAcademicTranscript: (format: 'markdown' | 'json', learningVoidId?: string) => Promise<boolean>
  clearActionFeedback: () => void
}

export function useLearnDailyLoop(options: UseLearnDailyLoopOptions = {}): UseLearnDailyLoopReturn {
  const resolveEnabled = (): boolean => {
    const explicit = toValue(options.enabled)
    return explicit !== undefined ? Boolean(explicit) : isLearnM2DailyLoopEnabled()
  }
  const enabled = computed<boolean>(() => resolveEnabled())

  // Lazily bind `useLearnV2Access()` and `useConvex()` ONLY while enabled is true,
  // guaranteeing 0 Convex subscriptions/queries in default off-mode (`G-04`, `G-07`).
  const liveAccess = shallowRef<{ allowed: ComputedRef<boolean>, checkingAccess: ComputedRef<boolean> } | null>(null)
  let accessScope: EffectScope | null = null
  let defaultConvexClient: LearnDailyLoopClient | null = null

  function bindRuntimeContext() {
    if (options.access && options.client) return
    if (!options.access && !accessScope) {
      accessScope = effectScope(true)
      liveAccess.value = accessScope.run(() => useLearnV2Access()) ?? null
    }
    if (!options.client && !defaultConvexClient && import.meta.client) {
      type RawConvexClient = {
        query?: (ref: unknown, args: Record<string, unknown>) => Promise<unknown>
        mutation?: (ref: unknown, args: Record<string, unknown>) => Promise<unknown>
      }
      let rawConvex: RawConvexClient | null = null
      try {
        rawConvex = useConvex() as unknown as RawConvexClient | null
      }
      catch {
        // Unavailable in isolated test harnesses without a mounted Nuxt Convex plugin.
      }
      if (rawConvex && typeof rawConvex.query === 'function' && typeof rawConvex.mutation === 'function') {
        const boundConvex = rawConvex
        defaultConvexClient = {
          query: (ref, args) => boundConvex.query!(ref, args) as Promise<never>,
          mutation: (ref, args) => boundConvex.mutation!(ref, args) as Promise<never>,
        }
      }
    }
  }

  function releaseRuntimeContext() {
    if (accessScope) {
      accessScope.stop()
      accessScope = null
      liveAccess.value = null
    }
  }

  if (enabled.value) {
    bindRuntimeContext()
  }

  onScopeDispose(() => {
    releaseRuntimeContext()
  })

  const allowed = computed<boolean>(() => {
    if (!enabled.value) return false
    if (options.access) return Boolean(toValue(options.access.allowed))
    return Boolean(liveAccess.value?.allowed.value)
  })

  const checkingAccess = computed<boolean>(() => {
    if (!enabled.value) return false
    if (options.access) return Boolean(toValue(options.access.checkingAccess))
    return liveAccess.value ? Boolean(liveAccess.value.checkingAccess.value) : true
  })

  function getClient(): LearnDailyLoopClient | null {
    if (options.client) return options.client
    return defaultConvexClient
  }

  const downloadFile = options.downloadHandler ?? downloadTextArtifact

  const serverDisabled = ref(false)
  const accessDenied = ref(false)
  const expandingMapsDisabledByServer = ref(false)
  const activePane = ref<DailyLoopPane>(options.initialPane ?? 'today')
  const selectedSubjectId = ref<string | null>(null)
  const misconceptionFilter = ref<'all' | M2MisconceptionStatus>('all')
  const loading = ref(false)
  const busyAction = ref<string | null>(null)
  const syncError = ref<string | null>(null)
  const actionFeedback = ref<DailyLoopActionFeedback | null>(null)
  const liveAnnouncement = ref('')

  const portfolio = ref<DailyLoopPortfolioResponseDto | null>(null)
  const weeklyBudget = ref<DailyLoopWeeklyBudgetProfileDto | null>(null)
  const timetableState = ref<DailyLoopTimetableResponseDto | null>(null)
  const weeklyReview = ref<DailyLoopWeeklyReviewSummaryDto | null>(null)
  const misconceptionRegister = ref<DailyLoopMisconceptionRegisterDto | null>(null)
  const serverEnergyPlan = ref<DailyEnergyPlanResult | null>(null)
  const reflowState = ref<{
    applied: boolean
    deferred: boolean
    inventoryTruncated: boolean
    result: MissedSessionReflowResult | null
  }>({
    applied: false,
    deferred: false,
    inventoryTruncated: false,
    result: null,
  })
  const feasibilityPreview = ref<DailyLoopFeasibilityPreviewState | null>(null)
  const selectedTradeoffId = ref<string | null>(null)
  const easingDecision = ref<'accepted' | 'kept' | null>(null)
  const acceptedEasingTargetMinutes = ref<number | null>(null)
  const confirmedPracticeKeys = ref<Record<string, boolean>>({})
  const progressionProposals = ref<Record<string, DailyLoopProgressionProposalDto>>({})
  const progressionLoadingIds = ref<Record<string, boolean>>({})
  const withdrawnLockedSubjectIds = ref<string[]>([])
  const lastIcsExport = ref<DailyLoopIcsExportDto | null>(null)
  const lastTranscriptExportAt = ref<number | null>(null)

  // Monotonic generation tokens guarding every async boundary (G-08):
  // - `wipeEpoch` increments on disable/refusal/wipe to invalidate ALL in-flight reads & mutations.
  // - `refreshToken` increments on every `refreshAll()` and withdrawal lock so older reads never overwrite newer ones.
  // - `progressionEpoch` + `progressionSubjectTokens` guard delayed progression proposal reads against withdrawal races.
  let wipeEpoch = 0
  let refreshToken = 0
  let progressionEpoch = 0
  const progressionSubjectTokens = new Map<string, number>()
  // Deterministic idempotency key cache for retry stability on advanceMissionToNextLevel (G-08).
  const advanceIdempotencyKeys = new Map<string, string>()

  function getNowUtcMs(): number {
    const provided = toValue(options.nowUtcMs)
    return typeof provided === 'number' && Number.isFinite(provided) ? Math.trunc(provided) : Date.now()
  }

  const isRenderable = computed(() =>
    enabled.value && !serverDisabled.value && !accessDenied.value,
  )

  const canInteract = computed(() =>
    enabled.value
    && !serverDisabled.value
    && !accessDenied.value
    && !checkingAccess.value
    && allowed.value,
  )

  const ctaDisabled = computed(() =>
    !canInteract.value || busyAction.value !== null,
  )

  const timezone = computed(() =>
    weeklyBudget.value?.timezone
    || timetableState.value?.timetable.timezone
    || portfolio.value?.weeklyBudgetSummary.timezone
    || 'UTC',
  )

  const todayLocalDate = computed(() => localDateAtInstant(getNowUtcMs(), timezone.value))

  const activeEnergyMode = computed<M2DailyEnergyMode>(() => {
    const sel = weeklyBudget.value?.dailyEnergySelection
    if (sel && sel.localDate === todayLocalDate.value) return sel.mode
    if (serverEnergyPlan.value && serverEnergyPlan.value.localDate === todayLocalDate.value) {
      return serverEnergyPlan.value.mode
    }
    return weeklyBudget.value?.preferredEnergyMode ?? 'standard_25'
  })

  const activeEnergyPlan = computed<DailyEnergyPlanResult | null>(() => {
    if (
      serverEnergyPlan.value
      && serverEnergyPlan.value.localDate === todayLocalDate.value
      && serverEnergyPlan.value.mode === activeEnergyMode.value
    ) {
      return serverEnergyPlan.value
    }
    const blocks = timetableState.value?.timetable.blocks ?? []
    const todayBlocks = blocks.filter(b => b.localDate === todayLocalDate.value)
    if (todayBlocks.length === 0) return null
    return computeDailyEnergyPlan({
      mode: activeEnergyMode.value,
      localDate: todayLocalDate.value,
      todayBlocks,
    })
  })

  const weekRibbon = computed<readonly DailyLoopWeekRibbonCell[]>(() =>
    buildSevenDayRibbon(
      timetableState.value?.timetable ?? null,
      getNowUtcMs(),
      timezone.value,
      activeEnergyMode.value,
      activeEnergyPlan.value,
    ),
  )

  const tradeoffOptions = computed<readonly DailyLoopFeasibilityTradeoffOption[]>(() =>
    buildFeasibilityTradeoffOptions(feasibilityPreview.value?.feasibility ?? null),
  )

  watch(tradeoffOptions, (nextOptions) => {
    if (nextOptions.length === 0) {
      selectedTradeoffId.value = null
      return
    }
    if (!selectedTradeoffId.value || !nextOptions.some(o => o.id === selectedTradeoffId.value)) {
      selectedTradeoffId.value = nextOptions[0]!.id
    }
  }, { immediate: true })

  function announce(message: string) {
    liveAnnouncement.value = message
  }

  function clearActionFeedback() {
    actionFeedback.value = null
  }

  function wipeAllHydratedState(flags?: { serverDisabled?: boolean, accessDenied?: boolean }) {
    wipeEpoch += 1
    refreshToken += 1
    progressionEpoch += 1
    progressionSubjectTokens.clear()
    loading.value = false
    busyAction.value = null
    syncError.value = null
    actionFeedback.value = null
    liveAnnouncement.value = ''
    portfolio.value = null
    weeklyBudget.value = null
    timetableState.value = null
    weeklyReview.value = null
    misconceptionRegister.value = null
    serverEnergyPlan.value = null
    reflowState.value = {
      applied: false,
      deferred: false,
      inventoryTruncated: false,
      result: null,
    }
    feasibilityPreview.value = null
    selectedTradeoffId.value = null
    easingDecision.value = null
    acceptedEasingTargetMinutes.value = null
    confirmedPracticeKeys.value = {}
    progressionProposals.value = {}
    progressionLoadingIds.value = {}
    withdrawnLockedSubjectIds.value = []
    lastIcsExport.value = null
    lastTranscriptExportAt.value = null
    advanceIdempotencyKeys.clear()
    if (flags?.serverDisabled !== undefined) {
      serverDisabled.value = flags.serverDisabled
    }
    if (flags?.accessDenied !== undefined) {
      accessDenied.value = flags.accessDenied
    }
  }

  function lockWithdrawnSubject(learningVoidId?: string) {
    progressionEpoch += 1
    refreshToken += 1
    loading.value = false
    lastIcsExport.value = null
    lastTranscriptExportAt.value = null
    if (learningVoidId) {
      progressionSubjectTokens.set(learningVoidId, (progressionSubjectTokens.get(learningVoidId) ?? 0) + 1)
      if (!withdrawnLockedSubjectIds.value.includes(learningVoidId)) {
        withdrawnLockedSubjectIds.value = [...withdrawnLockedSubjectIds.value, learningVoidId]
      }
      progressionProposals.value = Object.fromEntries(
        Object.entries(progressionProposals.value).filter(([key]) => key !== learningVoidId),
      )
      progressionLoadingIds.value = Object.fromEntries(
        Object.entries(progressionLoadingIds.value).filter(([key]) => key !== learningVoidId),
      )
      if (
        feasibilityPreview.value
        && (
          feasibilityPreview.value.candidateVoidId === learningVoidId
          || feasibilityPreview.value.feasibility.proposedRebalances.some(r => r.learningVoidId === learningVoidId)
          || feasibilityPreview.value.feasibility.suggestedLifecycleChanges.some(c => c.learningVoidId === learningVoidId)
        )
      ) {
        feasibilityPreview.value = null
        selectedTradeoffId.value = null
      }
    }
    else {
      progressionSubjectTokens.clear()
      portfolio.value = null
      timetableState.value = null
      weeklyReview.value = null
      misconceptionRegister.value = null
      serverEnergyPlan.value = null
      reflowState.value = {
        applied: false,
        deferred: false,
        inventoryTruncated: false,
        result: null,
      }
      feasibilityPreview.value = null
      selectedTradeoffId.value = null
      progressionProposals.value = {}
      progressionLoadingIds.value = {}
    }
    actionFeedback.value = {
      tone: 'error',
      message: 'A backing source was withdrawn or invalidated. Affected actions are locked until sources are refreshed.',
    }
    announce('Backing source withdrawn. Refreshing your study context.')
  }

  function handleEndpointError(error: unknown, fallback: string, subjectId?: string): void {
    if (isAccessRefusalError(error)) {
      wipeAllHydratedState({ accessDenied: true })
      return
    }
    if (isWithdrawnSourceError(error)) {
      lockWithdrawnSubject(subjectId)
      void refreshAll()
      return
    }
    actionFeedback.value = {
      tone: 'error',
      message: formatDailyLoopError(error, fallback),
    }
  }

  async function fetchMissedReflowPreview(
    epoch: number,
    readToken: number,
    nowUtcMs: number,
  ): Promise<boolean> {
    if (!canInteract.value) return false
    const client = getClient()
    if (!client) return false

    const isCurrent = () => epoch === wipeEpoch && readToken === refreshToken
    const horizonDays = validateHorizonDaysClient(14)

    try {
      const raw = await client.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
        nowUtcMs,
        horizonDays,
        apply: false,
      })
      if (!isCurrent()) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const parsed = sanitizeReflowResponse(raw)
      if (!parsed) return false
      if (reflowState.value.applied || reflowState.value.deferred) {
        return true
      }
      reflowState.value = {
        applied: false,
        deferred: false,
        inventoryTruncated: parsed.inventoryTruncated,
        result: parsed.result,
      }
      return true
    }
    catch (error) {
      if (!isCurrent()) return false
      if (isAccessRefusalError(error)) {
        wipeAllHydratedState({ accessDenied: true })
        return false
      }
      if (isWithdrawnSourceError(error)) {
        lockWithdrawnSubject()
        return false
      }
      return false
    }
  }

  async function runRefreshAll(skipReflowPreview = false): Promise<boolean> {
    if (!canInteract.value) return false
    const client = getClient()
    if (!client) return false

    const epoch = wipeEpoch
    const readToken = ++refreshToken
    const isCurrentRead = () => epoch === wipeEpoch && readToken === refreshToken
    const nowUtcMs = getNowUtcMs()
    loading.value = true
    syncError.value = null

    try {
      const [portfolioRaw, budgetRaw, timetableRaw, reviewRaw, misconceptionsRaw] = await Promise.all([
        client.query(api.learnM2DailyLoop.listSubjectPortfolio, { includeArchived: false, nowUtcMs }),
        client.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {}),
        client.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, { nowUtcMs, horizonDays: 7 }),
        client.query(api.learnM2DailyLoop.getWeeklyReviewSummary, { nowUtcMs }),
        client.query(api.learnM2DailyLoop.getMisconceptionRegister, { limit: 50 }),
      ])

      if (!isCurrentRead()) return false

      if (
        isDisabledEnvelope(portfolioRaw)
        || isDisabledEnvelope(budgetRaw)
        || isDisabledEnvelope(timetableRaw)
        || isDisabledEnvelope(reviewRaw)
        || isDisabledEnvelope(misconceptionsRaw)
      ) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }

      const nextPortfolio = sanitizePortfolioResponse(portfolioRaw)
      const nextBudget = sanitizeWeeklyBudgetResponse(budgetRaw)
      const nextTimetable = sanitizeTimetableResponse(timetableRaw)
      const nextReview = sanitizeWeeklyReviewResponse(reviewRaw)
      const nextMisconceptions = sanitizeMisconceptionRegisterResponse(misconceptionsRaw)

      if (!nextPortfolio || !nextBudget || !nextTimetable || !nextReview || !nextMisconceptions) {
        syncError.value = 'Could not verify your weekly timetable payload. Your saved subjects and proofs are untouched.'
        return false
      }

      portfolio.value = nextPortfolio
      weeklyBudget.value = nextBudget
      timetableState.value = nextTimetable
      weeklyReview.value = nextReview
      misconceptionRegister.value = nextMisconceptions
      syncError.value = null

      if (!selectedSubjectId.value && nextPortfolio.subjects.length > 0) {
        selectedSubjectId.value = nextPortfolio.subjects[0]!.learningVoidId
      }

      if (!skipReflowPreview && !reflowState.value.applied && !reflowState.value.deferred) {
        await fetchMissedReflowPreview(epoch, readToken, nowUtcMs)
        if (!isCurrentRead()) return false
      }

      return true
    }
    catch (error) {
      if (!isCurrentRead()) return false
      if (isAccessRefusalError(error)) {
        wipeAllHydratedState({ accessDenied: true })
        return false
      }
      if (isWithdrawnSourceError(error)) {
        lockWithdrawnSubject()
        return false
      }
      syncError.value = formatDailyLoopError(
        error,
        'Could not sync your weekly timetable right now. Your saved subjects, study minutes, and sealed proofs are untouched.',
      )
      return false
    }
    finally {
      if (isCurrentRead()) {
        loading.value = false
      }
    }
  }

  function refreshAll(): Promise<boolean> {
    return runRefreshAll(false)
  }

  function selectPane(pane: DailyLoopPane, focusSubjectId?: string | null) {
    activePane.value = pane
    if (focusSubjectId !== undefined) {
      selectedSubjectId.value = focusSubjectId
    }
    const targetId = focusSubjectId ?? selectedSubjectId.value ?? portfolio.value?.subjects[0]?.learningVoidId ?? null
    if (pane === 'portfolio' && targetId && !expandingMapsDisabledByServer.value && canInteract.value) {
      if (
        !progressionProposals.value[targetId]
        && !progressionLoadingIds.value[targetId]
        && !withdrawnLockedSubjectIds.value.includes(targetId)
      ) {
        void loadProgressionProposal(targetId)
      }
    }
  }

  async function selectEnergyMode(mode: M2DailyEnergyMode): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    const nowUtcMs = getNowUtcMs()
    const localDate = todayLocalDate.value
    busyAction.value = `energy:${mode}`
    actionFeedback.value = null

    try {
      const raw = await client.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
        mode,
        localDate,
        nowUtcMs,
      })
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const parsed = sanitizeEnergySelectionResponse(raw)
      if (!parsed) {
        throw new Error('Could not confirm your energy selection.')
      }
      serverEnergyPlan.value = parsed.dailyPlan
      if (weeklyBudget.value) {
        weeklyBudget.value = {
          ...weeklyBudget.value,
          preferredEnergyMode: mode,
          dailyEnergySelection: parsed.selection,
        }
      }
      announce(`Today's energy updated to ${formatEnergyModeLabel(mode)} (${parsed.dailyPlan.plannedMinutes || M2_ENERGY_MODE_MINUTES[mode]} min planned).`)
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not update your energy level right now. Try again.')
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function runReflow(apply: boolean): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    const readToken = refreshToken
    const nowUtcMs = getNowUtcMs()
    const horizonDays = validateHorizonDaysClient(14)
    busyAction.value = apply ? 'reflow:apply' : 'reflow:preview'
    actionFeedback.value = null

    try {
      const raw = await client.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
        nowUtcMs,
        horizonDays,
        apply,
      })
      if (token !== wipeEpoch || (!apply && readToken !== refreshToken)) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const parsed = sanitizeReflowResponse(raw)
      if (!parsed) {
        throw new Error('Could not compute a conflict-free reflow plan.')
      }
      const effectiveApplied = apply && parsed.applied
      reflowState.value = {
        applied: effectiveApplied,
        deferred: false,
        inventoryTruncated: parsed.inventoryTruncated,
        result: parsed.result,
      }

      if (effectiveApplied) {
        const first = parsed.result.reflowedSessions[0]
        if (first && parsed.result.totalUnplaced > 0) {
          const slotLabel = formatSlotDateTime(first.newStartAt, parsed.result.timezone)
          announce(`Moved ${first.subjectTitle} to ${slotLabel} with zero overlaps. ${parsed.result.totalUnplaced} missed ${parsed.result.totalUnplaced === 1 ? 'session' : 'sessions'} could not fit.`)
        }
        else if (first) {
          const slotLabel = formatSlotDateTime(first.newStartAt, parsed.result.timezone)
          announce(`Moved ${first.subjectTitle} to ${slotLabel} with zero overlaps.`)
        }
        else if (parsed.result.totalUnplaced > 0) {
          announce('Some missed sessions could not fit in the current weekly budget.')
        }
        else {
          announce('No open sessions needed reflow.')
        }
        await runRefreshAll(true)
      }
      return true
    }
    catch (error) {
      if (token !== wipeEpoch || (!apply && readToken !== refreshToken)) return false
      handleEndpointError(error, 'Could not reflow missed sessions right now. Your schedule is unchanged.')
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  function previewMissedReflow(): Promise<boolean> {
    return runReflow(false)
  }

  function applyMissedReflow(): Promise<boolean> {
    return runReflow(true)
  }

  function deferMissedReflow() {
    reflowState.value = {
      ...reflowState.value,
      deferred: true,
    }
    announce('Kept open sessions for later with zero penalty.')
  }

  async function previewSubjectActivation(
    subject: DailyLoopPortfolioSubjectDto,
    overrides?: { lifecycle?: M2SubjectLifecycle, priority?: M2SubjectPriority, requestedWeeklyMinutes?: number },
  ): Promise<SubjectFeasibilityResult | null> {
    if (!canInteract.value || busyAction.value !== null) return null
    const client = getClient()
    if (!client) return null

    const token = wipeEpoch
    const lifecycle = overrides?.lifecycle ?? 'active'
    const priority = overrides?.priority ?? subject.priority
    const requestedWeeklyMinutes = overrides?.requestedWeeklyMinutes
      ?? subject.targetWeeklyMinutes
      ?? (lifecycle === 'maintenance' ? M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES : M2_DEFAULT_ACTIVE_WEEKLY_MINUTES)

    busyAction.value = `feasibility:${subject.learningVoidId}`
    actionFeedback.value = null

    try {
      const validated = validatePortfolioSettingsPayload({
        learningVoidId: subject.learningVoidId,
        lifecycle,
        priority,
        targetWeeklyMinutes: requestedWeeklyMinutes,
      })
      const raw = await client.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
        learningVoidId: validated.learningVoidId,
        candidateTitle: subject.title.slice(0, 200),
        lifecycle: validated.lifecycle,
        priority: validated.priority,
        requestedWeeklyMinutes: validated.targetWeeklyMinutes!,
      })
      if (token !== wipeEpoch) return null
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return null
      }
      const feasibility = sanitizeFeasibilityResponse(raw)
      if (!feasibility) {
        throw new Error('Could not evaluate weekly budget feasibility.')
      }
      feasibilityPreview.value = {
        candidateVoidId: subject.learningVoidId,
        candidateTitle: subject.title,
        lifecycle: validated.lifecycle,
        priority: validated.priority,
        requestedWeeklyMinutes: validated.targetWeeklyMinutes!,
        feasibility,
      }
      selectedSubjectId.value = subject.learningVoidId
      activePane.value = 'portfolio'
      if (feasibility.status === 'fits_within_budget') {
        announce(`${subject.title} fits within your weekly budget with ${formatMinutesCompact(feasibility.remainingMinutesAfterCandidate)} remaining.`)
      }
      else {
        announce(`Activating ${subject.title} exceeds your weekly budget by ${formatMinutesCompact(feasibility.deficitMinutes)}.`)
      }
      return feasibility
    }
    catch (error) {
      if (token !== wipeEpoch) return null
      handleEndpointError(error, 'Could not preview budget feasibility right now.', subject.learningVoidId)
      return null
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  function cancelFeasibilityPreview() {
    feasibilityPreview.value = null
    selectedTradeoffId.value = null
    announce('Kept current subject portfolio unchanged.')
  }

  function selectTradeoffOption(optionId: string) {
    selectedTradeoffId.value = optionId
  }

  async function updateSubjectSettings(input: {
    learningVoidId: string
    lifecycle: M2SubjectLifecycle
    priority: M2SubjectPriority
    targetWeeklyMinutes?: number
  }): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    busyAction.value = `subject:${input.learningVoidId}`
    actionFeedback.value = null

    try {
      const validated = validatePortfolioSettingsPayload(input)
      const raw = await client.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, validated)
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      actionFeedback.value = {
        tone: 'success',
        message: 'Subject portfolio settings saved with zero overlaps.',
      }
      announce('Subject portfolio settings saved.')
      await refreshAll()
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not save subject settings right now.', input.learningVoidId)
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function saveWeeklyBudgetCap(weeklyMinutesCap: number): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    busyAction.value = 'budget:save'
    actionFeedback.value = null

    try {
      const current = weeklyBudget.value
      const tz = current?.timezone || timezone.value || 'UTC'
      const minRest = current?.minRestMinutes ?? M2_DEFAULT_MIN_REST_MINUTES
      const adjustedWindows = expandDailyWindowsForTargetCap(
        current?.dailyWindows ?? [],
        weeklyMinutesCap,
        tz,
        minRest,
      )
      const validated = validateWeeklyAvailabilityBudget({
        timezone: tz,
        weeklyMinutesCap: Math.round(weeklyMinutesCap),
        dailyWindows: adjustedWindows,
        minRestMinutes: minRest,
      })
      const raw = await client.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
        timezone: validated.timezone,
        weeklyMinutesCap: validated.weeklyMinutesCap,
        dailyWindows: validated.dailyWindows,
        minRestMinutes: validated.minRestMinutes,
        preferredEnergyMode: activeEnergyMode.value,
      })
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const parsed = sanitizeWeeklyBudgetResponse(raw)
      if (parsed) {
        weeklyBudget.value = parsed
      }
      actionFeedback.value = {
        tone: 'success',
        message: `Weekly budget saved at ${formatBudgetMinutes(validated.effectiveWeeklyBudgetMinutes)} with 0 overlaps.`,
      }
      announce(`Weekly budget saved at ${formatBudgetMinutes(validated.effectiveWeeklyBudgetMinutes)}.`)
      await refreshAll()
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not update your weekly study budget right now.')
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function confirmFeasibilityTradeoff(): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const preview = feasibilityPreview.value
    const client = getClient()
    if (!preview || !client) return false

    const requiresAdjustment = preview.feasibility.status !== 'fits_within_budget'
    const selected = tradeoffOptions.value.find(o => o.id === selectedTradeoffId.value) ?? tradeoffOptions.value[0] ?? null
    if (requiresAdjustment && !selected) return false

    const token = wipeEpoch
    busyAction.value = 'tradeoff:confirm'
    actionFeedback.value = null
    let appliedAdjustment = false

    try {
      if (selected?.kind === 'rebalance') {
        for (const donor of selected.rebalances) {
          const subject = portfolio.value?.subjects.find(s => s.learningVoidId === donor.learningVoidId)
          const payload = validatePortfolioSettingsPayload({
            learningVoidId: donor.learningVoidId,
            lifecycle: subject?.lifecycle ?? 'active',
            priority: donor.priority,
            targetWeeklyMinutes: donor.proposedWeeklyMinutes,
          })
          const res = await client.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, payload)
          if (token !== wipeEpoch) return false
          if (isDisabledEnvelope(res)) {
            wipeAllHydratedState({ serverDisabled: true })
            return false
          }
          appliedAdjustment = true
        }
      }
      else if (selected?.kind === 'lifecycle') {
        for (const change of selected.changes) {
          const subject = portfolio.value?.subjects.find(s => s.learningVoidId === change.learningVoidId)
          const payload = validatePortfolioSettingsPayload({
            learningVoidId: change.learningVoidId,
            lifecycle: change.suggestedLifecycle,
            priority: subject?.priority ?? 'low',
            ...(change.suggestedLifecycle === 'maintenance'
              ? { targetWeeklyMinutes: M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES }
              : (subject?.targetWeeklyMinutes !== undefined && subject.targetWeeklyMinutes !== null
                  ? { targetWeeklyMinutes: subject.targetWeeklyMinutes }
                  : {})),
          })
          const res = await client.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, payload)
          if (token !== wipeEpoch) return false
          if (isDisabledEnvelope(res)) {
            wipeAllHydratedState({ serverDisabled: true })
            return false
          }
          appliedAdjustment = true
        }
      }
      else if (selected?.kind === 'raise_cap') {
        const current = weeklyBudget.value
        const tz = current?.timezone || timezone.value || 'UTC'
        const minRest = current?.minRestMinutes ?? M2_DEFAULT_MIN_REST_MINUTES
        const adjustedWindows = expandDailyWindowsForTargetCap(
          current?.dailyWindows ?? [],
          selected.nextWeeklyMinutesCap,
          tz,
          minRest,
        )
        const validatedBudget = validateWeeklyAvailabilityBudget({
          timezone: tz,
          weeklyMinutesCap: selected.nextWeeklyMinutesCap,
          dailyWindows: adjustedWindows,
          minRestMinutes: minRest,
        })
        const res = await client.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
          timezone: validatedBudget.timezone,
          weeklyMinutesCap: validatedBudget.weeklyMinutesCap,
          dailyWindows: validatedBudget.dailyWindows,
          minRestMinutes: validatedBudget.minRestMinutes,
          preferredEnergyMode: activeEnergyMode.value,
        })
        if (token !== wipeEpoch) return false
        if (isDisabledEnvelope(res)) {
          wipeAllHydratedState({ serverDisabled: true })
          return false
        }
        appliedAdjustment = true
      }

      // Mandatory server-side pre-activation feasibility re-verification:
      // NEVER activate the candidate unless live server feasibility confirms fits_within_budget.
      const validatedCandidate = validatePortfolioSettingsPayload({
        learningVoidId: preview.candidateVoidId ?? 'candidate',
        lifecycle: preview.lifecycle,
        priority: preview.priority,
        targetWeeklyMinutes: preview.requestedWeeklyMinutes,
      })
      const recheckRaw = await client.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
        ...(preview.candidateVoidId ? { learningVoidId: validatedCandidate.learningVoidId } : {}),
        candidateTitle: preview.candidateTitle.slice(0, DAILY_LOOP_MAX_CANDIDATE_TITLE_CHARS),
        lifecycle: validatedCandidate.lifecycle,
        priority: validatedCandidate.priority,
        requestedWeeklyMinutes: validatedCandidate.targetWeeklyMinutes!,
      })
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(recheckRaw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const rechecked = sanitizeFeasibilityResponse(recheckRaw)
      if (!rechecked || rechecked.status !== 'fits_within_budget') {
        if (rechecked) {
          feasibilityPreview.value = {
            ...preview,
            feasibility: rechecked,
          }
        }
        await refreshAll()
        if (token !== wipeEpoch) return false
        const message = 'Adjustment did not free enough weekly capacity; candidate remains paused.'
        actionFeedback.value = { tone: 'error', message }
        announce(message)
        return false
      }

      if (preview.candidateVoidId) {
        const res = await client.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, validatedCandidate)
        if (token !== wipeEpoch) return false
        if (isDisabledEnvelope(res)) {
          wipeAllHydratedState({ serverDisabled: true })
          return false
        }
      }

      const selectedClause = selected
        ? `${selected.label.charAt(0).toLowerCase()}${selected.label.slice(1)}`
        : 'balanced schedule'
      const confirmation = selected?.kind === 'raise_cap'
        ? `Confirmed: ${preview.candidateTitle} activated and weekly budget expanded to ${formatBudgetMinutes(selected.nextWeeklyMinutesCap)} with 0 overlaps.`
        : `Confirmed: ${preview.candidateTitle} activated with ${selectedClause} and 0 overlaps.`

      feasibilityPreview.value = null
      selectedTradeoffId.value = null
      actionFeedback.value = { tone: 'success', message: confirmation }
      announce(confirmation)
      await refreshAll()
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not apply this feasibility tradeoff right now.', preview.candidateVoidId ?? undefined)
      if (appliedAdjustment && token === wipeEpoch && !isWithdrawnSourceError(error) && !isAccessRefusalError(error)) {
        void refreshAll()
      }
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function acceptLighterWeek(): Promise<boolean> {
    const suggested = weeklyReview.value?.suggestedWeeklyTargetMinutes
    if (!suggested || !canInteract.value || busyAction.value !== null) return false
    const token = wipeEpoch
    const ok = await saveWeeklyBudgetCap(suggested)
    if (ok && token === wipeEpoch) {
      acceptedEasingTargetMinutes.value = suggested
      easingDecision.value = 'accepted'
      actionFeedback.value = {
        tone: 'success',
        message: `Saved: Next week eased to ${formatBudgetMinutes(suggested)}. Completed minutes and mastery rungs stay unchanged.`,
      }
    }
    return ok
  }

  function keepCurrentPace() {
    acceptedEasingTargetMinutes.value = null
    easingDecision.value = 'kept'
    const currentCap = weeklyReview.value?.weeklyBudgetCapMinutes ?? weeklyBudget.value?.effectiveWeeklyBudgetMinutes ?? 300
    actionFeedback.value = {
      tone: 'primary',
      message: `Kept current ${formatBudgetMinutes(currentCap)} weekly pace.`,
    }
    announce(`Kept current ${formatBudgetMinutes(currentCap)} weekly pace.`)
  }

  async function updateMisconception(input: {
    resolutionKey?: string
    tag: string
    objectiveId?: string | null
    conceptKey?: string | null
    status: M2MisconceptionStatus
    learnerNote?: string
  }): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    busyAction.value = `misconception:${input.resolutionKey ?? input.tag}`
    actionFeedback.value = null

    try {
      const validated = validateMisconceptionUpdatePayload({
        tag: input.tag,
        ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}),
        ...(input.conceptKey ? { conceptKey: input.conceptKey } : {}),
        status: input.status,
        ...(input.learnerNote !== undefined ? { learnerNote: input.learnerNote } : {}),
      })
      const raw = await client.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, validated)
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      if (validated.status !== 'improving') {
        const rawRecord = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
        const rawResolution = rawRecord?.resolution && typeof rawRecord.resolution === 'object'
          ? rawRecord.resolution as Record<string, unknown>
          : null
        const resolvedKey = input.resolutionKey
          ?? (typeof rawResolution?.resolutionKey === 'string' ? rawResolution.resolutionKey : null)
        if (resolvedKey && confirmedPracticeKeys.value[resolvedKey]) {
          confirmedPracticeKeys.value = Object.fromEntries(
            Object.entries(confirmedPracticeKeys.value).filter(([key]) => key !== resolvedKey),
          )
        }
      }
      actionFeedback.value = {
        tone: 'success',
        message: `Updated "${validated.tag}" to ${validated.status}.`,
      }
      announce(`Misconception "${validated.tag}" marked ${validated.status}.`)
      await refreshAll()
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not update this misconception pattern right now.')
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function confirmMisconceptionPractice(item: DailyLoopMisconceptionItemDto): Promise<boolean> {
    const token = wipeEpoch
    const learnerNote = item.learningVoidId
      ? 'Marked improving to practise unseen cases in subject workspace.'
      : 'Marked improving in misconception register for unseen case practice.'
    const ok = await updateMisconception({
      resolutionKey: item.resolutionKey,
      tag: item.tag,
      objectiveId: item.objectiveId,
      conceptKey: item.conceptKey,
      status: 'improving',
      learnerNote,
    })
    if (ok && token === wipeEpoch) {
      confirmedPracticeKeys.value = {
        ...confirmedPracticeKeys.value,
        [item.resolutionKey]: true,
      }
      const message = item.learningVoidId
        ? `Marked "${item.tag}" improving in your register. Open ${item.subjectTitle ?? 'this subject'} to practise an unseen case.`
        : `Marked "${item.tag}" improving and saved in your misconception register.`
      actionFeedback.value = {
        tone: 'success',
        message,
      }
      announce(message)
    }
    return ok
  }

  async function loadProgressionProposal(learningVoidId: string): Promise<DailyLoopProgressionProposalDto | null> {
    if (!canInteract.value || expandingMapsDisabledByServer.value) return null
    const client = getClient()
    if (!client) return null

    const token = wipeEpoch
    const progEpoch = progressionEpoch
    const subjectToken = (progressionSubjectTokens.get(learningVoidId) ?? 0) + 1
    progressionSubjectTokens.set(learningVoidId, subjectToken)
    const isCurrentProposal = () =>
      token === wipeEpoch
      && progEpoch === progressionEpoch
      && progressionSubjectTokens.get(learningVoidId) === subjectToken
    progressionLoadingIds.value = { ...progressionLoadingIds.value, [learningVoidId]: true }

    try {
      const raw = await client.query(api.learnM2ExpandingMaps.getMissionProgressionProposal, {
        learningVoidId,
        nowUtcMs: getNowUtcMs(),
      })
      if (!isCurrentProposal()) return null
      if (isDisabledEnvelope(raw)) {
        expandingMapsDisabledByServer.value = true
        progressionProposals.value = {}
        return null
      }
      const parsed = sanitizeProgressionProposalResponse(raw)
      if (!parsed) return null

      progressionProposals.value = {
        ...progressionProposals.value,
        [learningVoidId]: parsed,
      }

      // Fail closed if withdrawn sources removed all verified capabilities.
      if (parsed.readiness.excludedWithdrawnCount > 0 && !parsed.readiness.eligibleForProgression) {
        if (!withdrawnLockedSubjectIds.value.includes(learningVoidId)) {
          withdrawnLockedSubjectIds.value = [...withdrawnLockedSubjectIds.value, learningVoidId]
        }
      }
      else if (parsed.readiness.eligibleForProgression && withdrawnLockedSubjectIds.value.includes(learningVoidId)) {
        withdrawnLockedSubjectIds.value = withdrawnLockedSubjectIds.value.filter(id => id !== learningVoidId)
      }

      return parsed
    }
    catch (error) {
      if (token !== wipeEpoch) return null
      if (isAccessRefusalError(error)) {
        wipeAllHydratedState({ accessDenied: true })
        return null
      }
      if (!isCurrentProposal()) return null
      if (isWithdrawnSourceError(error)) {
        lockWithdrawnSubject(learningVoidId)
        return null
      }
      return null
    }
    finally {
      if (token === wipeEpoch && progressionSubjectTokens.get(learningVoidId) === subjectToken) {
        progressionLoadingIds.value = Object.fromEntries(
          Object.entries(progressionLoadingIds.value).filter(([key]) => key !== learningVoidId),
        )
      }
    }
  }

  async function moveSubjectToMaintenance(
    learningVoidId: string,
    overrides?: { maintenanceCadenceDays?: number, targetWeeklyMinutes?: number },
  ): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null || expandingMapsDisabledByServer.value) return false
    if (withdrawnLockedSubjectIds.value.includes(learningVoidId)) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    const proposal = progressionProposals.value[learningVoidId]
    busyAction.value = `maintenance:${learningVoidId}`
    actionFeedback.value = null

    try {
      const payload = validateMoveToMaintenancePayload({
        learningVoidId,
        maintenanceCadenceDays: overrides?.maintenanceCadenceDays ?? proposal?.maintenanceProposal.recommendedCadenceDays,
        targetWeeklyMinutes: overrides?.targetWeeklyMinutes ?? proposal?.maintenanceProposal.recommendedWeeklyMaintenanceMinutes,
        expectedProfileRevision: proposal?.profileRevision ?? undefined,
        nowUtcMs: getNowUtcMs(),
      })
      const raw = await client.mutation(api.learnM2ExpandingMaps.moveMissionToMaintenance, payload)
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        expandingMapsDisabledByServer.value = true
        progressionProposals.value = {}
        return false
      }
      actionFeedback.value = {
        tone: 'success',
        message: 'Moved subject to lightweight maintenance recall. All mastery ladders stay preserved.',
      }
      announce('Subject moved to maintenance recall.')
      await refreshAll()
      await loadProgressionProposal(learningVoidId)
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not move this subject to maintenance right now.', learningVoidId)
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function advanceSubjectToNextLevel(
    learningVoidId: string,
    advanceOptions: {
      parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle
      nextTitle?: string
      targetWeeklyMinutes?: number
      maintenanceCadenceDays?: number
    },
  ): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null || expandingMapsDisabledByServer.value) return false
    if (withdrawnLockedSubjectIds.value.includes(learningVoidId)) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    const proposal = progressionProposals.value[learningVoidId]
    const signature = [
      learningVoidId,
      advanceOptions.parentLifecycleAfterAdvance,
      advanceOptions.nextTitle ?? '',
      advanceOptions.targetWeeklyMinutes ?? '',
      advanceOptions.maintenanceCadenceDays ?? '',
    ].join('|')

    let idempotencyKey = advanceIdempotencyKeys.get(signature)
    if (!idempotencyKey) {
      idempotencyKey = buildAdvanceIdempotencyKey(
        learningVoidId,
        advanceOptions.parentLifecycleAfterAdvance,
        advanceOptions.nextTitle,
        advanceOptions.targetWeeklyMinutes,
        advanceOptions.maintenanceCadenceDays,
      )
      advanceIdempotencyKeys.set(signature, idempotencyKey)
    }

    busyAction.value = `advance:${learningVoidId}`
    actionFeedback.value = null

    try {
      const payload = validateAdvanceNextLevelPayload({
        learningVoidId,
        idempotencyKey,
        parentLifecycleAfterAdvance: advanceOptions.parentLifecycleAfterAdvance,
        nextTitle: advanceOptions.nextTitle,
        targetWeeklyMinutes: advanceOptions.targetWeeklyMinutes,
        maintenanceCadenceDays: advanceOptions.maintenanceCadenceDays,
        expectedProfileRevision: proposal?.profileRevision ?? undefined,
        nowUtcMs: getNowUtcMs(),
      })
      const raw = await client.mutation(api.learnM2ExpandingMaps.advanceMissionToNextLevel, payload)
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        expandingMapsDisabledByServer.value = true
        progressionProposals.value = {}
        return false
      }
      advanceIdempotencyKeys.delete(signature)
      const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
      const nextSpec = record && record.nextLevelSpec && typeof record.nextLevelSpec === 'object'
        ? record.nextLevelSpec as Record<string, unknown>
        : null
      const nextTitle = typeof nextSpec?.proposedTitle === 'string' ? nextSpec.proposedTitle : 'Level N+1'
      actionFeedback.value = {
        tone: 'success',
        message: `Created ${nextTitle} while preserving your prior mastery ladder untouched.`,
      }
      announce(`Advanced to ${nextTitle}.`)
      await refreshAll()
      await loadProgressionProposal(learningVoidId)
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not advance to the next level right now. Your prior mastery proofs are untouched.', learningVoidId)
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function exportIcsSchedule(learningVoidId?: string): Promise<DailyLoopIcsExportDto | null> {
    if (!canInteract.value || busyAction.value !== null) return null
    const client = getClient()
    if (!client) return null

    const token = wipeEpoch
    busyAction.value = 'export:ics'
    actionFeedback.value = null

    try {
      const args: Record<string, unknown> = {
        limit: 100,
        ...(learningVoidId ? { learningVoidId } : {}),
      }
      const raw = await client.query(api.learnM2Exports.exportStudyScheduleIcs, args)
      if (token !== wipeEpoch) return null
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return null
      }
      const parsed = sanitizeIcsExportResponse(raw)
      if (!parsed) {
        throw new Error('Could not generate a valid RFC 5545 calendar file.')
      }
      const downloaded = downloadFile(parsed.filename, parsed.icsContent, LEARN_M2_ICS_MIME_TYPE)
      if (!downloaded) {
        actionFeedback.value = {
          tone: 'error',
          message: 'Could not start the calendar file download in this browser.',
        }
        announce('Could not start the calendar file download.')
        return null
      }
      lastIcsExport.value = parsed
      const summary = parsed.eventCount === 1
        ? `Exported 1 scheduled session to ${parsed.filename}.`
        : `Exported ${parsed.eventCount} scheduled sessions to ${parsed.filename}.`
      actionFeedback.value = { tone: 'success', message: summary }
      announce(summary)
      return parsed
    }
    catch (error) {
      if (token !== wipeEpoch) return null
      handleEndpointError(error, 'Could not export your .ics study schedule right now.', learningVoidId)
      return null
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  async function exportAcademicTranscript(
    format: 'markdown' | 'json',
    learningVoidId?: string,
  ): Promise<boolean> {
    if (!canInteract.value || busyAction.value !== null) return false
    const client = getClient()
    if (!client) return false

    const token = wipeEpoch
    busyAction.value = `export:transcript:${format}`
    actionFeedback.value = null

    try {
      const args: Record<string, unknown> = learningVoidId ? { learningVoidId } : {}
      const raw = await client.query(api.learnM2Exports.exportVerifiedAcademicTranscript, args)
      if (token !== wipeEpoch) return false
      if (isDisabledEnvelope(raw)) {
        wipeAllHydratedState({ serverDisabled: true })
        return false
      }
      const parsed = sanitizeTranscriptExportResponse(raw)
      if (!parsed) {
        throw new Error('Could not validate the verified academic transcript payload.')
      }
      const filename = format === 'markdown'
        ? `${parsed.filenameBase}.md`
        : `${parsed.filenameBase}.json`
      const content = format === 'markdown'
        ? parsed.markdown
        : `${JSON.stringify(parsed.transcript, null, 2)}\n`
      const mimeType = format === 'markdown'
        ? 'text/markdown; charset=utf-8'
        : 'application/json; charset=utf-8'

      const downloaded = downloadFile(filename, content, mimeType)
      if (!downloaded) {
        actionFeedback.value = {
          tone: 'error',
          message: 'Could not start the transcript download in this browser.',
        }
        announce('Could not start the transcript download.')
        return false
      }
      lastTranscriptExportAt.value = getNowUtcMs()
      const capCount = parsed.transcript.summary.totalVerifiedCapabilities
      const summary = `Downloaded verified academic transcript (${filename}, ${capCount} verified ${capCount === 1 ? 'capability' : 'capabilities'}).`
      actionFeedback.value = { tone: 'success', message: summary }
      announce(summary)
      return true
    }
    catch (error) {
      if (token !== wipeEpoch) return false
      handleEndpointError(error, 'Could not export your verified academic transcript right now.', learningVoidId)
      return false
    }
    finally {
      if (token === wipeEpoch) {
        busyAction.value = null
      }
    }
  }

  // Reactive lifecycle watcher: enforce immediate wipe on disable/refusal and hydrate when enabled+allowed.
  watch(
    [enabled, allowed, checkingAccess],
    ([isOn, isAllowed, isChecking]) => {
      if (!isOn) {
        releaseRuntimeContext()
        wipeAllHydratedState({ serverDisabled: false, accessDenied: false })
        return
      }
      bindRuntimeContext()
      if (isChecking) {
        return
      }
      if (!isAllowed) {
        wipeAllHydratedState({ accessDenied: true })
        return
      }
      accessDenied.value = false
      serverDisabled.value = false
      void refreshAll()
    },
    { immediate: true },
  )

  return {
    enabled,
    allowed,
    checkingAccess,
    serverDisabled,
    accessDenied,
    expandingMapsDisabledByServer,
    isRenderable,
    canInteract,
    ctaDisabled,
    activePane,
    selectedSubjectId,
    misconceptionFilter,
    loading,
    busyAction,
    syncError,
    actionFeedback,
    liveAnnouncement,
    portfolio,
    weeklyBudget,
    timetableState,
    weeklyReview,
    misconceptionRegister,
    activeEnergyMode,
    activeEnergyPlan,
    todayLocalDate,
    weekRibbon,
    reflowState,
    feasibilityPreview,
    tradeoffOptions,
    selectedTradeoffId,
    easingDecision,
    acceptedEasingTargetMinutes,
    confirmedPracticeKeys,
    progressionProposals,
    progressionLoadingIds,
    withdrawnLockedSubjectIds,
    lastIcsExport,
    lastTranscriptExportAt,
    selectPane,
    refreshAll,
    selectEnergyMode,
    previewMissedReflow,
    applyMissedReflow,
    deferMissedReflow,
    previewSubjectActivation,
    cancelFeasibilityPreview,
    selectTradeoffOption,
    confirmFeasibilityTradeoff,
    updateSubjectSettings,
    saveWeeklyBudgetCap,
    acceptLighterWeek,
    keepCurrentPace,
    updateMisconception,
    confirmMisconceptionPractice,
    loadProgressionProposal,
    moveSubjectToMaintenance,
    advanceSubjectToNextLevel,
    exportIcsSchedule,
    exportAcademicTranscript,
    clearActionFeedback,
  }
}
