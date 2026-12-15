import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  M2_TUTOR_LIMITS,
  SAFE_CONVEX_ID_RE,
  isLearnM2TutorEnabled,
  nextUnlockableHintTier,
  type M2DisclosedHintTier,
  type M2TutorAction,
  type M2TutorApiRequest,
  type M2TutorStepStateDto,
  type M2TutorTurnAllowlistDto,
} from '#shared/learn-m2-tutor'
import type { M2HintTier, M2ResumePhase, M2SessionPhase, M2TimerState } from '#shared/learn-m2-timetable'
import {
  M2_WORKING_STATE_LIMITS,
  buildEndSessionPartiallyArgs,
  buildSaveWorkingStateArgs,
  buildTutorApiRequestPayload,
  classifyTutorError,
  clearLocalDraftBackup,
  createAbortError,
  createTutorCommandKey,
  formatActiveMinutes,
  isAbortDomException,
  projectClientStepState,
  projectClientTutorApiResponse,
  projectClientTutorContext,
  projectClientTutorTurn,
  projectClientWorkingState,
  readLocalDraftBackup,
  resolveActiveResumePhase,
  shouldPreferLocalDraftBackup,
  writeLocalDraftBackup,
  type EndSessionPartiallyPayload,
  type M2TutorContextDto,
  type M2TutorErrorState,
  type M2WorkingStateDto,
  type SaveWorkingStatePayload,
  type TutorExplanationMode,
} from '~/utils/learn-in-session-tutor'

export interface LearnInSessionTutorClient {
  fetchTutor: (
    payload: M2TutorApiRequest,
    options: { idempotencyKey: string, signal: AbortSignal },
  ) => Promise<unknown>
  requestFreshProblem: (args: {
    studySessionId: Id<'studySessions'>
    objectiveId?: Id<'learnObjectives'>
    stepKey?: string
    pinnedSourceSnapshotIds?: Id<'learnSourceSnapshots'>[]
  }) => Promise<unknown>
  saveWorkingState: (args: SaveWorkingStatePayload) => Promise<unknown>
  endSessionPartially: (args: EndSessionPartiallyPayload) => Promise<unknown>
  subscribeTutorContext?: (
    args: {
      studySessionId: Id<'studySessions'>
      stepKey: string
      submissionId?: Id<'learnResponses'>
      includeGroundingExcerpts: true
    },
    onData: (value: unknown) => void,
    onError: (cause: unknown) => void,
  ) => () => void
  subscribeWorkingState?: (
    args: { studySessionId: Id<'studySessions'> },
    onData: (value: unknown) => void,
    onError: (cause: unknown) => void,
  ) => () => void
}

export interface UseLearnInSessionTutorOptions {
  studySessionId: MaybeRefOrGetter<string>
  stepKey?: MaybeRefOrGetter<string | undefined>
  submissionId?: MaybeRefOrGetter<string | undefined>
  freshPromptText?: MaybeRefOrGetter<string | undefined>
  resolveFreshProblemPrompt?: (handoff: { handoffToken: string, attemptCycle: number }) => Promise<string | null | undefined>
  enabled?: MaybeRefOrGetter<boolean | undefined>
  checkingAccess?: MaybeRefOrGetter<boolean | undefined>
  isOnline?: MaybeRefOrGetter<boolean | undefined>
  client?: Partial<LearnInSessionTutorClient>
}

interface PendingTutorCommand {
  action: Exclude<M2TutorAction, 'fresh_independent_problem'>
  payload: M2TutorApiRequest
  idempotencyKey: string
}

interface PendingSaveCommand {
  payload: SaveWorkingStatePayload
  draftRevision: number
}

interface PendingExitCommand {
  payload: EndSessionPartiallyPayload
  draftRevision: number
}

function tryUseConvexClient() {
  if (!import.meta.client) return null
  return inject(CONVEX_INJECTION_KEY, null)
}

export function useLearnInSessionTutor(options: UseLearnInSessionTutorOptions) {
  const staticOff = options.enabled === false || (options.enabled === undefined && !isLearnM2TutorEnabled())

  const studySessionId = computed(() => (toValue(options.studySessionId) ?? '').trim())
  const stepKey = computed(() => {
    const raw = toValue(options.stepKey)?.trim()
    return raw && raw.length > 0 ? raw : M2_TUTOR_LIMITS.defaultStepKey
  })
  const submissionId = computed(() => {
    const raw = toValue(options.submissionId)?.trim()
    return raw && raw.length > 0 ? raw : undefined
  })
  const checkingAccess = computed(() => toValue(options.checkingAccess) === true)
  const isOnline = computed(() => toValue(options.isOnline) !== false)
  const isValidSessionId = computed(() => SAFE_CONVEX_ID_RE.test(studySessionId.value))

  // Server-confirmed / reactive state
  const accessWithdrawn = ref(false)
  const accessWithdrawnMessage = ref<string | null>(null)
  const contextLoading = ref(false)
  const contextError = shallowRef<M2TutorErrorState | null>(null)
  const tutorContext = shallowRef<M2TutorContextDto | null>(null)
  const dailyLoopDisabled = ref(false)
  const workingState = shallowRef<M2WorkingStateDto | null>(null)

  const recentTurns = shallowRef<M2TutorTurnAllowlistDto[]>([])
  const stepState = shallowRef<M2TutorStepStateDto>({
    stepKey: M2_TUTOR_LIMITS.defaultStepKey,
    attemptCycle: 1,
    currentHintTier: 0,
    nextHintTier: 1,
    nextHintTierCode: 'H1_question',
    assistedAttemptContaminated: false,
    freshProblemEligible: false,
    sealedAssessmentLocked: false,
    lastTurnSequence: 0,
  })
  const activeExplanationMode = ref<TutorExplanationMode | null>(null)
  const activeTurnId = ref<string | null>(null)
  const revisionCheckpoints = shallowRef<string[]>([])
  const freshHandoffToken = ref<string | null>(null)
  const freshModeActive = ref(false)
  const loadedFreshPromptText = ref<string | null>(null)
  const loadedFreshPromptBinding = ref<{
    sessionId: string
    stepKey: string
    handoffToken: string
    attemptCycle: number
  } | null>(null)
  const lastDeliveredFreshPromptText = ref<string | null>(null)
  const freshPromptUnavailable = ref(false)
  const freshPromptError = ref<string | null>(null)
  const preservedGuidedDraft = ref<string | null>(null)
  const preservedFreshDraft = ref<string | null>(null)

  const externalFreshPromptText = computed(() => (toValue(options.freshPromptText) ?? '').trim())
  watch(
    externalFreshPromptText,
    (next, prev) => {
      if (prev && prev.length > 0 && next.length === 0) {
        loadedFreshPromptText.value = null
        loadedFreshPromptBinding.value = null
        freshModeActive.value = false
        freshPromptUnavailable.value = false
        freshPromptError.value = null
      }
    },
    { flush: 'sync' },
  )
  const resolvedFreshPromptText = computed(() => {
    const loaded = loadedFreshPromptText.value?.trim() ?? ''
    return loaded.length > 0 ? loaded : externalFreshPromptText.value
  })

  // Draft, phase & pauseable timer state
  const phase = ref<M2SessionPhase>('guided_practice')
  const resumePhase = ref<M2ResumePhase>('guided_practice')
  const draftText = ref('')
  const draftDirty = ref(false)
  const draftSaveStatus = ref<'idle' | 'saving' | 'saved' | 'local_only' | 'error'>('idle')
  const draftSaveError = ref<string | null>(null)
  const activeStudySeconds = ref(0)
  const confirmedActiveStudySeconds = ref(0)
  const confirmedDraftRevision = ref(0)
  const highWaterHintTier = ref<M2HintTier>(0)
  const everAssistedHelpUsed = ref(false)
  const timerState = ref<M2TimerState>('running')
  const lastSavedAt = ref<number | null>(null)
  const endedPartiallyAt = ref<number | null>(null)

  // In-flight & error states
  const actionPending = ref(false)
  const pendingActionKind = ref<M2TutorAction | null>(null)
  const tutorError = shallowRef<M2TutorErrorState | null>(null)
  const freshProblemPending = ref(false)
  const exitPanelOpen = ref(false)
  const exitPending = ref(false)
  const exitConfirmed = ref(false)
  const exitError = ref<string | null>(null)
  const liveAnnouncement = ref('')

  // Monotonic generation tokens & abort controller (G-08)
  let sessionEpoch = 0
  let tutorActionEpoch = 0
  let sourceAuthorityEpoch = 0
  let workingStateEpoch = 0
  let exitEpoch = 0
  let disposed = false
  const redactedTurnIds = new Set<string>()
  let activeFetchController: AbortController | null = null
  let autosaveTimer: ReturnType<typeof setTimeout> | null = null
  let studyTickTimer: ReturnType<typeof setInterval> | null = null
  let stopTutorContextSub: (() => void) | null = null
  let stopWorkingStateSub: (() => void) | null = null
  let hydratedSessionId: string | null = null
  let pendingTutorCommand: PendingTutorCommand | null = null
  let pendingSaveCommand: PendingSaveCommand | null = null
  let pendingExitCommand: PendingExitCommand | null = null
  let saveInFlight = false
  let saveQueued = false

  const enabled = computed(() => {
    if (staticOff) return false
    const raw = options.enabled !== undefined ? toValue(options.enabled) : isLearnM2TutorEnabled()
    return raw === true && !accessWithdrawn.value
  })

  const queryEnabled = computed(() => Boolean(
    import.meta.client
    && enabled.value
    && !checkingAccess.value
    && isValidSessionId.value,
  ))

  const activeMinutes = computed(() => formatActiveMinutes(activeStudySeconds.value))
  const isTimerPaused = computed(() => timerState.value === 'paused')
  const sealedAssessmentLocked = computed(() =>
    Boolean(tutorContext.value?.sealedAssessmentLocked || stepState.value.sealedAssessmentLocked),
  )
  const submissionEvidenceWithdrawn = computed(() => Boolean(tutorContext.value?.submissionEvidenceWithdrawn))
  const omittedWithdrawnSourceCount = computed(() => tutorContext.value?.omittedWithdrawnSourceCount ?? 0)
  const pinnedSources = computed(() => tutorContext.value?.pinnedSources ?? [])
  const acceptedT0Count = computed(() =>
    pinnedSources.value.filter(source => source.provenanceTier === 'T0').length,
  )

  const currentCycleTurns = computed(() => {
    const cycle = stepState.value.attemptCycle
    return recentTurns.value.filter(turn => turn.attemptCycle === cycle)
  })

  const revealedHints = computed(() => {
    const byTier = new Map<M2DisclosedHintTier, M2TutorTurnAllowlistDto>()
    for (const turn of currentCycleTurns.value) {
      if (turn.action === 'progressive_hint' && turn.hintTierDisclosed !== null) {
        byTier.set(turn.hintTierDisclosed, turn)
      }
    }
    return ([1, 2, 3, 4] as const)
      .filter(tier => tier <= stepState.value.currentHintTier)
      .map(tier => ({
        tier,
        turn: byTier.get(tier) ?? null,
      }))
  })

  const activeTutorTurn = computed<M2TutorTurnAllowlistDto | null>(() => {
    if (sealedAssessmentLocked.value || accessWithdrawn.value) return null
    if (activeTurnId.value) {
      const exact = recentTurns.value.find(turn => turn.turnId === activeTurnId.value)
      if (exact) return exact
    }
    const nonHintTurns = currentCycleTurns.value.filter(
      turn => turn.action !== 'progressive_hint' && turn.action !== 'fresh_independent_problem',
    )
    return nonHintTurns.at(-1) ?? null
  })

  const controlsDisabled = computed(() => Boolean(
    !enabled.value
    || checkingAccess.value
    || actionPending.value
    || freshProblemPending.value
    || sealedAssessmentLocked.value
    || submissionEvidenceWithdrawn.value
    || accessWithdrawn.value
    || tutorError.value?.shouldLockTutor,
  ))

  const freshProblemDisabled = computed(() => Boolean(
    controlsDisabled.value
    || !stepState.value.freshProblemEligible
    || !stepState.value.assistedAttemptContaminated,
  ))

  const nextHintTier = computed<M2DisclosedHintTier | null>(() =>
    nextUnlockableHintTier(stepState.value.currentHintTier),
  )

  function clearAutosaveTimer() {
    if (autosaveTimer !== null) {
      clearTimeout(autosaveTimer)
      autosaveTimer = null
    }
  }

  function clearStudyTimer() {
    if (studyTickTimer !== null) {
      clearInterval(studyTickTimer)
      studyTickTimer = null
    }
  }

  function abortActiveTutorFetch() {
    if (activeFetchController) {
      activeFetchController.abort(createAbortError())
      activeFetchController = null
    }
  }

  function stopSubscriptions() {
    stopTutorContextSub?.()
    stopTutorContextSub = null
    stopWorkingStateSub?.()
    stopWorkingStateSub = null
  }

  function syncHighWaterFromStepState(nextState: M2TutorStepStateDto) {
    if (nextState.currentHintTier > highWaterHintTier.value) {
      highWaterHintTier.value = nextState.currentHintTier
    }
    if (nextState.assistedAttemptContaminated) {
      everAssistedHelpUsed.value = true
    }
  }

  function resetAllHydratedState(opts: { clearBackup?: boolean } = {}) {
    abortActiveTutorFetch()
    clearAutosaveTimer()
    clearStudyTimer()
    sessionEpoch += 1
    tutorActionEpoch += 1
    sourceAuthorityEpoch += 1
    workingStateEpoch += 1
    exitEpoch += 1
    redactedTurnIds.clear()
    pendingTutorCommand = null
    pendingSaveCommand = null
    pendingExitCommand = null
    saveInFlight = false
    saveQueued = false
    hydratedSessionId = null

    if (opts.clearBackup && studySessionId.value) {
      clearLocalDraftBackup(studySessionId.value)
    }

    contextLoading.value = false
    contextError.value = null
    tutorContext.value = null
    workingState.value = null
    recentTurns.value = []
    stepState.value = {
      stepKey: stepKey.value,
      attemptCycle: 1,
      currentHintTier: 0,
      nextHintTier: 1,
      nextHintTierCode: 'H1_question',
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
      sealedAssessmentLocked: false,
      lastTurnSequence: 0,
    }
    activeExplanationMode.value = null
    activeTurnId.value = null
    revisionCheckpoints.value = []
    freshHandoffToken.value = null
    freshModeActive.value = false
    loadedFreshPromptText.value = null
    loadedFreshPromptBinding.value = null
    lastDeliveredFreshPromptText.value = null
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    preservedGuidedDraft.value = null
    preservedFreshDraft.value = null
    phase.value = 'guided_practice'
    resumePhase.value = 'guided_practice'
    draftText.value = ''
    draftDirty.value = false
    draftSaveStatus.value = 'idle'
    draftSaveError.value = null
    activeStudySeconds.value = 0
    confirmedActiveStudySeconds.value = 0
    confirmedDraftRevision.value = 0
    highWaterHintTier.value = 0
    everAssistedHelpUsed.value = false
    timerState.value = 'running'
    lastSavedAt.value = null
    endedPartiallyAt.value = null
    actionPending.value = false
    pendingActionKind.value = null
    tutorError.value = null
    freshProblemPending.value = false
    exitPanelOpen.value = false
    exitPending.value = false
    exitConfirmed.value = false
    exitError.value = null
  }

  /**
   * Immediately wipes every hydrated tutor turn, excerpt, checkpoint, and local
   * draft cache when the backend returns `{ enabled: false }` or refuses access (G-01).
   */
  function withdrawTutorAccess(message: string) {
    if (disposed) return
    stopSubscriptions()
    resetAllHydratedState({ clearBackup: true })
    accessWithdrawn.value = true
    accessWithdrawnMessage.value = message
    liveAnnouncement.value = message
  }

  function applySealedAssessmentLock() {
    sourceAuthorityEpoch += 1
    tutorActionEpoch += 1
    abortActiveTutorFetch()
    pendingTutorCommand = null
    actionPending.value = false
    pendingActionKind.value = null
    freshProblemPending.value = false
    recentTurns.value = []
    activeTurnId.value = null
    activeExplanationMode.value = null
    revisionCheckpoints.value = []
    freshModeActive.value = false
    loadedFreshPromptText.value = null
    loadedFreshPromptBinding.value = null
    lastDeliveredFreshPromptText.value = null
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    stepState.value = {
      ...stepState.value,
      sealedAssessmentLocked: true,
      freshProblemEligible: false,
    }
    if (tutorContext.value) {
      tutorContext.value = {
        ...tutorContext.value,
        sealedAssessmentLocked: true,
        freshProblemEligible: false,
        recentTurns: [],
      }
    }
    tutorError.value = {
      kind: 'sealed_assessment',
      title: 'Tutor paused during independent check',
      detail: 'Tutor assistance is unavailable while a locked or held-out assessment is active.',
      retryable: false,
      shouldWipeSession: false,
      shouldLockTutor: true,
    }
    liveAnnouncement.value = 'Tutor assistance is paused during a locked assessment.'
  }

  function applySourceWithdrawnLock(classified: M2TutorErrorState) {
    sourceAuthorityEpoch += 1
    tutorActionEpoch += 1
    abortActiveTutorFetch()
    pendingTutorCommand = null
    actionPending.value = false
    pendingActionKind.value = null
    freshProblemPending.value = false
    recentTurns.value = []
    activeTurnId.value = null
    activeExplanationMode.value = null
    revisionCheckpoints.value = []
    freshModeActive.value = false
    loadedFreshPromptText.value = null
    loadedFreshPromptBinding.value = null
    lastDeliveredFreshPromptText.value = null
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    // Zero all cached excerpts, pinned sources, and highlights BEFORE refreshing context (G-01).
    if (tutorContext.value) {
      tutorContext.value = {
        ...tutorContext.value,
        submissionEvidenceWithdrawn: true,
        pinnedSources: [],
        pinnedSourceSnapshotIds: [],
        safeLessonHighlights: [],
        recentTurns: [],
      }
    }
    tutorError.value = classified
    liveAnnouncement.value = classified.title
    void refreshContext()
  }

  function detectAuthoritativeWithdrawalUpdate(
    prevContext: M2TutorContextDto | null,
    prevTurns: readonly M2TutorTurnAllowlistDto[],
    nextContext: M2TutorContextDto,
  ): { withdrawalDetected: boolean, newlyRedacted: boolean } {
    const submissionWithdrawn = nextContext.submissionEvidenceWithdrawn === true
    const omittedIncreased = nextContext.omittedWithdrawnSourceCount > (prevContext?.omittedWithdrawnSourceCount ?? 0)

    let pinnedShrunk = false
    if (prevContext) {
      const nextPinnedIds = new Set(nextContext.pinnedSourceSnapshotIds)
      for (const prevId of prevContext.pinnedSourceSnapshotIds) {
        if (!nextPinnedIds.has(prevId)) {
          pinnedShrunk = true
          break
        }
      }
      if (!pinnedShrunk) {
        const nextExcerptIds = new Set<string>()
        for (const src of nextContext.pinnedSources) {
          for (const ex of src.verifiedExcerpts) {
            nextExcerptIds.add(ex.excerptId)
          }
        }
        for (const prevSrc of prevContext.pinnedSources) {
          for (const prevEx of prevSrc.verifiedExcerpts) {
            if (!nextExcerptIds.has(prevEx.excerptId)) {
              pinnedShrunk = true
              break
            }
          }
          if (pinnedShrunk) break
        }
      }
    }

    const prevTurnById = new Map(prevTurns.map(item => [item.turnId, item]))
    let newlyRedacted = false
    for (const turn of nextContext.recentTurns) {
      if (turn.sourceWithdrawnRedacted) {
        const alreadyKnownRedacted = redactedTurnIds.has(turn.turnId)
          && prevTurnById.get(turn.turnId)?.sourceWithdrawnRedacted === true
        if (!alreadyKnownRedacted) {
          newlyRedacted = true
        }
        redactedTurnIds.add(turn.turnId)
      }
    }

    return {
      withdrawalDetected: submissionWithdrawn || omittedIncreased || pinnedShrunk || newlyRedacted,
      newlyRedacted,
    }
  }

  function applyAuthoritativeContext(raw: unknown) {
    const projected = projectClientTutorContext(raw)
    if (!projected) return
    if (projected.enabled === false) {
      withdrawTutorAccess('In-session tutor access is currently turned off for this session.')
      return
    }
    if (projected.studySessionId && projected.studySessionId !== studySessionId.value) return

    const { withdrawalDetected, newlyRedacted } = detectAuthoritativeWithdrawalUpdate(
      tutorContext.value,
      recentTurns.value,
      projected,
    )
    if (withdrawalDetected) {
      sourceAuthorityEpoch += 1
      if (projected.submissionEvidenceWithdrawn) {
        abortActiveTutorFetch()
        pendingTutorCommand = null
        revisionCheckpoints.value = []
        loadedFreshPromptText.value = null
        loadedFreshPromptBinding.value = null
        lastDeliveredFreshPromptText.value = null
        freshModeActive.value = false
        freshPromptUnavailable.value = false
        freshPromptError.value = null
      }
      else if (newlyRedacted) {
        revisionCheckpoints.value = []
      }
    }

    contextError.value = null
    tutorContext.value = projected
    stepState.value = projected.state
    syncHighWaterFromStepState(projected.state)

    if (projected.sealedAssessmentLocked) {
      sourceAuthorityEpoch += 1
      abortActiveTutorFetch()
      recentTurns.value = []
      activeTurnId.value = null
      activeExplanationMode.value = null
      revisionCheckpoints.value = []
      freshModeActive.value = false
      loadedFreshPromptText.value = null
      loadedFreshPromptBinding.value = null
      lastDeliveredFreshPromptText.value = null
      freshPromptUnavailable.value = false
      freshPromptError.value = null
      return
    }

    recentTurns.value = projected.recentTurns
    const currentCycle = projected.state.attemptCycle
    const latestInCycle = projected.recentTurns
      .filter(turn => turn.attemptCycle === currentCycle)
      .at(-1)
    if (!projected.submissionEvidenceWithdrawn && latestInCycle?.action === 'fresh_independent_problem' && latestInCycle.freshProblemHandoffToken) {
      const incomingToken = latestInCycle.freshProblemHandoffToken
      const binding = loadedFreshPromptBinding.value
      const matchesBinding = Boolean(
        binding
        && binding.sessionId === studySessionId.value
        && binding.stepKey === stepKey.value
        && binding.handoffToken === incomingToken
        && binding.attemptCycle === currentCycle
        && (loadedFreshPromptText.value?.trim() ?? '').length > 0,
      )
      freshHandoffToken.value = incomingToken
      if (matchesBinding) {
        freshModeActive.value = true
        freshPromptUnavailable.value = false
        freshPromptError.value = null
      }
      else if (!options.resolveFreshProblemPrompt && resolvedFreshPromptText.value.length > 0) {
        loadedFreshPromptBinding.value = {
          sessionId: studySessionId.value,
          stepKey: stepKey.value,
          handoffToken: incomingToken,
          attemptCycle: currentCycle,
        }
        lastDeliveredFreshPromptText.value = resolvedFreshPromptText.value
        freshModeActive.value = true
        freshPromptUnavailable.value = false
        freshPromptError.value = null
      }
      else {
        loadedFreshPromptText.value = null
        loadedFreshPromptBinding.value = null
        freshModeActive.value = false
        freshPromptUnavailable.value = true
        if (options.resolveFreshProblemPrompt && !freshProblemPending.value && !projected.submissionEvidenceWithdrawn) {
          void retryFreshProblemPrompt({ preserveDraft: true })
        }
      }
    }

    const latestExplanatory = projected.recentTurns
      .filter(turn =>
        turn.attemptCycle === currentCycle
        && (turn.action === 'explain_simpler' || turn.action === 'go_deeper' || turn.action === 'show_diagram' || turn.action === 'revise_before_answer'),
    )
      .at(-1)
    if (latestExplanatory) {
      activeTurnId.value = latestExplanatory.turnId
      if (latestExplanatory.sourceWithdrawnRedacted) {
        revisionCheckpoints.value = []
      }
      if (
        latestExplanatory.action === 'explain_simpler'
        || latestExplanatory.action === 'go_deeper'
        || latestExplanatory.action === 'show_diagram'
      ) {
        activeExplanationMode.value = latestExplanatory.action
      }
    }
  }

  function scheduleReconciledBackupFlush() {
    if (disposed || !enabled.value || !isOnline.value || dailyLoopDisabled.value || checkingAccess.value) return
    const targetSession = studySessionId.value
    const capturedSessionEpoch = sessionEpoch
    void nextTick().then(() => {
      if (
        disposed
        || capturedSessionEpoch !== sessionEpoch
        || targetSession !== studySessionId.value
        || !enabled.value
        || !isOnline.value
        || dailyLoopDisabled.value
        || checkingAccess.value
        || accessWithdrawn.value
        || !draftDirty.value
      ) {
        return
      }
      void flushWorkingState({ force: true })
    })
  }

  function applyAuthoritativeWorkingState(raw: unknown) {
    if (!raw || typeof raw !== 'object') return
    const envelope = raw as { enabled?: unknown, workingState?: unknown }
    if (envelope.enabled === false) {
      dailyLoopDisabled.value = true
      return
    }
    if (envelope.enabled !== true) return
    dailyLoopDisabled.value = false

    const projected = projectClientWorkingState(envelope.workingState)
    if (!projected) {
      // First load with no persisted server row yet: restore any session-scoped local backup safely.
      if (hydratedSessionId !== studySessionId.value) {
        hydratedSessionId = studySessionId.value
        const backup = readLocalDraftBackup(studySessionId.value)
        if (backup && !draftDirty.value) {
          draftText.value = backup.draftText
          activeStudySeconds.value = Math.max(activeStudySeconds.value, backup.activeStudySeconds)
          phase.value = backup.phase
          resumePhase.value = resolveActiveResumePhase(backup.phase, resumePhase.value)
          draftSaveStatus.value = 'local_only'
          if (backup.dirty || backup.hasDirtyFlag === false) {
            draftDirty.value = true
            scheduleReconciledBackupFlush()
          }
        }
      }
      return
    }
    if (projected.studySessionId !== studySessionId.value) return

    workingState.value = projected
    if (projected.draftRevision >= confirmedDraftRevision.value) {
      confirmedDraftRevision.value = projected.draftRevision
    }
    confirmedActiveStudySeconds.value = Math.max(confirmedActiveStudySeconds.value, projected.activeStudySeconds)
    activeStudySeconds.value = Math.max(activeStudySeconds.value, projected.activeStudySeconds)
    if (projected.hintTierUsed > highWaterHintTier.value) {
      highWaterHintTier.value = projected.hintTierUsed
    }
    if (projected.assistedHelpUsed) {
      everAssistedHelpUsed.value = true
    }
    lastSavedAt.value = projected.lastSavedAt
    endedPartiallyAt.value = projected.endedPartiallyAt

    const isInitialHydration = hydratedSessionId !== studySessionId.value
    hydratedSessionId = studySessionId.value

    if (isInitialHydration) {
      const backup = readLocalDraftBackup(studySessionId.value)
      if (shouldPreferLocalDraftBackup(backup, projected)) {
        const local = backup!
        draftText.value = local.draftText
        activeStudySeconds.value = Math.max(activeStudySeconds.value, projected.activeStudySeconds, local.activeStudySeconds)
        phase.value = local.phase
        resumePhase.value = resolveActiveResumePhase(local.phase, projected.resumePhase)
        timerState.value = projected.timerState
        if (local.phase === 'independent_check' && resolvedFreshPromptText.value.length > 0) {
          freshModeActive.value = true
        }
        draftDirty.value = true
        draftSaveStatus.value = 'local_only'
        draftSaveError.value = isOnline.value
          ? 'Saved locally · syncing offline edits'
          : 'Saved locally · will sync when connection returns'
        scheduleReconciledBackupFlush()
        return
      }
      // Server row is authoritative and up to date: hydrate cleanly.
      draftText.value = projected.draftText
      draftSaveStatus.value = 'saved'
      draftSaveError.value = null
      phase.value = projected.phase
      resumePhase.value = resolveActiveResumePhase(projected.phase, projected.resumePhase)
      timerState.value = projected.timerState
      if (projected.phase === 'independent_check' && resolvedFreshPromptText.value.length > 0) {
        freshModeActive.value = true
      }
      if (backup) {
        persistLocalBackupNow({ dirty: false, baseDraftRevision: projected.draftRevision })
      }
      return
    }

    if (!draftDirty.value) {
      draftText.value = projected.draftText
      draftSaveStatus.value = 'saved'
      draftSaveError.value = null
    }
  }

  // Strictly inert off-mode return when statically disabled (zero Convex/HTTP registrations!).
  if (staticOff) {
    return {
      enabled,
      checkingAccess,
      isOnline,
      accessWithdrawn,
      accessWithdrawnMessage,
      contextLoading,
      contextError,
      tutorContext,
      workingState,
      recentTurns,
      stepState,
      revealedHints,
      activeTutorTurn,
      activeExplanationMode,
      revisionCheckpoints,
      freshHandoffToken,
      freshModeActive,
      resolvedFreshPromptText,
      freshPromptUnavailable,
      freshPromptError,
      phase,
      resumePhase,
      draftText,
      draftDirty,
      draftSaveStatus,
      draftSaveError,
      activeStudySeconds,
      activeMinutes,
      timerState,
      isTimerPaused,
      lastSavedAt,
      endedPartiallyAt,
      actionPending,
      pendingActionKind,
      tutorError,
      freshProblemPending,
      exitPanelOpen,
      exitPending,
      exitConfirmed,
      exitError,
      liveAnnouncement,
      sealedAssessmentLocked,
      submissionEvidenceWithdrawn,
      omittedWithdrawnSourceCount,
      pinnedSources,
      acceptedT0Count,
      controlsDisabled,
      freshProblemDisabled,
      nextHintTier,
      updateDraftText: (_value: string) => {},
      flushWorkingState: async () => {},
      toggleTimerPaused: async () => {},
      requestExplanation: async (_mode: TutorExplanationMode) => false,
      revealNextHint: async () => false,
      requestRevisionFeedback: async () => false,
      retryLastTutorAction: async () => false,
      requestFreshIndependentProblem: async () => false,
      retryFreshProblemPrompt: async () => false,
      activateIndependentPrompt: () => false,
      returnToGuidedCase: () => {},
      openExitPanel: () => {},
      closeExitPanel: () => {},
      confirmPartialExit: async () => false,
      refreshContext: async () => {},
    }
  }

  // Bind Convex transport lazily/synchronously only when enabled.
  const convexClient = tryUseConvexClient()

  let freshMutationInvoker: ((args: {
    studySessionId: Id<'studySessions'>
    objectiveId?: Id<'learnObjectives'>
    stepKey?: string
    pinnedSourceSnapshotIds?: Id<'learnSourceSnapshots'>[]
  }) => Promise<unknown>) | null = options.client?.requestFreshProblem ?? null

  let saveWorkingStateInvoker: ((args: SaveWorkingStatePayload) => Promise<unknown>) | null = options.client?.saveWorkingState ?? null
  let endSessionPartiallyInvoker: ((args: EndSessionPartiallyPayload) => Promise<unknown>) | null = options.client?.endSessionPartially ?? null

  function ensureFallbackMutations() {
    if (!import.meta.client || convexClient) return
    if (!freshMutationInvoker) {
      const m = useConvexMutation(api.learnM2Tutor.requestFreshIndependentProblem)
      freshMutationInvoker = args => m.mutate(args)
    }
    if (!saveWorkingStateInvoker) {
      const m = useConvexMutation(api.learnM2DailyLoop.saveSessionWorkingState)
      saveWorkingStateInvoker = args => m.mutate(args as never)
    }
    if (!endSessionPartiallyInvoker) {
      const m = useConvexMutation(api.learnM2DailyLoop.endSessionPartially)
      endSessionPartiallyInvoker = args => m.mutate(args as never)
    }
  }

  if (enabled.value) {
    ensureFallbackMutations()
  }

  async function invokeFreshMutation(args: {
    studySessionId: Id<'studySessions'>
    objectiveId?: Id<'learnObjectives'>
    stepKey?: string
    pinnedSourceSnapshotIds?: Id<'learnSourceSnapshots'>[]
  }): Promise<unknown> {
    ensureFallbackMutations()
    if (freshMutationInvoker) return await freshMutationInvoker(args)
    if (convexClient) return await convexClient.mutation(api.learnM2Tutor.requestFreshIndependentProblem, args)
    throw new Error('Tutor service unavailable')
  }

  async function invokeSaveWorkingState(args: SaveWorkingStatePayload): Promise<unknown> {
    ensureFallbackMutations()
    if (saveWorkingStateInvoker) return await saveWorkingStateInvoker(args)
    if (convexClient) return await convexClient.mutation(api.learnM2DailyLoop.saveSessionWorkingState, args as never)
    throw new Error('Working state service unavailable')
  }

  async function invokeEndSessionPartially(args: EndSessionPartiallyPayload): Promise<unknown> {
    ensureFallbackMutations()
    if (endSessionPartiallyInvoker) return await endSessionPartiallyInvoker(args)
    if (convexClient) return await convexClient.mutation(api.learnM2DailyLoop.endSessionPartially, args as never)
    throw new Error('Working state service unavailable')
  }

  async function invokeTutorHttp(
    payload: M2TutorApiRequest,
    reqOptions: { idempotencyKey: string, signal: AbortSignal },
  ): Promise<unknown> {
    if (options.client?.fetchTutor) {
      return await options.client.fetchTutor(payload, reqOptions)
    }
    return await $fetch('/api/learn/tutor', {
      method: 'POST',
      body: payload,
      headers: {
        'Idempotency-Key': reqOptions.idempotencyKey,
      },
      signal: reqOptions.signal,
    })
  }

  // Fallback reactive Nuxt Convex queries only when neither custom subscriber nor direct convexClient is present.
  let fallbackContextQuery: { data: Ref<unknown>, error?: Ref<Error | null>, refresh?: () => Promise<unknown> } | null = null
  let fallbackWorkingStateQuery: { data: Ref<unknown>, error?: Ref<Error | null>, refresh?: () => Promise<unknown> } | null = null
  let fallbackQueriesBound = false

  function ensureFallbackQueries() {
    if (fallbackQueriesBound || !import.meta.client || options.client?.subscribeTutorContext || convexClient) return
    fallbackQueriesBound = true
    const contextArgs = computed(() => ({
      studySessionId: studySessionId.value as Id<'studySessions'>,
      stepKey: stepKey.value,
      ...(submissionId.value && SAFE_CONVEX_ID_RE.test(submissionId.value)
        ? { submissionId: submissionId.value as Id<'learnResponses'> }
        : {}),
      includeGroundingExcerpts: true,
    }))
    const workingArgs = computed(() => ({
      studySessionId: studySessionId.value as Id<'studySessions'>,
    }))
    fallbackContextQuery = useConvexQuery(
      api.learnM2Tutor.getSessionTutorContext,
      contextArgs,
      { enabled: queryEnabled } as Parameters<typeof useConvexQuery>[2],
    ) as unknown as { data: Ref<unknown>, error?: Ref<Error | null>, refresh?: () => Promise<unknown> }
    fallbackWorkingStateQuery = useConvexQuery(
      api.learnM2DailyLoop.getSessionWorkingState,
      workingArgs,
      { enabled: queryEnabled } as Parameters<typeof useConvexQuery>[2],
    ) as unknown as { data: Ref<unknown>, error?: Ref<Error | null>, refresh?: () => Promise<unknown> }

    watch(
      () => fallbackContextQuery!.data.value,
      (value) => {
        if (!queryEnabled.value || disposed) return
        if (value !== undefined && value !== null) {
          contextLoading.value = false
          applyAuthoritativeContext(value)
        }
      },
      { immediate: true },
    )
    if (fallbackContextQuery.error) {
      watch(
        () => fallbackContextQuery!.error!.value,
        (err) => {
          if (!queryEnabled.value || disposed || !err) return
          const classified = classifyTutorError(err, activeMinutes.value)
          if (classified.shouldWipeSession) {
            withdrawTutorAccess(classified.detail)
          }
          else if (classified.kind === 'sealed_assessment') {
            applySealedAssessmentLock()
          }
          else {
            contextError.value = classified
          }
        },
        { immediate: true },
      )
    }
    watch(
      () => fallbackWorkingStateQuery!.data.value,
      (value) => {
        if (!queryEnabled.value || disposed) return
        if (value !== undefined && value !== null) {
          applyAuthoritativeWorkingState(value)
        }
      },
      { immediate: true },
    )
  }

  if (queryEnabled.value) {
    ensureFallbackQueries()
  }

  function startSubscriptions() {
    stopSubscriptions()
    if (!queryEnabled.value || disposed) {
      contextLoading.value = false
      return
    }

    const epoch = sessionEpoch
    const currentSessionId = studySessionId.value as Id<'studySessions'>
    const currentStepKey = stepKey.value
    const currentSubId = submissionId.value && SAFE_CONVEX_ID_RE.test(submissionId.value)
      ? submissionId.value as Id<'learnResponses'>
      : undefined

    const contextArgs = {
      studySessionId: currentSessionId,
      stepKey: currentStepKey,
      ...(currentSubId ? { submissionId: currentSubId } : {}),
      includeGroundingExcerpts: true as const,
    }
    const workingArgs = {
      studySessionId: currentSessionId,
    }

    const handleContextData = (value: unknown) => {
      if (disposed || epoch !== sessionEpoch) return
      contextLoading.value = false
      applyAuthoritativeContext(value)
    }

    const handleContextError = (cause: unknown) => {
      if (disposed || epoch !== sessionEpoch) return
      contextLoading.value = false
      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.kind === 'aborted') return
      if (classified.shouldWipeSession) {
        withdrawTutorAccess(classified.detail)
        return
      }
      if (classified.kind === 'sealed_assessment') {
        applySealedAssessmentLock()
        return
      }
      contextError.value = classified
    }

    const handleWorkingData = (value: unknown) => {
      if (disposed || epoch !== sessionEpoch) return
      applyAuthoritativeWorkingState(value)
    }

    const handleWorkingError = (cause: unknown) => {
      if (disposed || epoch !== sessionEpoch) return
      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.kind === 'access_denied') {
        withdrawTutorAccess(classified.detail)
        return
      }
      // Keep local draft working even if working-state read fails transiently.
      draftSaveStatus.value = 'local_only'
    }

    if (options.client?.subscribeTutorContext) {
      contextLoading.value = true
      stopTutorContextSub = options.client.subscribeTutorContext(contextArgs, handleContextData, handleContextError)
    }
    else if (convexClient && typeof convexClient.onUpdate === 'function') {
      contextLoading.value = true
      stopTutorContextSub = convexClient.onUpdate(
        api.learnM2Tutor.getSessionTutorContext,
        contextArgs,
        handleContextData,
        handleContextError,
      )
    }

    if (options.client?.subscribeWorkingState) {
      stopWorkingStateSub = options.client.subscribeWorkingState(workingArgs, handleWorkingData, handleWorkingError)
    }
    else if (convexClient && typeof convexClient.onUpdate === 'function') {
      stopWorkingStateSub = convexClient.onUpdate(
        api.learnM2DailyLoop.getSessionWorkingState,
        workingArgs,
        handleWorkingData,
        handleWorkingError,
      )
    }
    else if (!options.client?.subscribeTutorContext) {
      ensureFallbackQueries()
    }
  }

  watch(
    [studySessionId, stepKey, submissionId, enabled],
    ([, , , isEnabled], prev) => {
      if (!isEnabled) {
        stopSubscriptions()
        resetAllHydratedState({ clearBackup: true })
        return
      }
      if (prev && (prev[0] !== studySessionId.value || prev[1] !== stepKey.value)) {
        resetAllHydratedState({ clearBackup: false })
      }
      if (queryEnabled.value) {
        startSubscriptions()
      }
    },
    { flush: 'sync' },
  )

  watch(
    queryEnabled,
    (active) => {
      if (active) {
        startSubscriptions()
      }
      else {
        stopSubscriptions()
      }
    },
    { immediate: true, flush: 'sync' },
  )

  function startStudyTimerIfActive() {
    clearStudyTimer()
    if (
      !import.meta.client
      || disposed
      || !enabled.value
      || timerState.value !== 'running'
      || sealedAssessmentLocked.value
      || exitConfirmed.value
    ) {
      return
    }
    studyTickTimer = setInterval(() => {
      if (
        disposed
        || !enabled.value
        || timerState.value !== 'running'
        || sealedAssessmentLocked.value
        || exitConfirmed.value
      ) {
        return
      }
      if (activeStudySeconds.value < M2_WORKING_STATE_LIMITS.maxActiveStudySeconds) {
        activeStudySeconds.value += 1
      }
    }, 1_000)
  }

  watch(
    [enabled, timerState, sealedAssessmentLocked, exitConfirmed],
    () => {
      startStudyTimerIfActive()
    },
    { immediate: true },
  )

  async function refreshContext(): Promise<void> {
    if (!queryEnabled.value || disposed) return
    if (fallbackContextQuery?.refresh) {
      await fallbackContextQuery.refresh()
    }
    else {
      startSubscriptions()
    }
  }

  function persistLocalBackupNow(overrides?: { dirty?: boolean, baseDraftRevision?: number }) {
    if (!enabled.value || accessWithdrawn.value || !studySessionId.value) return
    writeLocalDraftBackup(studySessionId.value, {
      draftText: draftText.value,
      activeStudySeconds: activeStudySeconds.value,
      phase: phase.value,
      savedAt: Date.now(),
      dirty: overrides?.dirty ?? draftDirty.value,
      baseDraftRevision: overrides?.baseDraftRevision ?? confirmedDraftRevision.value,
    })
  }

  // Reconnect auto-sync for unsynced offline draft edits (Blocker 4).
  watch(
    isOnline,
    (online, wasOnline) => {
      if (
        online
        && wasOnline === false
        && !disposed
        && enabled.value
        && !checkingAccess.value
        && !accessWithdrawn.value
        && !dailyLoopDisabled.value
        && draftDirty.value
      ) {
        void flushWorkingState({ force: true })
      }
    },
  )

  async function flushWorkingState(opts: { force?: boolean } = {}): Promise<void> {
    clearAutosaveTimer()
    if (!enabled.value || checkingAccess.value || !isValidSessionId.value || accessWithdrawn.value || disposed) {
      return
    }

    persistLocalBackupNow()

    if (dailyLoopDisabled.value || !isOnline.value) {
      draftSaveStatus.value = 'local_only'
      return
    }

    if (!opts.force && !draftDirty.value && !pendingSaveCommand) {
      return
    }

    if (saveInFlight) {
      saveQueued = true
      return
    }

    const token = ++workingStateEpoch
    const currentSession = studySessionId.value
    saveInFlight = true
    saveQueued = false
    draftSaveStatus.value = 'saving'
    draftSaveError.value = null

    const nextRevision = pendingSaveCommand && !draftDirty.value
      ? pendingSaveCommand.draftRevision
      : Math.max(1, confirmedDraftRevision.value + 1)

    const payload = buildSaveWorkingStateArgs({
      studySessionId: currentSession,
      phase: phase.value,
      draftText: draftText.value,
      nextDraftRevision: nextRevision,
      desiredActiveStudySeconds: activeStudySeconds.value,
      confirmedActiveStudySeconds: confirmedActiveStudySeconds.value,
      highWaterHintTier: highWaterHintTier.value,
      everAssistedHelpUsed: everAssistedHelpUsed.value,
      timerState: timerState.value,
    })
    pendingSaveCommand = { payload, draftRevision: nextRevision }

    try {
      const raw = await invokeSaveWorkingState(payload)
      await nextTick()
      if (disposed || token !== workingStateEpoch || currentSession !== studySessionId.value) return

      const envelope = raw as { enabled?: unknown, status?: unknown, workingState?: unknown } | null
      if (envelope?.enabled === false) {
        dailyLoopDisabled.value = true
        pendingSaveCommand = null
        draftSaveStatus.value = 'local_only'
        return
      }

      const saved = projectClientWorkingState(envelope?.workingState)
      pendingSaveCommand = null
      if (!saveQueued && draftText.value === payload.draftText) {
        draftDirty.value = false
      }
      if (saved) {
        workingState.value = saved
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, saved.draftRevision)
        confirmedActiveStudySeconds.value = Math.max(confirmedActiveStudySeconds.value, saved.activeStudySeconds)
        activeStudySeconds.value = Math.max(activeStudySeconds.value, saved.activeStudySeconds)
        if (saved.hintTierUsed > highWaterHintTier.value) {
          highWaterHintTier.value = saved.hintTierUsed
        }
        if (saved.assistedHelpUsed) {
          everAssistedHelpUsed.value = true
        }
        lastSavedAt.value = saved.lastSavedAt
      }
      else {
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, nextRevision)
        confirmedActiveStudySeconds.value = Math.max(confirmedActiveStudySeconds.value, payload.activeStudySeconds)
        lastSavedAt.value = Date.now()
      }
      draftSaveStatus.value = 'saved'
      draftSaveError.value = null
      persistLocalBackupNow({
        dirty: draftDirty.value,
        baseDraftRevision: confirmedDraftRevision.value,
      })
    }
    catch (cause) {
      await nextTick()
      if (disposed || token !== workingStateEpoch || currentSession !== studySessionId.value) return
      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.kind === 'access_denied') {
        withdrawTutorAccess(classified.detail)
        return
      }
      const message = cause instanceof Error ? cause.message : ''
      if (/Stale draft revision|Conflicting draft revision/i.test(message)) {
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, nextRevision)
        pendingSaveCommand = null
      }
      draftSaveStatus.value = 'local_only'
      draftSaveError.value = 'Saved locally · will sync when connection returns'
    }
    finally {
      if (token === workingStateEpoch) {
        saveInFlight = false
        if (saveQueued && !disposed && enabled.value && !accessWithdrawn.value) {
          saveQueued = false
          void flushWorkingState({ force: true })
        }
      }
    }
  }

  function updateDraftText(value: string) {
    if (!enabled.value || accessWithdrawn.value) return
    const bounded = value.slice(0, M2_WORKING_STATE_LIMITS.maxDraftChars)
    draftText.value = bounded
    draftDirty.value = true
    pendingSaveCommand = null
    draftSaveStatus.value = 'saving'
    persistLocalBackupNow()

    clearAutosaveTimer()
    autosaveTimer = setTimeout(() => {
      void flushWorkingState()
    }, M2_WORKING_STATE_LIMITS.autosaveDebounceMs)
  }

  async function toggleTimerPaused(): Promise<void> {
    if (!enabled.value || checkingAccess.value || accessWithdrawn.value) return
    timerState.value = timerState.value === 'paused' ? 'running' : 'paused'
    liveAnnouncement.value = timerState.value === 'paused'
      ? `Study timer paused with ${activeMinutes.value} minutes saved.`
      : 'Study timer resumed.'
    draftDirty.value = true
    await flushWorkingState({ force: true })
  }

  function mergeTurnIntoHistory(turn: M2TutorTurnAllowlistDto): boolean {
    if (turn.sourceWithdrawnRedacted) {
      redactedTurnIds.add(turn.turnId)
    }
    const existingIdx = recentTurns.value.findIndex(item => item.turnId === turn.turnId)
    if (existingIdx >= 0) {
      const existing = recentTurns.value[existingIdx]!
      if (existing.sourceWithdrawnRedacted && !turn.sourceWithdrawnRedacted) {
        // Never allow a delayed unredacted payload to overwrite an authoritative redaction (G-01).
        return false
      }
      if (turn.turnSequence < existing.turnSequence) {
        return false
      }
      const next = [...recentTurns.value]
      next[existingIdx] = turn
      recentTurns.value = next
      return true
    }
    if (redactedTurnIds.has(turn.turnId) && !turn.sourceWithdrawnRedacted) {
      return false
    }
    recentTurns.value = [...recentTurns.value, turn]
    return true
  }

  async function dispatchTutorHttpCommand(command: PendingTutorCommand): Promise<boolean> {
    if (controlsDisabled.value || disposed) return false
    if (!isOnline.value) {
      pendingTutorCommand = command
      tutorError.value = {
        kind: 'transient_network',
        title: 'Tutor connection interrupted · Retrying',
        detail: `Your draft and ${activeMinutes.value} active study ${activeMinutes.value === 1 ? 'minute stay' : 'minutes stay'} saved locally. Pinned T0 excerpts remain readable offline.`,
        retryable: true,
        shouldWipeSession: false,
        shouldLockTutor: false,
      }
      liveAnnouncement.value = tutorError.value.title
      return false
    }

    abortActiveTutorFetch()
    const controller = new AbortController()
    activeFetchController = controller
    const token = ++tutorActionEpoch
    const capturedSourceEpoch = sourceAuthorityEpoch
    const currentSession = studySessionId.value

    pendingTutorCommand = command
    actionPending.value = true
    pendingActionKind.value = command.action
    tutorError.value = null

    try {
      const raw = await invokeTutorHttp(command.payload, {
        idempotencyKey: command.idempotencyKey,
        signal: controller.signal,
      })
      await nextTick()
      if (
        disposed
        || token !== tutorActionEpoch
        || currentSession !== studySessionId.value
        || capturedSourceEpoch !== sourceAuthorityEpoch
        || tutorContext.value?.submissionEvidenceWithdrawn
      ) {
        if (capturedSourceEpoch !== sourceAuthorityEpoch || tutorContext.value?.submissionEvidenceWithdrawn) {
          pendingTutorCommand = null
        }
        return false
      }

      const parsed = projectClientTutorApiResponse(raw)
      if (!parsed) {
        tutorError.value = classifyTutorError(new Error('Tutor response could not be parsed'), activeMinutes.value)
        return false
      }
      if (parsed.enabled === false) {
        withdrawTutorAccess('In-session tutor access is currently turned off for this session.')
        return false
      }

      pendingTutorCommand = null
      if (!mergeTurnIntoHistory(parsed.turn)) {
        return false
      }
      stepState.value = parsed.state
      syncHighWaterFromStepState(parsed.state)

      if (
        command.action === 'explain_simpler'
        || command.action === 'go_deeper'
        || command.action === 'show_diagram'
      ) {
        activeExplanationMode.value = command.action
        activeTurnId.value = parsed.turn.turnId
        revisionCheckpoints.value = []
      }
      else if (command.action === 'revise_before_answer') {
        activeTurnId.value = parsed.turn.turnId
        revisionCheckpoints.value = parsed.revisionCheckpoints ?? []
      }
      else if (command.action === 'progressive_hint') {
        // Keep active explanation visible while ladder reveals new rung; sync high-water mark to working state.
        draftDirty.value = true
        void flushWorkingState({ force: true })
      }

      liveAnnouncement.value = command.action === 'progressive_hint' && parsed.turn.hintTierDisclosed
        ? `Hint tier ${parsed.turn.hintTierDisclosed} revealed. This step is marked as assisted.`
        : command.action === 'show_diagram'
          ? 'Grounded diagram ready in the tutor margin.'
          : command.action === 'revise_before_answer'
            ? 'Revision checkpoints added to the tutor margin.'
            : 'Grounded tutor response updated.'
      return true
    }
    catch (cause) {
      if (isAbortDomException(cause)) {
        return false
      }
      await nextTick()
      if (disposed || token !== tutorActionEpoch || currentSession !== studySessionId.value) return false

      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.kind === 'aborted') return false
      if (classified.shouldWipeSession) {
        withdrawTutorAccess(classified.detail)
        return false
      }
      if (classified.kind === 'sealed_assessment') {
        applySealedAssessmentLock()
        return false
      }
      if (classified.kind === 'source_withdrawn') {
        applySourceWithdrawnLock(classified)
        return false
      }
      if (capturedSourceEpoch !== sourceAuthorityEpoch || tutorContext.value?.submissionEvidenceWithdrawn) {
        return false
      }
      if (classified.kind === 'conflict') {
        void refreshContext()
      }
      if (!classified.retryable) {
        pendingTutorCommand = null
      }
      tutorError.value = classified
      liveAnnouncement.value = classified.title
      return false
    }
    finally {
      if (activeFetchController === controller) {
        activeFetchController = null
      }
      if (!disposed && token === tutorActionEpoch) {
        actionPending.value = false
        pendingActionKind.value = null
      }
    }
  }

  async function requestExplanation(mode: TutorExplanationMode): Promise<boolean> {
    if (controlsDisabled.value) return false
    const built = buildTutorApiRequestPayload({
      studySessionId: studySessionId.value,
      action: mode,
      stepKey: stepKey.value,
      submissionId: submissionId.value,
    })
    if (!built.ok) {
      tutorError.value = {
        kind: 'validation',
        title: 'Cannot request tutor response',
        detail: built.message,
        retryable: false,
        shouldWipeSession: false,
        shouldLockTutor: false,
      }
      return false
    }
    const idempotencyKey = pendingTutorCommand && pendingTutorCommand.action === mode
      ? pendingTutorCommand.idempotencyKey
      : createTutorCommandKey(`tutor-${mode}`)
    return await dispatchTutorHttpCommand({
      action: mode,
      payload: built.payload,
      idempotencyKey,
    })
  }

  async function revealNextHint(): Promise<boolean> {
    if (controlsDisabled.value) return false
    const tier = nextHintTier.value
    if (tier === null) return false
    const built = buildTutorApiRequestPayload({
      studySessionId: studySessionId.value,
      action: 'progressive_hint',
      stepKey: stepKey.value,
      requestedHintTier: tier,
      submissionId: submissionId.value,
    })
    if (!built.ok) {
      tutorError.value = {
        kind: 'validation',
        title: 'Cannot unlock next hint',
        detail: built.message,
        retryable: false,
        shouldWipeSession: false,
        shouldLockTutor: false,
      }
      return false
    }
    const samePending = pendingTutorCommand
      && pendingTutorCommand.action === 'progressive_hint'
      && pendingTutorCommand.payload.requestedHintTier === tier
    const idempotencyKey = samePending
      ? pendingTutorCommand!.idempotencyKey
      : createTutorCommandKey(`tutor-hint-${tier}`)
    return await dispatchTutorHttpCommand({
      action: 'progressive_hint',
      payload: built.payload,
      idempotencyKey,
    })
  }

  async function requestRevisionFeedback(): Promise<boolean> {
    if (controlsDisabled.value) return false
    const built = buildTutorApiRequestPayload({
      studySessionId: studySessionId.value,
      action: 'revise_before_answer',
      stepKey: stepKey.value,
      learnerDraft: draftText.value,
      submissionId: submissionId.value,
    })
    if (!built.ok) {
      tutorError.value = {
        kind: 'validation',
        title: 'Add a quick draft first',
        detail: built.message,
        retryable: false,
        shouldWipeSession: false,
        shouldLockTutor: false,
      }
      return false
    }
    const samePending = pendingTutorCommand
      && pendingTutorCommand.action === 'revise_before_answer'
      && pendingTutorCommand.payload.learnerDraft === built.payload.learnerDraft
    const idempotencyKey = samePending
      ? pendingTutorCommand!.idempotencyKey
      : createTutorCommandKey('tutor-revise')
    return await dispatchTutorHttpCommand({
      action: 'revise_before_answer',
      payload: built.payload,
      idempotencyKey,
    })
  }

  async function retryLastTutorAction(): Promise<boolean> {
    if (controlsDisabled.value) return false
    if (pendingTutorCommand) {
      return await dispatchTutorHttpCommand(pendingTutorCommand)
    }
    const mode = activeExplanationMode.value ?? 'explain_simpler'
    return await requestExplanation(mode)
  }

  function activateFreshModeWithServerPrompt(
    promptText: string,
    opts: { preserveDraft?: boolean, handoff?: { handoffToken: string, attemptCycle: number } } = {},
  ) {
    const cleanPrompt = promptText.trim()
    if (!cleanPrompt) return
    loadedFreshPromptText.value = cleanPrompt
    lastDeliveredFreshPromptText.value = cleanPrompt
    loadedFreshPromptBinding.value = {
      sessionId: studySessionId.value,
      stepKey: stepKey.value,
      handoffToken: opts.handoff?.handoffToken ?? freshHandoffToken.value ?? '',
      attemptCycle: opts.handoff?.attemptCycle ?? stepState.value.attemptCycle,
    }
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    freshModeActive.value = true
    activeTurnId.value = null
    activeExplanationMode.value = null
    revisionCheckpoints.value = []
    phase.value = 'independent_check'
    resumePhase.value = 'independent_check'
    pendingTutorCommand = null

    if (!opts.preserveDraft) {
      if (preservedGuidedDraft.value === null && draftText.value.trim().length > 0) {
        preservedGuidedDraft.value = draftText.value
      }
      preservedFreshDraft.value = null
      draftText.value = ''
      draftDirty.value = true
      void flushWorkingState({ force: true })
    }
    liveAnnouncement.value = 'Fresh independent problem active. Hints are reset for unassisted proof.'
  }

  async function resolveServerFreshPromptForHandoff(
    handoff: { handoffToken: string, attemptCycle: number },
    guard: { token: number, capturedSourceEpoch: number, currentSession: string },
    opts: { priorPrompt?: string | null } = {},
  ): Promise<{ stale: boolean, prompt: string }> {
    const binding = loadedFreshPromptBinding.value
    const bindingMatches = Boolean(
      binding
      && binding.sessionId === guard.currentSession
      && binding.stepKey === stepKey.value
      && binding.handoffToken === handoff.handoffToken
      && binding.attemptCycle === handoff.attemptCycle,
    )
    const boundPrompt = bindingMatches ? (loadedFreshPromptText.value?.trim() ?? '') : ''
    if (boundPrompt.length > 0) {
      return { stale: false, prompt: boundPrompt }
    }
    if (!options.resolveFreshProblemPrompt) {
      const staticExternal = externalFreshPromptText.value
      if (staticExternal.length > 0 && (!opts.priorPrompt || staticExternal !== opts.priorPrompt)) {
        return { stale: false, prompt: staticExternal }
      }
      return { stale: false, prompt: '' }
    }
    try {
      const fetched = await options.resolveFreshProblemPrompt(handoff)
      await nextTick()
      if (
        disposed
        || guard.token !== tutorActionEpoch
        || guard.currentSession !== studySessionId.value
        || guard.capturedSourceEpoch !== sourceAuthorityEpoch
        || tutorContext.value?.submissionEvidenceWithdrawn
      ) {
        return { stale: true, prompt: '' }
      }
      const cleanFetched = (fetched ?? '').trim()
      if (cleanFetched.length > 0 && (!opts.priorPrompt || cleanFetched !== opts.priorPrompt)) {
        return { stale: false, prompt: cleanFetched }
      }
      const fallbackExternal = externalFreshPromptText.value
      if (fallbackExternal.length > 0 && (!opts.priorPrompt || fallbackExternal !== opts.priorPrompt)) {
        return { stale: false, prompt: fallbackExternal }
      }
      return { stale: false, prompt: '' }
    }
    catch {
      if (
        disposed
        || guard.token !== tutorActionEpoch
        || guard.currentSession !== studySessionId.value
        || guard.capturedSourceEpoch !== sourceAuthorityEpoch
        || tutorContext.value?.submissionEvidenceWithdrawn
      ) {
        return { stale: true, prompt: '' }
      }
      return { stale: false, prompt: '' }
    }
  }

  async function requestFreshIndependentProblem(): Promise<boolean> {
    if (freshProblemDisabled.value || disposed) return false
    if (!isValidSessionId.value) return false
    if (!isOnline.value) {
      tutorError.value = classifyTutorError(new Error('Offline'), activeMinutes.value)
      return false
    }

    const token = ++tutorActionEpoch
    const capturedSourceEpoch = sourceAuthorityEpoch
    const currentSession = studySessionId.value
    freshProblemPending.value = true
    pendingActionKind.value = 'fresh_independent_problem'
    tutorError.value = null
    freshPromptUnavailable.value = false
    freshPromptError.value = null

    try {
      const ctx = tutorContext.value
      const raw = await invokeFreshMutation({
        studySessionId: currentSession as Id<'studySessions'>,
        ...(ctx?.objective.objectiveId ? { objectiveId: ctx.objective.objectiveId as Id<'learnObjectives'> } : {}),
        stepKey: stepKey.value,
        ...(ctx?.pinnedSourceSnapshotIds ? { pinnedSourceSnapshotIds: ctx.pinnedSourceSnapshotIds as Id<'learnSourceSnapshots'>[] } : {}),
      })
      await nextTick()
      if (
        disposed
        || token !== tutorActionEpoch
        || currentSession !== studySessionId.value
        || capturedSourceEpoch !== sourceAuthorityEpoch
        || tutorContext.value?.submissionEvidenceWithdrawn
      ) {
        if (capturedSourceEpoch !== sourceAuthorityEpoch || tutorContext.value?.submissionEvidenceWithdrawn) {
          pendingTutorCommand = null
        }
        return false
      }

      const record = raw as { enabled?: unknown, handoffToken?: unknown, turn?: unknown, state?: unknown } | null
      if (record?.enabled === false) {
        withdrawTutorAccess('In-session tutor access is currently turned off for this session.')
        return false
      }

      const turn = projectClientTutorTurn(record?.turn)
      const nextState = projectClientStepState(record?.state, stepKey.value)
      if (!turn || !nextState) {
        tutorError.value = classifyTutorError(new Error('Fresh independent problem response was incomplete'), activeMinutes.value)
        return false
      }

      mergeTurnIntoHistory(turn)
      stepState.value = nextState
      const handoffToken = typeof record?.handoffToken === 'string'
        ? record.handoffToken
        : turn.freshProblemHandoffToken
      const priorPrompt = lastDeliveredFreshPromptText.value
      loadedFreshPromptText.value = null
      loadedFreshPromptBinding.value = null
      freshHandoffToken.value = handoffToken
      pendingTutorCommand = null

      const handoff = { handoffToken: handoffToken ?? '', attemptCycle: nextState.attemptCycle }
      const handoffResult = await resolveServerFreshPromptForHandoff(
        handoff,
        { token, capturedSourceEpoch, currentSession },
        { priorPrompt },
      )
      if (handoffResult.stale) return false

      if (handoffResult.prompt.length > 0) {
        activateFreshModeWithServerPrompt(handoffResult.prompt, { handoff })
        return true
      }

      // Never synthesize a fake unseen problem or clear the guided draft without a server-issued prompt (Blocker 3).
      freshModeActive.value = false
      freshPromptUnavailable.value = true
      freshPromptError.value = 'No server-issued unseen problem is ready yet. Your guided draft stays preserved — try loading it again.'
      liveAnnouncement.value = 'Unseen problem is not ready from the server yet. Your guided draft stays preserved.'
      return false
    }
    catch (cause) {
      await nextTick()
      if (disposed || token !== tutorActionEpoch || currentSession !== studySessionId.value) return false
      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.shouldWipeSession) {
        withdrawTutorAccess(classified.detail)
        return false
      }
      if (classified.kind === 'sealed_assessment') {
        applySealedAssessmentLock()
        return false
      }
      if (classified.kind === 'source_withdrawn') {
        applySourceWithdrawnLock(classified)
        return false
      }
      if (capturedSourceEpoch !== sourceAuthorityEpoch || tutorContext.value?.submissionEvidenceWithdrawn) {
        return false
      }
      tutorError.value = classified
      liveAnnouncement.value = classified.title
      return false
    }
    finally {
      if (!disposed && token === tutorActionEpoch) {
        freshProblemPending.value = false
        pendingActionKind.value = null
      }
    }
  }

  async function retryFreshProblemPrompt(opts: { preserveDraft?: boolean } = {}): Promise<boolean> {
    if (
      disposed
      || !enabled.value
      || checkingAccess.value
      || accessWithdrawn.value
      || sealedAssessmentLocked.value
      || submissionEvidenceWithdrawn.value
      || freshProblemPending.value
      || !freshHandoffToken.value
    ) {
      return false
    }
    if (!isOnline.value) {
      freshPromptUnavailable.value = true
      freshPromptError.value = 'You are offline. Your guided draft stays preserved — reconnect to load the unseen problem.'
      return false
    }

    const token = ++tutorActionEpoch
    const capturedSourceEpoch = sourceAuthorityEpoch
    const currentSession = studySessionId.value
    freshProblemPending.value = true
    pendingActionKind.value = 'fresh_independent_problem'
    freshPromptError.value = null

    try {
      const handoff = { handoffToken: freshHandoffToken.value, attemptCycle: stepState.value.attemptCycle }
      const binding = loadedFreshPromptBinding.value
      const sameBinding = Boolean(
        binding
        && binding.sessionId === currentSession
        && binding.stepKey === stepKey.value
        && binding.handoffToken === handoff.handoffToken
        && binding.attemptCycle === handoff.attemptCycle,
      )
      const priorPrompt = sameBinding ? null : lastDeliveredFreshPromptText.value
      const handoffResult = await resolveServerFreshPromptForHandoff(
        handoff,
        { token, capturedSourceEpoch, currentSession },
        { priorPrompt },
      )
      if (handoffResult.stale) return false

      if (handoffResult.prompt.length > 0) {
        activateFreshModeWithServerPrompt(handoffResult.prompt, { preserveDraft: opts.preserveDraft, handoff })
        return true
      }

      freshModeActive.value = false
      freshPromptUnavailable.value = true
      freshPromptError.value = 'No server-issued unseen problem is ready yet. Your guided draft stays preserved — try loading it again.'
      liveAnnouncement.value = 'Unseen problem is not ready from the server yet. Your guided draft stays preserved.'
      return false
    }
    finally {
      if (!disposed && token === tutorActionEpoch) {
        freshProblemPending.value = false
        pendingActionKind.value = null
      }
    }
  }

  function activateIndependentPrompt(
    promptText: string,
    opts: { preserveDraft?: boolean } = {},
  ): boolean {
    if (
      disposed
      || !enabled.value
      || accessWithdrawn.value
      || sealedAssessmentLocked.value
      || tutorContext.value?.submissionEvidenceWithdrawn
    ) {
      return false
    }
    const cleanPrompt = promptText.trim()
    if (!cleanPrompt) return false
    const alreadySamePrompt = (loadedFreshPromptText.value?.trim() ?? '') === cleanPrompt
    loadedFreshPromptText.value = cleanPrompt
    lastDeliveredFreshPromptText.value = cleanPrompt
    loadedFreshPromptBinding.value = {
      sessionId: studySessionId.value,
      stepKey: stepKey.value,
      handoffToken: freshHandoffToken.value ?? '',
      attemptCycle: stepState.value.attemptCycle,
    }
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    const wasInFreshMode = freshModeActive.value
    freshModeActive.value = true
    activeTurnId.value = null
    activeExplanationMode.value = null
    revisionCheckpoints.value = []
    phase.value = 'independent_check'
    resumePhase.value = 'independent_check'
    pendingTutorCommand = null

    if (!opts.preserveDraft && !wasInFreshMode) {
      if (draftText.value.trim().length > 0) {
        preservedGuidedDraft.value = draftText.value
      }
      draftText.value = alreadySamePrompt && preservedFreshDraft.value !== null
        ? preservedFreshDraft.value
        : ''
      if (!alreadySamePrompt) {
        preservedFreshDraft.value = null
      }
      draftDirty.value = true
      void flushWorkingState({ force: true })
    }
    liveAnnouncement.value = stepState.value.assistedAttemptContaminated
      ? 'Independent application prompt open. Write a distinct response before checking.'
      : 'Independent application prompt open. Solve this on your own before checking.'
    return true
  }

  function returnToGuidedCase() {
    if (!enabled.value || accessWithdrawn.value) return
    if (freshModeActive.value && draftText.value.trim().length > 0) {
      preservedFreshDraft.value = draftText.value
    }
    freshModeActive.value = false
    freshPromptUnavailable.value = false
    freshPromptError.value = null
    phase.value = 'guided_practice'
    resumePhase.value = 'guided_practice'
    if (preservedGuidedDraft.value !== null) {
      draftText.value = preservedGuidedDraft.value
    }
    liveAnnouncement.value = 'Returned to guided practice case.'
  }

  function openExitPanel() {
    if (!enabled.value || checkingAccess.value || accessWithdrawn.value) return
    exitError.value = null
    exitPanelOpen.value = true
  }

  function closeExitPanel() {
    exitPanelOpen.value = false
    exitError.value = null
    if (exitConfirmed.value) {
      exitConfirmed.value = false
      pendingExitCommand = null
      phase.value = resolveActiveResumePhase(phase.value, resumePhase.value)
      timerState.value = 'running'
      liveAnnouncement.value = 'Returned to active study session.'
    }
  }

  async function confirmPartialExit(): Promise<boolean> {
    if (!enabled.value || checkingAccess.value || exitPending.value || accessWithdrawn.value || !isValidSessionId.value || disposed) {
      return false
    }
    clearAutosaveTimer()
    timerState.value = 'paused'
    persistLocalBackupNow()

    if (dailyLoopDisabled.value) {
      exitConfirmed.value = true
      phase.value = 'paused_partial'
      liveAnnouncement.value = 'Session paused and saved locally. Safe to leave or resume anytime.'
      return true
    }

    if (!isOnline.value) {
      exitError.value = 'You are offline. Your draft and study time are safe locally — retry once reconnected.'
      return false
    }

    const token = ++exitEpoch
    const currentSession = studySessionId.value
    exitPending.value = true
    exitError.value = null

    const nextRevision = pendingExitCommand && !draftDirty.value
      ? pendingExitCommand.draftRevision
      : Math.max(1, confirmedDraftRevision.value + 1)
    const activeResumePhase = resolveActiveResumePhase(phase.value, resumePhase.value)

    const payload = buildEndSessionPartiallyArgs({
      studySessionId: currentSession,
      draftText: draftText.value,
      nextDraftRevision: nextRevision,
      desiredActiveStudySeconds: activeStudySeconds.value,
      confirmedActiveStudySeconds: confirmedActiveStudySeconds.value,
      highWaterHintTier: highWaterHintTier.value,
      everAssistedHelpUsed: everAssistedHelpUsed.value,
      resumePhase: activeResumePhase,
    })
    pendingExitCommand = { payload, draftRevision: nextRevision }

    try {
      const raw = await invokeEndSessionPartially(payload)
      await nextTick()
      if (disposed || token !== exitEpoch || currentSession !== studySessionId.value) return false

      const envelope = raw as { enabled?: unknown, workingState?: unknown } | null
      if (envelope?.enabled === false) {
        dailyLoopDisabled.value = true
        pendingExitCommand = null
        exitConfirmed.value = true
        phase.value = 'paused_partial'
        liveAnnouncement.value = 'Session paused and saved locally. Safe to leave or resume anytime.'
        return true
      }

      const saved = projectClientWorkingState(envelope?.workingState)
      pendingExitCommand = null
      draftDirty.value = false
      if (saved) {
        workingState.value = saved
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, saved.draftRevision)
        confirmedActiveStudySeconds.value = Math.max(confirmedActiveStudySeconds.value, saved.activeStudySeconds)
        activeStudySeconds.value = Math.max(activeStudySeconds.value, saved.activeStudySeconds)
        lastSavedAt.value = saved.lastSavedAt
        endedPartiallyAt.value = saved.endedPartiallyAt
        phase.value = saved.phase
        resumePhase.value = resolveActiveResumePhase(saved.phase, saved.resumePhase)
      }
      else {
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, nextRevision)
        phase.value = 'paused_partial'
        endedPartiallyAt.value = Date.now()
      }
      draftSaveStatus.value = 'saved'
      persistLocalBackupNow({
        dirty: false,
        baseDraftRevision: confirmedDraftRevision.value,
      })
      exitConfirmed.value = true
      liveAnnouncement.value = 'Session paused and saved. Safe to leave or resume anytime.'
      return true
    }
    catch (cause) {
      await nextTick()
      if (disposed || token !== exitEpoch || currentSession !== studySessionId.value) return false
      const classified = classifyTutorError(cause, activeMinutes.value)
      if (classified.kind === 'access_denied') {
        withdrawTutorAccess(classified.detail)
        return false
      }
      const message = cause instanceof Error ? cause.message : ''
      if (/Stale draft revision|Conflicting draft revision/i.test(message)) {
        confirmedDraftRevision.value = Math.max(confirmedDraftRevision.value, nextRevision)
        pendingExitCommand = null
      }
      exitError.value = 'Could not confirm pause with the server. Your draft stays saved locally — try again.'
      return false
    }
    finally {
      if (!disposed && token === exitEpoch) {
        exitPending.value = false
      }
    }
  }

  // Blur / visibilitychange / pagehide flush for reload-safe draft persistence
  const handleVisibilityOrHide = () => {
    if (!enabled.value || accessWithdrawn.value) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      persistLocalBackupNow()
      if (draftDirty.value) {
        void flushWorkingState({ force: true })
      }
    }
  }
  const handlePageHide = () => {
    if (!enabled.value || accessWithdrawn.value) return
    persistLocalBackupNow()
    if (draftDirty.value) {
      void flushWorkingState({ force: true })
    }
  }

  onMounted(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrHide)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide)
    }
  })

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityOrHide)
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', handlePageHide)
    }
  })

  onScopeDispose(() => {
    disposed = true
    sessionEpoch += 1
    tutorActionEpoch += 1
    sourceAuthorityEpoch += 1
    workingStateEpoch += 1
    exitEpoch += 1
    abortActiveTutorFetch()
    clearAutosaveTimer()
    clearStudyTimer()
    stopSubscriptions()
  })

  return {
    enabled,
    checkingAccess,
    isOnline,
    accessWithdrawn,
    accessWithdrawnMessage,
    contextLoading,
    contextError,
    tutorContext,
    workingState,
    recentTurns,
    stepState,
    revealedHints,
    activeTutorTurn,
    activeExplanationMode,
    revisionCheckpoints,
    freshHandoffToken,
    freshModeActive,
    resolvedFreshPromptText,
    freshPromptUnavailable,
    freshPromptError,
    phase,
    resumePhase,
    draftText,
    draftDirty,
    draftSaveStatus,
    draftSaveError,
    activeStudySeconds,
    activeMinutes,
    timerState,
    isTimerPaused,
    lastSavedAt,
    endedPartiallyAt,
    actionPending,
    pendingActionKind,
    tutorError,
    freshProblemPending,
    exitPanelOpen,
    exitPending,
    exitConfirmed,
    exitError,
    liveAnnouncement,
    sealedAssessmentLocked,
    submissionEvidenceWithdrawn,
    omittedWithdrawnSourceCount,
    pinnedSources,
    acceptedT0Count,
    controlsDisabled,
    freshProblemDisabled,
    nextHintTier,
    updateDraftText,
    flushWorkingState,
    toggleTimerPaused,
    requestExplanation,
    revealNextHint,
    requestRevisionFeedback,
    retryLastTutorAction,
    requestFreshIndependentProblem,
    retryFreshProblemPrompt,
    activateIndependentPrompt,
    returnToGuidedCase,
    openExitPanel,
    closeExitPanel,
    confirmPartialExit,
    refreshContext,
  }
}
