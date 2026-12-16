import {
  computed,
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import {
  MAINTENANCE_DRILL_LIMITS,
  type AudioMilestoneQuotaInput,
  type PublicActiveViewingLesson,
  type PublicMilestoneLecture,
  type PublicOralTeachBackFeedback,
  type PublicOralTeachBackPrompt,
} from '#shared/learn-m4-multimodal-voids'
import {
  MULTIMODAL_DEFAULT_MILESTONE_TITLE,
  MULTIMODAL_DEFAULT_SUBJECT_TITLE,
  MULTIMODAL_DRILL_SUPPRESSED_TITLE,
  MULTIMODAL_PLAYBACK_RATES,
  MULTIMODAL_PROVENANCE_BADGE_META,
  MULTIMODAL_STUDIO_MODES,
  MULTIMODAL_WITHDRAWN_META_COPY,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  applyMaintenanceDrillRating,
  assertCombinedMultimodalStandard20Clean,
  assertMultimodalHeadingBoundaryClean,
  buildSlideGuideFromActiveViewingLesson,
  computeMultimodalStudioFingerprint,
  createHtmlAudioMediaAdapter,
  evaluateSafeAudioQuota,
  extractRawArtifactHeadingPairs,
  formatSpeakerRole,
  formatStudioSeconds,
  normalizeStudioWithdrawnUrlList,
  previewMaintenanceDrillSm2Options,
  projectSafeActiveViewingLesson,
  projectSafeEligibleMaintenanceDrillItems,
  projectSafeMaintenanceDrillDeck,
  projectSafeMilestoneLecture,
  projectSafeOralTeachBackFeedback,
  projectSafeOralTeachBackPrompt,
  projectSafeSlideGuide,
  resolveActiveAudioChapter,
  resolveActiveTranscriptSegmentIndex,
  resolveAudioChapters,
  resolveLectureDurationSeconds,
  toggleSlideTextFallbackState,
  validateSecondaryStudioText,
  type MultimodalAudioChapter,
  type MultimodalAudioChapterInput,
  type MultimodalAudioMediaAdapter,
  type MultimodalAudioQuotaView,
  type MultimodalDrillDeckItem,
  type MultimodalDrillRatedEvent,
  type MultimodalPlaybackRate,
  type MultimodalProvenanceBadgeMeta,
  type MultimodalSm2RatingId,
  type MultimodalSm2RatingOption,
  type MultimodalStudioLifecycle,
  type MultimodalStudioMode,
  type MultimodalUnavailableReason,
  type PublicMultimodalDrillDeck,
  type PublicMultimodalSlideGuide,
} from '~/utils/learn-m4-multimodal-ui'

export type MultimodalDrillRatingConfirmResult =
  | { readonly ok: true, readonly summaryNote?: string }
  | { readonly ok: false, readonly reason: string, readonly message?: string, readonly retryable?: boolean }

export interface UseLearnM4MultimodalStudioOptions {
  readonly enabled: MaybeRefOrGetter<boolean>
  readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly audioLecture?: MaybeRefOrGetter<unknown>
  readonly audioChapters?: MaybeRefOrGetter<readonly MultimodalAudioChapterInput[] | null | undefined>
  readonly slideGuide?: MaybeRefOrGetter<unknown>
  readonly activeViewingLesson?: MaybeRefOrGetter<unknown>
  readonly drillItems?: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  readonly liveEligibleDrillItems?: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  readonly oralTeachBackPrompt?: MaybeRefOrGetter<unknown>
  readonly oralTeachBackFeedback?: MaybeRefOrGetter<unknown>
  readonly quotaInput?: MaybeRefOrGetter<AudioMilestoneQuotaInput | null | undefined>
  readonly withdrawnCanonicalUrls?: MaybeRefOrGetter<ReadonlySet<string> | ReadonlyArray<string> | null | undefined>
  readonly subjectTitle?: MaybeRefOrGetter<string | null | undefined>
  readonly milestoneTitle?: MaybeRefOrGetter<string | null | undefined>
  readonly initialMode?: MultimodalStudioMode
  readonly nowMs?: MaybeRefOrGetter<number | undefined>
  readonly playbackTickMs?: number
  readonly mediaAdapter?: MultimodalAudioMediaAdapter | null
  readonly confirmDrillRating?: (event: MultimodalDrillRatedEvent) => Promise<MultimodalDrillRatingConfirmResult>
  readonly onModeChange?: (mode: MultimodalStudioMode) => void
  readonly onDrillRated?: (event: MultimodalDrillRatedEvent) => void
}

interface ModeSuppressionRecord {
  readonly suppressed: boolean
  readonly withdrawnSourceCount: number
  readonly title: string | null
  readonly notice: string | null
}

const EMPTY_SUPPRESSION: ModeSuppressionRecord = Object.freeze({
  suppressed: false,
  withdrawnSourceCount: 0,
  title: null,
  notice: null,
})

const DEFAULT_FALLBACK_NOW_MS = 1_765_800_000_000

function isValidMode(value: unknown): value is MultimodalStudioMode {
  return typeof value === 'string' && (MULTIMODAL_STUDIO_MODES as readonly string[]).includes(value)
}

function isValidPlaybackRate(value: number): value is MultimodalPlaybackRate {
  return (MULTIMODAL_PLAYBACK_RATES as readonly number[]).includes(value)
}

const CAPACITY_OR_SCHEDULE_EXCLUSION_REASONS = new Set<string>([
  'duration_cap_exceeded',
  'card_cap_exceeded',
  'not_yet_due',
])

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const value of left) {
    if (!right.has(value)) return false
  }
  return true
}

function buildDrillDeckStructuralFingerprintInput(deck: PublicMultimodalDrillDeck) {
  const nonCapacityExcludedReasons = deck.excludedReasons.filter(
    entry => !CAPACITY_OR_SCHEDULE_EXCLUSION_REASONS.has(entry.reason),
  )
  return {
    contractVersion: deck.contractVersion,
    awardsMastery: deck.awardsMastery,
    totalEstimatedSeconds: deck.totalEstimatedSeconds,
    excludedReasons: nonCapacityExcludedReasons,
    withdrawnExcludedCount: deck.withdrawnExcludedCount,
    ineligibleRungExcludedCount: deck.ineligibleRungExcludedCount,
    // Ordered stable card identity, substantive content, and withdrawal/availability state only.
    // Excludes SM-2 schedule/progress fields (`dueAtMs`, `isOverdue`, `stabilityDays`,
    // `easeFactor`, `repetitions`, `intervalDays`), capacity-only exclusions, and
    // `deck.evaluatedAtMs` so ordinary SM-2 refreshes (including capacity-limited queue
    // rotation within an unchanged live eligible pool) preserve confirmed `cardIndex`,
    // `drillComplete`, and `ratedCards`, while withdrawal, suppression, addition, removal,
    // substantive content edits, or explicit `restartDrill()` reset and adopt the fresh queue.
    cards: deck.cards.map(item => ({
      conceptLabel: item.conceptLabel,
      explanation: item.explanation,
      card: {
        contractVersion: item.card.contractVersion,
        mode: item.card.mode,
        cardId: item.card.cardId,
        conceptId: item.card.conceptId,
        masteryRung: item.card.masteryRung,
        prompt: item.card.prompt,
        estimatedSeconds: item.card.estimatedSeconds,
        provenanceTier: item.card.provenanceTier,
        provenanceLabel: item.card.provenanceLabel,
        rightsDependent: item.card.rightsDependent,
        awardsMastery: item.card.awardsMastery,
        availability: item.card.availability,
        withdrawnSourceCount: item.card.withdrawnSourceCount,
        suppressionNotice: item.card.suppressionNotice,
        sourceDependencies: item.card.sourceDependencies,
      },
    })),
  }
}

function applyActiveDrillCardOrder(
  freshDeck: PublicMultimodalDrillDeck,
  activeOrder: readonly string[] | null,
  liveEligibleByCardId: ReadonlyMap<string, MultimodalDrillDeckItem>,
  previousEligibleCardIds: ReadonlySet<string>,
  currentEligibleCardIds: ReadonlySet<string>,
): { readonly deck: PublicMultimodalDrillDeck, readonly preserved: boolean } {
  if (!activeOrder || activeOrder.length === 0 || activeOrder.length > MAINTENANCE_DRILL_LIMITS.defaultMaxCards) {
    return { deck: freshDeck, preserved: false }
  }
  const freshByCardId = new Map<string, MultimodalDrillDeckItem>()
  for (const item of freshDeck.cards) {
    if (freshByCardId.has(item.card.cardId)) {
      return { deck: freshDeck, preserved: false }
    }
    freshByCardId.set(item.card.cardId, item)
  }

  // Never retain any card explicitly excluded for withdrawal, suppression, ineligibility, or unavailability.
  const nonCapacityExcludedIds = new Set(
    freshDeck.excludedReasons
      .filter(entry => !CAPACITY_OR_SCHEDULE_EXCLUSION_REASONS.has(entry.reason))
      .map(entry => entry.cardId),
  )
  for (const cardId of activeOrder) {
    if (nonCapacityExcludedIds.has(cardId)) {
      return { deck: freshDeck, preserved: false }
    }
  }

  // Case 1: Exact same selected card set (e.g., 2-card SM-2 dueAtMs re-sort)
  const sameSelectedCardSet = freshDeck.cards.length === activeOrder.length
    && activeOrder.every(cardId => freshByCardId.has(cardId))

  // Case 2: Capacity-limited SM-2 queue rotation within an unchanged live eligible pool
  // (e.g., 3 eligible 120s cards under 300s limit rotating [A, B] -> [B, C] after rating A,
  // while A and B are both still live, eligible, and non-withdrawn in `liveEligibleByCardId`).
  const sameLiveEligiblePool = previousEligibleCardIds.size > 0
    && sameStringSet(currentEligibleCardIds, previousEligibleCardIds)
    && activeOrder.every(cardId => liveEligibleByCardId.has(cardId))

  if (!sameSelectedCardSet && !sameLiveEligiblePool) {
    return { deck: freshDeck, preserved: false }
  }

  const orderedCards: MultimodalDrillDeckItem[] = []
  const seen = new Set<string>()
  for (const cardId of activeOrder) {
    if (seen.has(cardId)) {
      return { deck: freshDeck, preserved: false }
    }
    const match = freshByCardId.get(cardId) ?? liveEligibleByCardId.get(cardId)
    if (!match || match.card.availability !== 'available' || match.card.prompt === null) {
      return { deck: freshDeck, preserved: false }
    }
    seen.add(cardId)
    orderedCards.push(match)
  }

  return {
    deck: {
      ...freshDeck,
      cards: orderedCards,
      totalEstimatedSeconds: orderedCards.reduce((sum, item) => sum + item.card.estimatedSeconds, 0),
    },
    preserved: true,
  }
}

export function useLearnM4MultimodalStudio(options: UseLearnM4MultimodalStudioOptions) {
  const controllerEpoch = ref(0)
  const templateFingerprint = ref<string>('')
  const lifecycle = ref<MultimodalStudioLifecycle>('disabled')
  const activeMode = ref<MultimodalStudioMode>(
    isValidMode(options.initialMode) ? options.initialMode : 'audio',
  )

  const unavailableReason = ref<MultimodalUnavailableReason | null>(null)
  const unavailableMessage = ref<string | null>(null)

  const suppressionTitle = ref<string | null>(null)
  const suppressionNotice = ref<string | null>(null)
  const suppressionMeta = ref<string | null>(null)
  const withdrawnSourceCount = ref(0)

  const safeSubjectTitle = ref<string>(MULTIMODAL_DEFAULT_SUBJECT_TITLE)
  const safeMilestoneTitle = ref<string>(MULTIMODAL_DEFAULT_MILESTONE_TITLE)
  const liveAnnouncement = ref('')

  // Projected safe artifacts (never store raw unvalidated or withdrawn content)
  const projectedLecture = shallowRef<PublicMilestoneLecture | null>(null)
  const resolvedAudioChapters = shallowRef<readonly MultimodalAudioChapter[]>([])
  const projectedActiveViewing = shallowRef<PublicActiveViewingLesson | null>(null)
  const projectedSlideGuide = shallowRef<PublicMultimodalSlideGuide | null>(null)
  const projectedDrillDeck = shallowRef<PublicMultimodalDrillDeck | null>(null)
  const projectedOralPrompt = shallowRef<PublicOralTeachBackPrompt | null>(null)
  const projectedOralFeedback = shallowRef<PublicOralTeachBackFeedback | null>(null)
  const oralTeachBackSuppressed = ref(false)

  // Quota state (server-confirmed via evaluateAudioMilestoneQuota)
  const quotaView = shallowRef<MultimodalAudioQuotaView>(evaluateSafeAudioQuota(null, true, null))

  // Audio brief interactive state
  const isPlaying = ref(false)
  const currentSeconds = ref(0)
  const playbackRate = ref<MultimodalPlaybackRate>(1)
  const highlightedCitation = ref<number | null>(null)
  const citationsOpen = ref(false)

  // Slide guide interactive state
  const slideIndex = ref(0)
  const textFallbackOnly = ref(false)

  // Maintenance drill interactive state
  const cardIndex = ref(0)
  const cardRevealed = ref(false)
  const ratedCards = ref<Record<string, MultimodalDrillRatedEvent>>({})
  const lastRatingNote = ref('')
  const drillSubmitting = ref(false)
  const pendingDrillRating = ref<MultimodalSm2RatingId | null>(null)
  const drillRatingError = ref<string | null>(null)
  const drillRatingRetryable = ref(false)
  let drillRatingGeneration = 0

  let boundAudioElement: HTMLAudioElement | null = null
  let boundElementAdapter: MultimodalAudioMediaAdapter | null = null
  let lastSyncedAudioSrc: string | null = null
  let lastAppliedModeFingerprints: Record<MultimodalStudioMode, string> = {
    audio: '',
    slides: '',
    drill: '',
  }
  let lastEnabled = false
  let lastLifecycle: MultimodalStudioLifecycle = 'disabled'
  let lastRatedCardId: string | null = null
  let lastKnownDrillCardIds = new Set<string>()
  let lastEligibleDrillCardIds = new Set<string>()
  let activeDrillCardOrder: string[] | null = null

  function getActiveMediaAdapter(): MultimodalAudioMediaAdapter | null {
    return options.mediaAdapter ?? boundElementAdapter
  }

  function resolveAuthorizedAudioUrl(): string | null {
    if (
      lifecycle.value !== 'ready'
      || activeMode.value !== 'audio'
      || !quotaView.value.canPlayAudio
      || !projectedLecture.value
      || projectedLecture.value.availability !== 'available'
    ) {
      return null
    }
    return projectedLecture.value.audioUrl ?? null
  }

  function teardownMediaAdapter(
    adapter: MultimodalAudioMediaAdapter,
    clearSrc: boolean,
    wasPlaying: boolean,
  ): void {
    const hasActiveSrc = lastSyncedAudioSrc !== null || adapter.getSrc() !== null
    if (clearSrc) {
      if (wasPlaying || hasActiveSrc) {
        try {
          adapter.pause()
        }
        catch {
          // Fail-closed: never throw during media teardown
        }
        try {
          adapter.setSrc(null)
        }
        catch {
          // Ignore DOM cleanup errors
        }
        try {
          adapter.load()
        }
        catch {
          // Ignore media reload errors
        }
      }
      return
    }
    if (wasPlaying || hasActiveSrc) {
      try {
        adapter.pause()
      }
      catch {
        // Fail-closed: never throw during media pause
      }
    }
  }

  function teardownMedia(clearSrc: boolean, wasPlaying: boolean): void {
    const adapters: MultimodalAudioMediaAdapter[] = []
    if (options.mediaAdapter) adapters.push(options.mediaAdapter)
    if (boundElementAdapter && boundElementAdapter !== options.mediaAdapter) {
      adapters.push(boundElementAdapter)
    }
    for (const adapter of adapters) {
      teardownMediaAdapter(adapter, clearSrc, wasPlaying)
    }
    if (clearSrc) {
      lastSyncedAudioSrc = null
    }
  }

  function syncAuthorizedMediaSource(): void {
    const nextSrc = resolveAuthorizedAudioUrl()
    if (!nextSrc) {
      teardownMedia(true, isPlaying.value)
      return
    }
    const adapter = getActiveMediaAdapter()
    if (!adapter) return
    if (lastSyncedAudioSrc !== nextSrc || adapter.getSrc() !== nextSrc) {
      try {
        adapter.setSrc(nextSrc)
      }
      catch {
        // Ignore DOM src sync errors
      }
      lastSyncedAudioSrc = nextSrc
    }
    adapter.setPlaybackRate(playbackRate.value)
  }

  function stopPlayback(stopOptions?: { readonly clearSrc?: boolean }): void {
    const wasPlaying = isPlaying.value
    isPlaying.value = false
    teardownMedia(stopOptions?.clearSrc === true, wasPlaying)
  }

  function bindAudioElement(el: HTMLAudioElement | null): void {
    if (el === null) {
      if (boundElementAdapter) {
        teardownMediaAdapter(boundElementAdapter, true, isPlaying.value)
      }
      boundAudioElement = null
      boundElementAdapter = null
      if (!options.mediaAdapter) {
        lastSyncedAudioSrc = null
      }
      return
    }

    if (boundAudioElement && boundAudioElement !== el && boundElementAdapter) {
      teardownMediaAdapter(boundElementAdapter, true, isPlaying.value)
    }
    boundAudioElement = el
    boundElementAdapter = createHtmlAudioMediaAdapter(el)
    syncAuthorizedMediaSource()
    const nextSrc = resolveAuthorizedAudioUrl()
    if (nextSrc && currentSeconds.value > 0) {
      boundElementAdapter.setCurrentTime(currentSeconds.value)
    }
  }

  function resetAudioInteractiveState(): void {
    stopPlayback({ clearSrc: true })
    currentSeconds.value = 0
    playbackRate.value = 1
    highlightedCitation.value = null
    citationsOpen.value = false
  }

  function resetSlidesInteractiveState(): void {
    slideIndex.value = 0
    textFallbackOnly.value = false
    highlightedCitation.value = null
    citationsOpen.value = false
  }

  function resetDrillInteractiveState(): void {
    drillRatingGeneration += 1
    cardIndex.value = 0
    cardRevealed.value = false
    ratedCards.value = {}
    lastRatingNote.value = ''
    drillSubmitting.value = false
    pendingDrillRating.value = null
    drillRatingError.value = null
    drillRatingRetryable.value = false
    lastRatedCardId = null
    lastKnownDrillCardIds = new Set()
    lastEligibleDrillCardIds = new Set()
    activeDrillCardOrder = null
  }

  function wipeAllClientState(): void {
    resetAudioInteractiveState()
    resetSlidesInteractiveState()
    resetDrillInteractiveState()
    projectedLecture.value = null
    resolvedAudioChapters.value = []
    projectedActiveViewing.value = null
    projectedSlideGuide.value = null
    projectedDrillDeck.value = null
    projectedOralPrompt.value = null
    projectedOralFeedback.value = null
    oralTeachBackSuppressed.value = false
    suppressionTitle.value = null
    suppressionNotice.value = null
    suppressionMeta.value = null
    withdrawnSourceCount.value = 0
    unavailableReason.value = null
    unavailableMessage.value = null
    liveAnnouncement.value = ''
    templateFingerprint.value = ''
    lastAppliedModeFingerprints = { audio: '', slides: '', drill: '' }
  }

  function failClosedUnavailable(reason: MultimodalUnavailableReason, message: string): void {
    if (lastLifecycle !== 'unavailable' || templateFingerprint.value !== '' || projectedLecture.value !== null || projectedSlideGuide.value !== null || projectedDrillDeck.value !== null) {
      controllerEpoch.value += 1
    }
    wipeAllClientState()
    safeSubjectTitle.value = MULTIMODAL_DEFAULT_SUBJECT_TITLE
    safeMilestoneTitle.value = MULTIMODAL_DEFAULT_MILESTONE_TITLE
    lifecycle.value = 'unavailable'
    unavailableReason.value = reason
    unavailableMessage.value = message
    lastLifecycle = 'unavailable'
  }

  function resolveNowMs(): number {
    const provided = options.nowMs ? toValue(options.nowMs) : undefined
    if (typeof provided === 'number' && Number.isSafeInteger(provided) && provided >= 0) {
      return provided
    }
    return DEFAULT_FALLBACK_NOW_MS
  }

  function syncControllerState(): void {
    const enabled = Boolean(toValue(options.enabled))
    const checkingAccess = Boolean(toValue(options.checkingAccess))
    const rawAudioLecture = options.audioLecture ? toValue(options.audioLecture) : undefined
    const rawAudioChapters = options.audioChapters ? toValue(options.audioChapters) : undefined
    const rawSlideGuide = options.slideGuide ? toValue(options.slideGuide) : undefined
    const rawActiveViewing = options.activeViewingLesson ? toValue(options.activeViewingLesson) : undefined
    const rawDrillItems = options.drillItems ? toValue(options.drillItems) : undefined
    const rawLiveEligibleDrillItems = options.liveEligibleDrillItems ? toValue(options.liveEligibleDrillItems) : undefined
    const rawOralPrompt = options.oralTeachBackPrompt ? toValue(options.oralTeachBackPrompt) : undefined
    const rawOralFeedback = options.oralTeachBackFeedback ? toValue(options.oralTeachBackFeedback) : undefined
    const rawQuotaInput = options.quotaInput ? toValue(options.quotaInput) : undefined
    const rawWithdrawn = options.withdrawnCanonicalUrls ? toValue(options.withdrawnCanonicalUrls) : undefined
    const rawSubject = options.subjectTitle ? toValue(options.subjectTitle) : undefined
    const rawMilestone = options.milestoneTitle ? toValue(options.milestoneTitle) : undefined

    // 1. Highest precedence: enabled === false wipes all hydrated state synchronously
    if (!enabled) {
      const wasActive = lastEnabled
        || projectedLecture.value !== null
        || projectedSlideGuide.value !== null
        || projectedDrillDeck.value !== null
      if (wasActive || controllerEpoch.value === 0) {
        controllerEpoch.value += 1
      }
      wipeAllClientState()
      safeSubjectTitle.value = MULTIMODAL_DEFAULT_SUBJECT_TITLE
      safeMilestoneTitle.value = MULTIMODAL_DEFAULT_MILESTONE_TITLE
      quotaView.value = evaluateSafeAudioQuota(null, true, null)
      lifecycle.value = 'disabled'
      lastEnabled = false
      lastLifecycle = 'disabled'
      return
    }

    lastEnabled = true

    // 2. Validate secondary heading text & combined #20 heading boundary BEFORE withdrawal suppression
    const subjectCheck = validateSecondaryStudioText(rawSubject, MULTIMODAL_DEFAULT_SUBJECT_TITLE)
    const milestoneCheck = validateSecondaryStudioText(rawMilestone, MULTIMODAL_DEFAULT_MILESTONE_TITLE)
    if (!subjectCheck.ok || !milestoneCheck.ok) {
      failClosedUnavailable(
        'disclosure_rejected',
        'This Multimodal Studio surface could not be verified for safe display and has been withheld.',
      )
      return
    }

    const rawArtifactsForHeadingCheck: unknown[] = [
      rawAudioLecture,
      rawSlideGuide,
      rawActiveViewing,
      rawOralPrompt,
      rawOralFeedback,
      ...(Array.isArray(rawDrillItems) ? rawDrillItems : []),
      ...(Array.isArray(rawLiveEligibleDrillItems) ? rawLiveEligibleDrillItems : []),
    ]

    try {
      assertMultimodalHeadingBoundaryClean(
        subjectCheck.text,
        milestoneCheck.text,
        rawArtifactsForHeadingCheck,
      )
      if (rawAudioChapters && rawAudioChapters.length > 0) {
        assertCombinedMultimodalStandard20Clean(rawAudioChapters, 'Audio brief chapters')
        const lectureAnchor = extractRawArtifactHeadingPairs(rawAudioLecture).slice(0, 2)
        const chapterTitles: string[] = []
        for (const chapter of rawAudioChapters) {
          if (chapter && typeof chapter.title === 'string' && chapter.title.trim().length > 0) {
            const trimmedTitle = chapter.title.trim()
            chapterTitles.push(trimmedTitle)
            assertCombinedMultimodalStandard20Clean(
              [subjectCheck.text, milestoneCheck.text, ...lectureAnchor, trimmedTitle],
              'Audio brief chapter headings boundary',
            )
          }
        }
        if (chapterTitles.length > 1) {
          if (chapterTitles.length <= 10) {
            assertCombinedMultimodalStandard20Clean(
              [subjectCheck.text, milestoneCheck.text, ...chapterTitles],
              'Audio brief chapter headings boundary',
            )
          }
          else {
            for (let i = 0; i < chapterTitles.length - 1; i++) {
              assertCombinedMultimodalStandard20Clean(
                [subjectCheck.text, milestoneCheck.text, chapterTitles[i]!, chapterTitles[i + 1]!],
                'Audio brief chapter headings boundary',
              )
            }
          }
        }
      }
    }
    catch {
      failClosedUnavailable(
        'disclosure_rejected',
        'This Multimodal Studio surface could not be verified for safe display and has been withheld.',
      )
      return
    }

    safeSubjectTitle.value = subjectCheck.text
    safeMilestoneTitle.value = milestoneCheck.text

    // 3. Project every provided artifact fail-closed against live canonical withdrawals
    const lectureResult = projectSafeMilestoneLecture(rawAudioLecture, rawWithdrawn)
    const activeViewingResult = projectSafeActiveViewingLesson(rawActiveViewing, rawWithdrawn)
    const rawSlideGuideResult = projectSafeSlideGuide(rawSlideGuide, rawWithdrawn)
    const drillResult = projectSafeMaintenanceDrillDeck(rawDrillItems, {
      nowMs: resolveNowMs(),
      withdrawnCanonicalUrls: rawWithdrawn,
    })
    const eligiblePoolSource = options.liveEligibleDrillItems !== undefined
      ? rawLiveEligibleDrillItems
      : rawDrillItems
    const eligiblePoolResult = projectSafeEligibleMaintenanceDrillItems(eligiblePoolSource, {
      nowMs: resolveNowMs(),
      withdrawnCanonicalUrls: rawWithdrawn,
    })
    if (eligiblePoolResult.status === 'disclosure_rejected') {
      failClosedUnavailable('disclosure_rejected', eligiblePoolResult.message)
      return
    }
    const oralPromptResult = projectSafeOralTeachBackPrompt(rawOralPrompt, rawWithdrawn)
    const oralFeedbackResult = projectSafeOralTeachBackFeedback(rawOralFeedback, rawWithdrawn)

    // Any Learn Standard #20 disclosure rejection in ANY supplied artifact fails closed immediately
    const allResults = [
      lectureResult,
      activeViewingResult,
      rawSlideGuideResult,
      drillResult,
      oralPromptResult,
      oralFeedbackResult,
    ]
    const disclosureFailure = allResults.find(
      res => res.status === 'rejected' && res.unavailableReason === 'disclosure_rejected',
    )
    if (disclosureFailure) {
      failClosedUnavailable(
        'disclosure_rejected',
        disclosureFailure.message ?? 'This Multimodal Studio surface could not be verified for safe display and has been withheld.',
      )
      return
    }

    // Resolve combined Slide Guide result (explicit slideGuide OR activeViewingLesson projection)
    let effectiveSlideGuideResult = rawSlideGuideResult
    if (activeViewingResult.status === 'rejected') {
      effectiveSlideGuideResult = {
        status: 'rejected',
        data: null,
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: activeViewingResult.unavailableReason,
        message: activeViewingResult.message,
      }
    }
    else if (activeViewingResult.status === 'suppressed') {
      effectiveSlideGuideResult = {
        status: 'suppressed',
        data: null,
        withdrawnSourceCount: Math.max(
          activeViewingResult.withdrawnSourceCount,
          rawSlideGuideResult.withdrawnSourceCount,
        ),
        suppressionTitle: MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
        suppressionNotice: MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
        unavailableReason: null,
        message: null,
      }
    }
    else if (rawSlideGuideResult.status === 'empty' && activeViewingResult.status === 'ready' && activeViewingResult.data) {
      effectiveSlideGuideResult = {
        status: 'ready',
        data: buildSlideGuideFromActiveViewingLesson(activeViewingResult.data),
        withdrawnSourceCount: 0,
        suppressionTitle: null,
        suppressionNotice: null,
        unavailableReason: null,
        message: null,
      }
    }

    // Check malformed envelope on the currently active artifact (fail closed)
    const activeRejection = activeMode.value === 'audio'
      ? (lectureResult.status === 'rejected' ? lectureResult : null)
      : activeMode.value === 'slides'
        ? (effectiveSlideGuideResult.status === 'rejected' ? effectiveSlideGuideResult : null)
        : (drillResult.status === 'rejected' ? drillResult : null)

    if (activeRejection) {
      failClosedUnavailable(
        activeRejection.unavailableReason ?? 'invalid_envelope',
        activeRejection.message ?? 'This Multimodal Studio artifact could not be validated and has been withheld.',
      )
      return
    }

    // 4. Commit ONLY clean available projections; wipe suppressed/empty slots synchronously
    projectedLecture.value = lectureResult.status === 'ready' ? lectureResult.data : null
    resolvedAudioChapters.value = lectureResult.status === 'ready' && lectureResult.data
      ? resolveAudioChapters(lectureResult.data, rawAudioChapters)
      : []
    projectedActiveViewing.value = activeViewingResult.status === 'ready' ? activeViewingResult.data : null
    projectedSlideGuide.value = effectiveSlideGuideResult.status === 'ready' ? effectiveSlideGuideResult.data : null
    const freshDrillDeck = drillResult.status === 'ready' ? drillResult.data : null
    const liveEligibleByCardId = new Map<string, MultimodalDrillDeckItem>()
    if (eligiblePoolResult.status === 'ok') {
      for (const [cardId, item] of eligiblePoolResult.itemsByCardId) {
        liveEligibleByCardId.set(cardId, item)
      }
    }
    if (freshDrillDeck) {
      for (const item of freshDrillDeck.cards) {
        liveEligibleByCardId.set(item.card.cardId, item)
      }
    }
    const currentEligibleCardIds = new Set(liveEligibleByCardId.keys())
    const drillOrderResolution = freshDrillDeck
      ? applyActiveDrillCardOrder(
          freshDrillDeck,
          activeDrillCardOrder,
          liveEligibleByCardId,
          lastEligibleDrillCardIds,
          currentEligibleCardIds,
        )
      : null
    if (freshDrillDeck && drillOrderResolution && !drillOrderResolution.preserved) {
      activeDrillCardOrder = freshDrillDeck.cards.map(item => item.card.cardId)
    }
    if (freshDrillDeck) {
      lastEligibleDrillCardIds = currentEligibleCardIds
    }
    projectedDrillDeck.value = drillOrderResolution ? drillOrderResolution.deck : null
    projectedOralPrompt.value = oralPromptResult.status === 'ready' ? oralPromptResult.data : null
    projectedOralFeedback.value = oralFeedbackResult.status === 'ready' ? oralFeedbackResult.data : null
    oralTeachBackSuppressed.value = oralPromptResult.status === 'suppressed' || oralFeedbackResult.status === 'suppressed'

    // Wipe per-mode interactive state whenever that artifact is suppressed or empty
    if (lectureResult.status !== 'ready') {
      resetAudioInteractiveState()
      lastAppliedModeFingerprints.audio = ''
    }
    if (effectiveSlideGuideResult.status !== 'ready') {
      resetSlidesInteractiveState()
      lastAppliedModeFingerprints.slides = ''
    }
    if (drillResult.status !== 'ready') {
      resetDrillInteractiveState()
      lastAppliedModeFingerprints.drill = ''
    }
    else if (projectedDrillDeck.value) {
      // Synchronously prune any previously known or rated card omitted from the live projected drill deck
      // (e.g., partial mid-session withdrawal while another mode is active or suppressed).
      const availableCardIds = new Set(projectedDrillDeck.value.cards.map(item => item.card.cardId))
      let anyDeckCardRemoved = false
      for (const prevCardId of lastKnownDrillCardIds) {
        if (!availableCardIds.has(prevCardId)) {
          anyDeckCardRemoved = true
          break
        }
      }
      lastKnownDrillCardIds = availableCardIds

      let prunedAny = false
      const currentRatedEntries = Object.entries(ratedCards.value)
      if (currentRatedEntries.length > 0) {
        const retained: Record<string, MultimodalDrillRatedEvent> = {}
        for (const [cardId, event] of currentRatedEntries) {
          if (availableCardIds.has(cardId)) {
            retained[cardId] = event
          }
          else {
            prunedAny = true
          }
        }
        if (prunedAny) {
          ratedCards.value = retained
        }
      }

      const lastRatedWithdrawn = lastRatedCardId !== null && !availableCardIds.has(lastRatedCardId)
      if (prunedAny || anyDeckCardRemoved || lastRatedWithdrawn) {
        drillRatingGeneration += 1
        drillSubmitting.value = false
        pendingDrillRating.value = null
        drillRatingError.value = null
        drillRatingRetryable.value = false
        lastRatingNote.value = ''
        liveAnnouncement.value = ''
        cardRevealed.value = false
        if (cardIndex.value >= projectedDrillDeck.value.cards.length) {
          cardIndex.value = 0
        }
        if (lastRatedWithdrawn) {
          lastRatedCardId = null
        }
      }
    }

    // 5. Evaluate Studio audio quota view bound strictly to actual projected lecture duration
    quotaView.value = evaluateSafeAudioQuota(rawQuotaInput, checkingAccess, projectedLecture.value)
    if (!quotaView.value.canPlayAudio) {
      stopPlayback({ clearSrc: true })
    }

    // 6. Resolve active mode suppression, empty, pending_access, or ready state
    const modeSuppression: ModeSuppressionRecord = activeMode.value === 'audio'
      ? (lectureResult.status === 'suppressed'
          ? {
              suppressed: true,
              withdrawnSourceCount: Math.max(1, lectureResult.withdrawnSourceCount),
              title: lectureResult.suppressionTitle ?? MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture,
              notice: lectureResult.suppressionNotice ?? MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture,
            }
          : EMPTY_SUPPRESSION)
      : activeMode.value === 'slides'
        ? (effectiveSlideGuideResult.status === 'suppressed'
            ? {
                suppressed: true,
                withdrawnSourceCount: Math.max(1, effectiveSlideGuideResult.withdrawnSourceCount),
                title: effectiveSlideGuideResult.suppressionTitle ?? MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video,
                notice: effectiveSlideGuideResult.suppressionNotice ?? MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video,
              }
            : EMPTY_SUPPRESSION)
        : (drillResult.status === 'suppressed'
            ? {
                suppressed: true,
                withdrawnSourceCount: Math.max(1, drillResult.withdrawnSourceCount),
                title: drillResult.suppressionTitle ?? MULTIMODAL_DRILL_SUPPRESSED_TITLE,
                notice: drillResult.suppressionNotice ?? MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.maintenance_drill,
              }
            : EMPTY_SUPPRESSION)

    if (modeSuppression.suppressed) {
      const transitioning = lastLifecycle !== 'suppressed' || templateFingerprint.value !== ''
      if (transitioning) {
        controllerEpoch.value += 1
      }
      stopPlayback({ clearSrc: true })
      // Synchronously clear opaque fingerprint and liveAnnouncement so zero stale source text persists
      templateFingerprint.value = ''
      liveAnnouncement.value = ''
      lastRatingNote.value = ''
      highlightedCitation.value = null
      citationsOpen.value = false
      suppressionTitle.value = modeSuppression.title
      suppressionNotice.value = modeSuppression.notice
      suppressionMeta.value = MULTIMODAL_WITHDRAWN_META_COPY[activeMode.value]
      withdrawnSourceCount.value = modeSuppression.withdrawnSourceCount
      unavailableReason.value = null
      unavailableMessage.value = null
      lifecycle.value = 'suppressed'
      lastLifecycle = 'suppressed'
      return
    }

    suppressionTitle.value = null
    suppressionNotice.value = null
    suppressionMeta.value = null
    withdrawnSourceCount.value = 0
    unavailableReason.value = null
    unavailableMessage.value = null

    const activeDataAvailable = activeMode.value === 'audio'
      ? projectedLecture.value !== null
      : activeMode.value === 'slides'
        ? (projectedSlideGuide.value !== null && projectedSlideGuide.value.slides.length > 0)
        : (projectedDrillDeck.value !== null && projectedDrillDeck.value.cards.length > 0)

    if (!activeDataAvailable) {
      const nextState: MultimodalStudioLifecycle = checkingAccess ? 'pending_access' : 'empty'
      if (lastLifecycle !== nextState || templateFingerprint.value !== '') {
        controllerEpoch.value += 1
      }
      stopPlayback({ clearSrc: true })
      templateFingerprint.value = ''
      liveAnnouncement.value = ''
      lifecycle.value = nextState
      lastLifecycle = nextState
      return
    }

    // 7. Compute fixed 128-bit opaque fingerprint over SAFE projected active artifact only
    let nextActiveFingerprint = activeMode.value === 'audio'
      ? computeMultimodalStudioFingerprint({
          mode: 'audio',
          lecture: projectedLecture.value,
          chapters: resolvedAudioChapters.value,
          oralPrompt: projectedOralPrompt.value,
          oralFeedback: projectedOralFeedback.value,
        })
      : activeMode.value === 'slides'
        ? computeMultimodalStudioFingerprint({
            mode: 'slides',
            guide: projectedSlideGuide.value,
          })
        : computeMultimodalStudioFingerprint({
            mode: 'drill',
            deck: projectedDrillDeck.value
              ? buildDrillDeckStructuralFingerprintInput(projectedDrillDeck.value)
              : null,
          })

    const prevModeFp = lastAppliedModeFingerprints[activeMode.value]
    if (nextActiveFingerprint !== prevModeFp) {
      controllerEpoch.value += 1
      liveAnnouncement.value = ''
      if (activeMode.value === 'audio') {
        resetAudioInteractiveState()
      }
      else if (activeMode.value === 'slides') {
        resetSlidesInteractiveState()
      }
      else {
        resetDrillInteractiveState()
        if (freshDrillDeck) {
          projectedDrillDeck.value = freshDrillDeck
          activeDrillCardOrder = freshDrillDeck.cards.map(item => item.card.cardId)
          lastKnownDrillCardIds = new Set(activeDrillCardOrder)
          lastEligibleDrillCardIds = currentEligibleCardIds
          if (drillOrderResolution?.preserved) {
            nextActiveFingerprint = computeMultimodalStudioFingerprint({
              mode: 'drill',
              deck: buildDrillDeckStructuralFingerprintInput(freshDrillDeck),
            })
          }
        }
      }
      lastAppliedModeFingerprints[activeMode.value] = nextActiveFingerprint
    }

    templateFingerprint.value = nextActiveFingerprint

    if (checkingAccess) {
      stopPlayback({ clearSrc: true })
      lifecycle.value = 'pending_access'
      lastLifecycle = 'pending_access'
      return
    }

    lifecycle.value = 'ready'
    lastLifecycle = 'ready'
    syncAuthorizedMediaSource()
  }

  // Synchronous watcher using strictly opaque 128-bit fingerprints (`msfp_*`) so
  // Vue's internal watcher dependency cache NEVER retains raw canonical JSON or withdrawn URLs.
  watch(
    [
      () => Boolean(toValue(options.enabled)),
      () => Boolean(toValue(options.checkingAccess)),
      () => activeMode.value,
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.audioLecture ? toValue(options.audioLecture) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.audioChapters ? toValue(options.audioChapters) : undefined
        return !raw || raw.length === 0 ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.slideGuide ? toValue(options.slideGuide) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.activeViewingLesson ? toValue(options.activeViewingLesson) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.drillItems ? toValue(options.drillItems) : undefined
        return !raw || (Array.isArray(raw) && raw.length === 0) ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.liveEligibleDrillItems ? toValue(options.liveEligibleDrillItems) : undefined
        return !raw || (Array.isArray(raw) && raw.length === 0) ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.oralTeachBackPrompt ? toValue(options.oralTeachBackPrompt) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.oralTeachBackFeedback ? toValue(options.oralTeachBackFeedback) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const raw = options.quotaInput ? toValue(options.quotaInput) : undefined
        return raw === null || raw === undefined ? '__empty__' : computeMultimodalStudioFingerprint(raw)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const urls = normalizeStudioWithdrawnUrlList(options.withdrawnCanonicalUrls ? toValue(options.withdrawnCanonicalUrls) : undefined)
        return urls.length === 0 ? '' : computeMultimodalStudioFingerprint(urls)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const subject = options.subjectTitle ? toValue(options.subjectTitle) : undefined
        const milestone = options.milestoneTitle ? toValue(options.milestoneTitle) : undefined
        return computeMultimodalStudioFingerprint([subject ?? '', milestone ?? ''])
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        return String(resolveNowMs())
      },
    ],
    () => {
      syncControllerState()
    },
    { immediate: true, flush: 'sync' },
  )

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopPlayback({ clearSrc: true })
      boundAudioElement = null
      boundElementAdapter = null
    })
  }

  // ---- Derived computed views ----
  const isEnabled = computed(() => lifecycle.value !== 'disabled')
  const controlsDisabled = computed(() => lifecycle.value !== 'ready')
  const audioPlaybackDisabled = computed(() => resolveAuthorizedAudioUrl() === null)
  const authorizedAudioUrl = computed<string | null>(() => resolveAuthorizedAudioUrl())

  const activeProvenanceMeta = computed<MultimodalProvenanceBadgeMeta>(() => {
    if (activeMode.value === 'audio' && projectedLecture.value) {
      return MULTIMODAL_PROVENANCE_BADGE_META[projectedLecture.value.provenanceTier]
    }
    if (activeMode.value === 'slides' && projectedSlideGuide.value) {
      return MULTIMODAL_PROVENANCE_BADGE_META[projectedSlideGuide.value.provenanceTier]
    }
    if (activeMode.value === 'drill' && projectedDrillDeck.value && projectedDrillDeck.value.cards.length > 0) {
      const idx = Math.min(cardIndex.value, projectedDrillDeck.value.cards.length - 1)
      const tier = projectedDrillDeck.value.cards[idx]?.card.provenanceTier ?? 'T2'
      return MULTIMODAL_PROVENANCE_BADGE_META[tier]
    }
    return MULTIMODAL_PROVENANCE_BADGE_META.T2
  })

  const lectureDurationSeconds = computed(() =>
    projectedLecture.value ? resolveLectureDurationSeconds(projectedLecture.value) : 0,
  )

  const activeTranscriptSegmentIndex = computed(() => {
    if (!projectedLecture.value) return -1
    return resolveActiveTranscriptSegmentIndex(projectedLecture.value.transcriptSegments, currentSeconds.value)
  })

  const activeAudioChapter = computed(() =>
    resolveActiveAudioChapter(resolvedAudioChapters.value, currentSeconds.value),
  )

  const activeSlide = computed(() => {
    const guide = projectedSlideGuide.value
    if (!guide || guide.slides.length === 0) return null
    const clampedIdx = Math.max(0, Math.min(guide.slides.length - 1, slideIndex.value))
    return guide.slides[clampedIdx] ?? null
  })

  const totalSlides = computed(() => projectedSlideGuide.value?.slides.length ?? 0)

  const activeDrillItem = computed<MultimodalDrillDeckItem | null>(() => {
    const deck = projectedDrillDeck.value
    if (!deck || cardIndex.value < 0 || cardIndex.value >= deck.cards.length) return null
    return deck.cards[cardIndex.value] ?? null
  })

  const drillTotalCards = computed(() => projectedDrillDeck.value?.cards.length ?? 0)
  const drillComplete = computed(() =>
    projectedDrillDeck.value !== null
    && projectedDrillDeck.value.cards.length > 0
    && cardIndex.value >= projectedDrillDeck.value.cards.length,
  )

  const remainingDrillSeconds = computed(() => {
    const deck = projectedDrillDeck.value
    if (!deck || cardIndex.value >= deck.cards.length) return 0
    let total = 0
    for (let i = cardIndex.value; i < deck.cards.length; i++) {
      total += deck.cards[i]!.card.estimatedSeconds
    }
    return total
  })

  const activeDrillSm2Options = computed<readonly MultimodalSm2RatingOption[]>(() => {
    const item = activeDrillItem.value
    if (!item) return []
    return previewMaintenanceDrillSm2Options(item.card, resolveNowMs())
  })

  // ---- Mode switching ----
  function setMode(nextMode: MultimodalStudioMode): void {
    if (!isEnabled.value || lifecycle.value === 'unavailable') return
    if (!isValidMode(nextMode) || activeMode.value === nextMode) return
    if (nextMode !== 'audio') {
      stopPlayback({ clearSrc: true })
    }
    if (nextMode !== 'drill') {
      drillRatingGeneration += 1
      drillSubmitting.value = false
      pendingDrillRating.value = null
      drillRatingError.value = null
      drillRatingRetryable.value = false
    }
    highlightedCitation.value = null
    citationsOpen.value = false
    liveAnnouncement.value = ''
    activeMode.value = nextMode
    options.onModeChange?.(nextMode)
  }

  // ---- Artifact 1: Audio Brief actions ----
  function startMediaPlayback(): void {
    stopPlayback()
    if (audioPlaybackDisabled.value) return
    const capturedEpoch = controllerEpoch.value
    const src = resolveAuthorizedAudioUrl()
    const adapter = getActiveMediaAdapter()
    if (!src || !adapter) return

    isPlaying.value = true
    liveAnnouncement.value = `Playing audio brief at ${playbackRate.value === 1 ? '1.0' : playbackRate.value}x speed.`

    try {
      adapter.setSrc(src)
      lastSyncedAudioSrc = src
      adapter.setPlaybackRate(playbackRate.value)
      adapter.setCurrentTime(currentSeconds.value)
      const playResult = adapter.play()
      if (playResult && typeof (playResult as Promise<void>).then === 'function') {
        void (playResult as Promise<void>).catch(() => {
          if (
            controllerEpoch.value !== capturedEpoch
            || lifecycle.value !== 'ready'
            || activeMode.value !== 'audio'
            || !isPlaying.value
          ) {
            return
          }
          stopPlayback()
          liveAnnouncement.value = 'Audio playback could not start in this browser. The synced transcript remains ready.'
        })
      }
    }
    catch {
      stopPlayback()
      liveAnnouncement.value = 'Audio playback could not start in this browser. The synced transcript remains ready.'
    }
  }

  function handleMediaTimeUpdate(rawSeconds: number): void {
    if (
      lifecycle.value !== 'ready'
      || activeMode.value !== 'audio'
      || !projectedLecture.value
      || !quotaView.value.canPlayAudio
    ) {
      return
    }
    if (!Number.isFinite(rawSeconds) || rawSeconds < 0) return
    currentSeconds.value = Math.max(0, Math.min(lectureDurationSeconds.value, rawSeconds))
  }

  function handleMediaEnded(): void {
    if (lifecycle.value !== 'ready' || activeMode.value !== 'audio' || !projectedLecture.value) return
    stopPlayback({ clearSrc: false })
    currentSeconds.value = lectureDurationSeconds.value
    liveAnnouncement.value = 'Audio brief playback completed.'
  }

  function handleMediaError(): void {
    if (
      lifecycle.value !== 'ready'
      || activeMode.value !== 'audio'
      || !quotaView.value.canPlayAudio
      || !resolveAuthorizedAudioUrl()
    ) {
      return
    }
    stopPlayback({ clearSrc: false })
    liveAnnouncement.value = 'Audio playback unavailable. The synced transcript remains ready.'
  }

  function togglePlayback(): void {
    if (audioPlaybackDisabled.value) return
    if (isPlaying.value) {
      stopPlayback()
      liveAnnouncement.value = `Paused audio brief at ${formatStudioSeconds(currentSeconds.value)}.`
      return
    }
    if (currentSeconds.value >= lectureDurationSeconds.value) {
      currentSeconds.value = 0
    }
    startMediaPlayback()
  }

  function seekToSeconds(rawSeconds: number, announceCue = false): void {
    if (lifecycle.value !== 'ready' || activeMode.value !== 'audio' || !projectedLecture.value) return
    if (!Number.isFinite(rawSeconds)) return
    const clamped = Math.max(0, Math.min(lectureDurationSeconds.value, Math.round(rawSeconds)))
    currentSeconds.value = clamped
    const adapter = getActiveMediaAdapter()
    if (resolveAuthorizedAudioUrl() && adapter) {
      adapter.setCurrentTime(clamped)
    }
    if (announceCue) {
      const segIdx = resolveActiveTranscriptSegmentIndex(projectedLecture.value.transcriptSegments, clamped)
      const seg = segIdx >= 0 ? projectedLecture.value.transcriptSegments[segIdx] : null
      liveAnnouncement.value = seg
        ? `Jumped to ${formatStudioSeconds(clamped)} · ${formatSpeakerRole(seg.speaker)}.`
        : `Jumped to ${formatStudioSeconds(clamped)}.`
    }
  }

  function skipBackward(): void {
    if (audioPlaybackDisabled.value) return
    seekToSeconds(currentSeconds.value - 15, true)
  }

  function skipForward(): void {
    if (audioPlaybackDisabled.value) return
    seekToSeconds(currentSeconds.value + 15, true)
  }

  function setPlaybackRate(rate: number): void {
    if (audioPlaybackDisabled.value || !isValidPlaybackRate(rate)) return
    playbackRate.value = rate
    liveAnnouncement.value = `Playback speed set to ${rate === 1 ? '1.0' : rate}x.`
    const adapter = getActiveMediaAdapter()
    if (resolveAuthorizedAudioUrl() && adapter) {
      adapter.setPlaybackRate(rate)
    }
  }

  function focusCitation(citationNumber: number): void {
    if (lifecycle.value !== 'ready') return
    if (!Number.isInteger(citationNumber) || citationNumber < 1) return
    highlightedCitation.value = citationNumber
    citationsOpen.value = true
    liveAnnouncement.value = `Showing source citation ${citationNumber}.`
  }

  function setCitationsOpen(open: boolean): void {
    if (lifecycle.value !== 'ready') return
    citationsOpen.value = open
  }

  // ---- Artifact 2: Slide Guide actions ----
  function goToSlide(targetIndex: number): void {
    if (controlsDisabled.value || activeMode.value !== 'slides') return
    const guide = projectedSlideGuide.value
    if (!guide || guide.slides.length === 0 || !Number.isInteger(targetIndex)) return
    const clamped = Math.max(0, Math.min(guide.slides.length - 1, targetIndex))
    if (clamped === slideIndex.value) return
    slideIndex.value = clamped
    const slide = guide.slides[clamped]!
    liveAnnouncement.value = `Slide ${clamped + 1} of ${guide.slides.length}: ${slide.shortTitle}.`
  }

  function previousSlide(): void {
    if (slideIndex.value <= 0) return
    goToSlide(slideIndex.value - 1)
  }

  function nextSlide(): void {
    if (slideIndex.value >= totalSlides.value - 1) return
    goToSlide(slideIndex.value + 1)
  }

  function toggleTextFallback(): void {
    if (controlsDisabled.value || activeMode.value !== 'slides' || !projectedSlideGuide.value) return
    textFallbackOnly.value = toggleSlideTextFallbackState(textFallbackOnly.value)
    liveAnnouncement.value = textFallbackOnly.value
      ? 'Showing text-only accessible slide description.'
      : 'Showing structured visual slide guide.'
  }

  // ---- Artifact 3: Maintenance Drill actions ----
  function revealDrillCard(): void {
    if (controlsDisabled.value || activeMode.value !== 'drill' || !activeDrillItem.value || drillSubmitting.value) return
    if (cardRevealed.value) return
    drillRatingError.value = null
    drillRatingRetryable.value = false
    cardRevealed.value = true
    liveAnnouncement.value = `Explanation revealed for ${activeDrillItem.value.conceptLabel}.`
  }

  function commitDrillRatingSuccess(
    deck: PublicMultimodalDrillDeck,
    currentItem: MultimodalDrillDeckItem,
    event: MultimodalDrillRatedEvent,
    summaryNoteOverride?: string,
  ): MultimodalDrillRatedEvent {
    const resolvedNote = summaryNoteOverride && summaryNoteOverride.trim().length > 0
      ? summaryNoteOverride.trim()
      : event.summaryNote
    const committedEvent: MultimodalDrillRatedEvent = resolvedNote === event.summaryNote
      ? event
      : { ...event, summaryNote: resolvedNote }
    ratedCards.value = {
      ...ratedCards.value,
      [currentItem.card.cardId]: committedEvent,
    }
    lastRatedCardId = currentItem.card.cardId
    lastRatingNote.value = committedEvent.summaryNote
    drillRatingError.value = null
    drillRatingRetryable.value = false
    cardRevealed.value = false

    if (cardIndex.value < deck.cards.length - 1) {
      cardIndex.value += 1
      const nextCard = deck.cards[cardIndex.value]
      liveAnnouncement.value = `${committedEvent.summaryNote}. Next card ${cardIndex.value + 1} of ${deck.cards.length}: ${nextCard?.conceptLabel ?? ''}.`
    }
    else {
      cardIndex.value = deck.cards.length
      liveAnnouncement.value = `${committedEvent.summaryNote}. Maintenance check finished.`
    }

    options.onDrillRated?.(committedEvent)
    return committedEvent
  }

  function rateDrillCard(
    rating: MultimodalSm2RatingId,
  ): MultimodalDrillRatedEvent | Promise<MultimodalDrillRatedEvent | null> | null {
    if (controlsDisabled.value || activeMode.value !== 'drill' || drillSubmitting.value) return null
    const deck = projectedDrillDeck.value
    const currentItem = activeDrillItem.value
    if (!deck || !currentItem || !cardRevealed.value) return null

    const event = applyMaintenanceDrillRating(currentItem, rating, resolveNowMs())

    if (!options.confirmDrillRating) {
      return commitDrillRatingSuccess(deck, currentItem, event)
    }

    const capturedEpoch = controllerEpoch.value
    const capturedGeneration = ++drillRatingGeneration
    const capturedCardId = currentItem.card.cardId
    const capturedCardIndex = cardIndex.value

    drillSubmitting.value = true
    pendingDrillRating.value = rating
    drillRatingError.value = null
    drillRatingRetryable.value = false
    liveAnnouncement.value = 'Saving review schedule…'

    const isStillCurrent = (): boolean =>
      controllerEpoch.value === capturedEpoch
      && drillRatingGeneration === capturedGeneration
      && lifecycle.value === 'ready'
      && activeMode.value === 'drill'

    return (async (): Promise<MultimodalDrillRatedEvent | null> => {
      try {
        const result = await options.confirmDrillRating!(event)
        if (!isStillCurrent()) return null

        const liveDeck = projectedDrillDeck.value
        const liveCard = liveDeck?.cards[capturedCardIndex]
        if (!liveDeck || !liveCard || liveCard.card.cardId !== capturedCardId) {
          return null
        }

        if (result.ok) {
          drillSubmitting.value = false
          pendingDrillRating.value = null
          return commitDrillRatingSuccess(liveDeck, liveCard, event, result.summaryNote)
        }

        const fallbackMessage = 'Could not save this review rating. Please try again.'
        drillSubmitting.value = false
        pendingDrillRating.value = null
        drillRatingError.value = result.message && result.message.trim().length > 0
          ? result.message.trim()
          : fallbackMessage
        drillRatingRetryable.value = result.retryable !== false
        liveAnnouncement.value = drillRatingError.value
        return null
      }
      catch (cause) {
        if (!isStillCurrent()) return null
        const message = cause instanceof Error && cause.message.trim().length > 0
          ? cause.message.trim()
          : 'Could not save this review rating. Please try again.'
        drillSubmitting.value = false
        pendingDrillRating.value = null
        drillRatingError.value = message
        drillRatingRetryable.value = true
        liveAnnouncement.value = message
        return null
      }
      finally {
        if (controllerEpoch.value === capturedEpoch && drillRatingGeneration === capturedGeneration) {
          drillSubmitting.value = false
          pendingDrillRating.value = null
        }
      }
    })()
  }

  function restartDrill(): void {
    if (controlsDisabled.value || drillSubmitting.value || activeMode.value !== 'drill' || !projectedDrillDeck.value) return
    activeDrillCardOrder = null
    lastAppliedModeFingerprints.drill = ''
    syncControllerState()
    if (lifecycle.value === 'ready' && activeMode.value === 'drill' && projectedDrillDeck.value) {
      liveAnnouncement.value = 'Maintenance drill restarted at card 1.'
    }
  }

  return {
    controllerEpoch: readonly(controllerEpoch),
    templateFingerprint: readonly(templateFingerprint),
    lifecycle: readonly(lifecycle),
    activeMode: readonly(activeMode),
    unavailableReason: readonly(unavailableReason),
    unavailableMessage: readonly(unavailableMessage),
    suppressionTitle: readonly(suppressionTitle),
    suppressionNotice: readonly(suppressionNotice),
    suppressionMeta: readonly(suppressionMeta),
    withdrawnSourceCount: readonly(withdrawnSourceCount),
    safeSubjectTitle: readonly(safeSubjectTitle),
    safeMilestoneTitle: readonly(safeMilestoneTitle),
    liveAnnouncement: readonly(liveAnnouncement),
    isEnabled,
    controlsDisabled,
    audioPlaybackDisabled,
    authorizedAudioUrl,
    quotaView: computed(() => quotaView.value),
    activeProvenanceMeta,
    projectedLecture: computed(() => projectedLecture.value),
    resolvedAudioChapters: computed(() => resolvedAudioChapters.value),
    projectedActiveViewing: computed(() => projectedActiveViewing.value),
    projectedSlideGuide: computed(() => projectedSlideGuide.value),
    projectedDrillDeck: computed(() => projectedDrillDeck.value),
    projectedOralPrompt: computed(() => projectedOralPrompt.value),
    projectedOralFeedback: computed(() => projectedOralFeedback.value),
    oralTeachBackSuppressed: readonly(oralTeachBackSuppressed),
    // Audio state
    isPlaying: readonly(isPlaying),
    currentSeconds: readonly(currentSeconds),
    playbackRate: readonly(playbackRate),
    lectureDurationSeconds,
    activeTranscriptSegmentIndex,
    activeAudioChapter,
    highlightedCitation: readonly(highlightedCitation),
    citationsOpen: readonly(citationsOpen),
    // Slide state
    slideIndex: readonly(slideIndex),
    activeSlide,
    totalSlides,
    textFallbackOnly: readonly(textFallbackOnly),
    // Drill state
    cardIndex: readonly(cardIndex),
    activeDrillItem,
    drillTotalCards,
    drillComplete,
    remainingDrillSeconds,
    cardRevealed: readonly(cardRevealed),
    ratedCards: readonly(ratedCards),
    lastRatingNote: readonly(lastRatingNote),
    drillSubmitting: readonly(drillSubmitting),
    pendingDrillRating: readonly(pendingDrillRating),
    drillRatingError: readonly(drillRatingError),
    drillRatingRetryable: readonly(drillRatingRetryable),
    activeDrillSm2Options,
    // Actions
    setMode,
    bindAudioElement,
    handleMediaTimeUpdate,
    handleMediaEnded,
    handleMediaError,
    togglePlayback,
    stopPlayback,
    seekToSeconds,
    skipBackward,
    skipForward,
    setPlaybackRate,
    focusCitation,
    setCitationsOpen,
    goToSlide,
    previousSlide,
    nextSlide,
    toggleTextFallback,
    revealDrillCard,
    rateDrillCard,
    restartDrill,
  }
}

export type LearnM4MultimodalStudioController = ReturnType<typeof useLearnM4MultimodalStudio>
