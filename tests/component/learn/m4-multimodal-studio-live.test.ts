import { nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FunctionReference } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  buildConceptMicroLabCacheKey,
  computeMaintenanceDrillNextReview,
  evaluateAudioMilestoneQuota,
  projectCachedConceptMicroLab,
  projectPublicActiveViewingLesson,
  projectPublicMaintenanceDrillCard,
  projectPublicMilestoneLecture,
  projectPublicOralTeachBackFeedback,
  projectPublicOralTeachBackPrompt,
  selectMaintenanceDrillQueue,
  type M3BillingEntitlementSnapshot,
} from '~~/shared/learn-m4-multimodal-voids'
import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  getDeclarativeMicroLabTemplateById,
} from '~~/shared/learn-m4-microlabs'
import MultimodalStudioQuietVoidFolio from '~/components/learn-v2/multimodal/MultimodalStudioQuietVoidFolio.vue'
import {
  useLearnM4MultimodalStudioLive,
  type LiveMultimodalConvexClientLike,
  type MultimodalStudioLiveStateDto,
} from '~/composables/useLearnM4MultimodalStudioLive'

const m4LiveFlag = vi.hoisted(() => ({ enabled: false }))

vi.mock('#shared/learn-m4-multimodal-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m4-multimodal-capabilities')>()
  return {
    ...actual,
    get HAS_M4_MULTIMODAL_CAPABILITIES() {
      return m4LiveFlag.enabled
    },
    get LEARN_M4_MULTIMODAL_CAPABILITIES() {
      return Object.freeze({
        studioBackend: m4LiveFlag.enabled,
        audioMilestoneLectures: m4LiveFlag.enabled,
        oralTeachBack: m4LiveFlag.enabled,
        maintenanceDrills: m4LiveFlag.enabled,
        activeViewingVideo: m4LiveFlag.enabled,
        conceptLabCache: m4LiveFlag.enabled,
      })
    },
    isLearnM4MultimodalStudioBackendEnabled: () => m4LiveFlag.enabled,
  }
})

const BASE_NOW_MS = 1_765_800_000_000
const SOURCE_URL = 'https://openstax.org/details/books/introductory-statistics-2e'
const VOID_A_ID = 'void_a' as Id<'learningVoids'>
const VOID_B_ID = 'void_b' as Id<'learningVoids'>
const REV_A_ID = 'rev_a' as Id<'learnBlueprintRevisions'>
const OBJ_A_ID = 'obj_a' as Id<'learnObjectives'>

function buildStudioEntitlement(): M3BillingEntitlementSnapshot {
  return {
    policyVersion: 'learn-v2.m3-billing.v1',
    effectiveTier: 'studio',
    displayName: 'Studio',
    subscriptionStatus: 'active',
    reason: 'paid_active',
    isPaidActive: true,
    provider: 'stripe',
    billingInterval: 'monthly',
    cancelAtPeriodEnd: false,
    currentPeriodEndAt: BASE_NOW_MS + 30 * 86_400_000,
    evaluatedAt: BASE_NOW_MS,
    maxActiveSubjects: null,
    effectivePortfolioSubjectCeiling: 64,
    dailyHostedTutorTurns: 300,
    allowedHarnessLanes: ['web_open_weight', 'budds_bridge', 'remote_mcp', 'byok_openrouter'],
    managedFrontierReasoningAllowed: true,
    audioOverviewsAllowed: true,
    oralDefensePacksAllowed: true,
  }
}

function buildLiveServerSnapshot(options: {
  readonly voidId?: Id<'learningVoids'>
  readonly subjectTitle?: string
  readonly withdrawn?: boolean
  readonly evaluatedAtMs?: number
  readonly drillCards?: ReadonlyArray<{
    readonly cardId: string
    readonly conceptId: string
    readonly conceptLabel: string
    readonly prompt: string
    readonly explanation: string
    readonly dueAtMs?: number
    readonly stabilityDays?: number
    readonly easeFactor?: number
    readonly repetitions?: number
    readonly intervalDays?: number
    readonly withdrawn?: boolean
  }>
} = {}): MultimodalStudioLiveStateDto {
  const evaluatedAtMs = options.evaluatedAtMs ?? BASE_NOW_MS
  const withdrawnUrls = options.withdrawn ? [SOURCE_URL] : []
  const lecture = projectPublicMilestoneLecture({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: 'lec-live-1',
    subjectId: 'subj-prob',
    milestoneId: 'ms-bayes',
    title: 'Prior Odds and Likelihood Ratio Intuition',
    summary: 'Two-host synthesis explaining why rare base rates dominate screening false alarms.',
    conceptIds: ['base-rate-dominance'],
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
    targetDurationMinutes: 6,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    audioUrl: 'https://media.budds.example.org/audio/live-1.mp3',
    transcriptSegments: [
      {
        segmentIndex: 0,
        speaker: 'host_a',
        startSeconds: 0,
        endSeconds: 180,
        text: 'Consider a rare event occurring in one percent of cases.',
        citedSourceUrls: [SOURCE_URL],
      },
      {
        segmentIndex: 1,
        speaker: 'host_b',
        startSeconds: 180,
        endSeconds: 360,
        text: 'Multiplying prior odds by the likelihood ratio updates posterior odds cleanly.',
        citedSourceUrls: [SOURCE_URL],
      },
    ],
  }, withdrawnUrls)

  const activeViewing = projectPublicActiveViewingLesson({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: 'vid-live-1',
    title: 'Visualizing Posterior Odds Updates',
    conceptIds: ['base-rate-dominance'],
    videoUrl: 'https://media.budds.example.org/video/live-1.mp4',
    durationSeconds: 240,
    captionTrack: {
      language: 'en',
      cues: [{ startSeconds: 0, endSeconds: 120, text: 'Start with the prior prevalence rectangle.' }],
    },
    accessibleTranscript: 'Start with the prior prevalence rectangle and scale each arm by likelihood.',
    preWatchPredictionPrompt: 'Predict whether false positives outnumber true positives at 1% prevalence.',
    takeawaysPrompt: 'Summarize how specificity changes the false-alarm volume.',
    uncertaintyPrompt: 'Identify one assumption about test independence that could fail.',
    freshTransferPrompt: 'Apply odds updating to a two-stage spam filter.',
    textOnlyFallbackSummary: 'Text-only summary walking through prior odds and likelihood ratios.',
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
    awardsMastery: false,
  }, withdrawnUrls)

  const oralPrompt = projectPublicOralTeachBackPrompt({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    promptId: 'speak-live-1',
    conceptId: 'base-rate-dominance',
    title: 'Explain base-rate dominance aloud',
    prompt: 'In sixty seconds, explain why a high-sensitivity test still yields many false alarms for rare events.',
    targetDurationSeconds: 60,
    supportsTranscriptFallback: true,
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
  }, withdrawnUrls)

  const oralFeedback = projectPublicOralTeachBackFeedback({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    feedbackId: 'fb-live-1',
    promptId: 'speak-live-1',
    conceptId: 'base-rate-dominance',
    intelligibilityBand: 'clear',
    organizationBand: 'well_structured',
    conceptCoverageNotes: ['Clearly contrasted true positives against unaffected base volume.'],
    followUpPrompt: 'How does posterior odds shift when a second independent test is positive?',
    transcriptExcerpt: 'Because ninety-nine percent are unaffected, even a five percent false positive rate dominates.',
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
  }, withdrawnUrls)

  const rawCardSpecs = options.drillCards ?? [{
    cardId: 'drill-live-1',
    conceptId: 'base-rate-dominance',
    conceptLabel: 'Base-Rate Dominance',
    prompt: 'State the Bayes odds-form relationship between prior odds and posterior odds.',
    explanation: 'Posterior odds equal prior odds multiplied by the likelihood ratio.',
    dueAtMs: BASE_NOW_MS - 1_000,
    stabilityDays: 6,
    easeFactor: 2.5,
    repetitions: 2,
    intervalDays: 6,
  }]
  const rawCards = rawCardSpecs.map(spec => ({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill' as const,
    cardId: spec.cardId,
    conceptId: spec.conceptId,
    masteryRung: 'retained',
    evidenceAvailability: spec.withdrawn ? ('source_withdrawn_suppressed' as const) : ('available' as const),
    prompt: spec.prompt,
    estimatedSeconds: 45,
    dueAtMs: spec.dueAtMs ?? (BASE_NOW_MS - 1_000),
    stabilityDays: spec.stabilityDays ?? 6,
    easeFactor: spec.easeFactor ?? 2.5,
    repetitions: spec.repetitions ?? 2,
    intervalDays: spec.intervalDays ?? 6,
    ...(spec.withdrawn ? { isWithdrawn: true } : {}),
    provenanceTier: 'T0' as const,
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
    awardsMastery: false as const,
  }))
  const specByCardId = new Map(rawCardSpecs.map(spec => [spec.cardId, spec]))
  const drillQueue = selectMaintenanceDrillQueue(rawCards, {
    nowMs: evaluatedAtMs,
    withdrawnCanonicalUrls: withdrawnUrls,
  })
  const maintenanceDrillItems = drillQueue.selectedCards.flatMap((selected) => {
    const rawCard = rawCards.find(c => c.cardId === selected.cardId)
    if (!rawCard) return []
    const projectedCard = projectPublicMaintenanceDrillCard(rawCard, {
      nowMs: evaluatedAtMs,
      withdrawnCanonicalUrls: withdrawnUrls,
    })
    if (projectedCard.availability !== 'available') return []
    const spec = specByCardId.get(selected.cardId)!
    return [{
      card: projectedCard,
      objectiveId: OBJ_A_ID,
      conceptLabel: spec.conceptLabel,
      explanation: spec.explanation,
    }]
  })

  const digest = 'a'.repeat(64)
  const baseTemplate = structuredClone(getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!)
  const cacheEntry = projectCachedConceptMicroLab({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'concept_lab_cache',
    cacheKey: buildConceptMicroLabCacheKey({
      conceptSlug: 'cs-graph-bfs-traversal',
      engineKind: 'algorithm_stepper',
      schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
      sourceDigest: digest,
    }),
    conceptSlug: 'cs-graph-bfs-traversal',
    engineKind: 'algorithm_stepper',
    schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    sourceDigest: digest,
    cachedAtMs: BASE_NOW_MS,
    awardsMastery: false,
    template: {
      ...baseTemplate,
      provenanceTier: 'T0',
      provenanceLabel: MICROLAB_T0_PROVENANCE_LABEL,
      rightsDependent: true,
      sourceDependencies: [
        {
          canonicalUrl: SOURCE_URL,
          license: 'CC-BY-4.0',
          attribution: 'OpenStax Introductory Statistics 2e',
        },
      ],
    },
  }, withdrawnUrls)

  const quotaInput = {
    entitlement: buildStudioEntitlement(),
    requestedDurationMinutes: 6,
    studioIncludedMinutesLimit: 120,
    studioMinutesUsedThisPeriod: 12,
    mediaPackRemainingMinutes: 0,
  }
  const audioQuota = evaluateAudioMilestoneQuota(quotaInput)

  return {
    enabled: true,
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    learningVoidId: options.voidId ?? VOID_A_ID,
    blueprintRevisionId: REV_A_ID,
    subjectTitle: options.subjectTitle ?? 'Probability & Inference',
    milestoneTitle: lecture.availability === 'available' ? lecture.title : 'Probability & Inference',
    awardsMastery: false,
    evaluatedAtMs,
    withdrawnSourceDetected: options.withdrawn === true || rawCardSpecs.some(spec => spec.withdrawn === true),
    audioLecture: lecture,
    audioLectures: [lecture],
    activeViewingLesson: activeViewing,
    activeViewingLessons: [activeViewing],
    oralTeachBackPrompt: oralPrompt,
    oralTeachBackPrompts: [oralPrompt],
    oralTeachBackFeedback: oralFeedback,
    oralTeachBackFeedbackHistory: [oralFeedback],
    maintenanceDrillQueue: drillQueue,
    maintenanceDrillItems,
    conceptLabCacheEntries: [cacheEntry],
    quotaInput,
    audioQuota,
  }
}

interface MockSubscription {
  readonly queryRef: FunctionReference<'query'>
  readonly args: Record<string, unknown>
  readonly onNext: (value: MultimodalStudioLiveStateDto | null) => void
  readonly onError?: (error: unknown) => void
  unsubscribed: boolean
}

function createMockConvexClient() {
  const subscriptions: MockSubscription[] = []
  const mutationCalls: Array<{ ref: FunctionReference<'mutation'>, args: Record<string, unknown> }> = []
  let nextMutationResult: unknown = { ok: true, enabled: true, awardsMastery: false }

  const client: LiveMultimodalConvexClientLike = {
    onUpdate: (queryRef, args, onNext, onError) => {
      const sub: MockSubscription = {
        queryRef,
        args,
        onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
        onError,
        unsubscribed: false,
      }
      subscriptions.push(sub)
      return () => {
        sub.unsubscribed = true
      }
    },
    mutation: async <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
      mutationCalls.push({ ref: mutationRef, args })
      return nextMutationResult as TResult
    },
  }

  return {
    client,
    subscriptions,
    mutationCalls,
    setNextMutationResult: (val: unknown) => { nextMutationResult = val },
  }
}

describe('useLearnM4MultimodalStudioLive — live Convex connector & G-01/G-06/G-08 guarantees', () => {
  beforeEach(() => {
    m4LiveFlag.enabled = false
  })

  afterEach(() => {
    m4LiveFlag.enabled = false
    vi.restoreAllMocks()
  })

  it('guarantees zero Convex subscriptions or mutations when capability flag is false (default-off)', async () => {
    const mock = createMockConvexClient()
    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed: true,
      checkingAccess: false,
      convexClient: mock.client,
    })

    expect(live.backendEnabled.value).toBe(false)
    expect(live.canSubscribe.value).toBe(false)
    expect(live.studio.lifecycle.value).toBe('disabled')
    expect(live.studio.isEnabled.value).toBe(false)
    expect(mock.subscriptions).toHaveLength(0)

    const rateRes = await live.submitDrillRating('drill-live-1', 'good')
    expect(rateRes).toEqual({ ok: false, reason: 'drill_card_not_found' })
    expect(mock.mutationCalls).toHaveLength(0)

    const fbRes = await live.submitOralTeachBackFeedback('{}')
    expect(fbRes).toEqual({ ok: false, reason: 'studio_state_unavailable' })
    expect(mock.mutationCalls).toHaveLength(0)
  })

  it('keeps subscriptions inactive and disables CTAs while checkingAccess is pending (G-06 / G-08)', async () => {
    m4LiveFlag.enabled = true
    const mock = createMockConvexClient()
    const allowed = ref(false)
    const checkingAccess = ref(true)

    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed,
      checkingAccess,
      convexClient: mock.client,
    })

    expect(live.canSubscribe.value).toBe(false)
    expect(mock.subscriptions).toHaveLength(0)
    expect(live.studio.lifecycle.value).toBe('pending_access')
    expect(live.studio.controlsDisabled.value).toBe(true)
    expect(live.studio.audioPlaybackDisabled.value).toBe(true)

    const wrapper = mount(MultimodalStudioQuietVoidFolio, {
      props: {
        enabled: live.studio.isEnabled.value,
        checkingAccess: checkingAccess.value,
        showBackAction: true,
        audioLecture: live.studio.projectedLecture.value,
        activeViewingLesson: live.studio.projectedActiveViewing.value,
        quotaInput: live.liveState.value?.quotaInput ?? null,
      },
    })
    expect(wrapper.find('[data-testid="multimodal-pending-access-banner"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="multimodal-back-button"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="multimodal-back-button"]').attributes('aria-disabled')).toBe('true')
    wrapper.unmount()

    expect(await live.submitOralTeachBackFeedback('{}')).toEqual({ ok: false, reason: 'studio_state_unavailable' })
    expect(mock.mutationCalls).toHaveLength(0)
  })

  it('hydrates live Convex snapshot across all surfaces, forwards SM-2 ratings, and wipes state synchronously on allowed -> false', async () => {
    m4LiveFlag.enabled = true
    const mock = createMockConvexClient()
    const allowed = ref(true)
    const checkingAccess = ref(false)
    let adapterSrc: string | null = null
    const pauseMock = vi.fn()
    const loadMock = vi.fn()

    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed,
      checkingAccess,
      convexClient: mock.client,
      mediaAdapter: {
        getSrc: () => adapterSrc,
        setSrc: (src) => { adapterSrc = src },
        setCurrentTime: vi.fn(),
        setPlaybackRate: vi.fn(),
        play: vi.fn(() => Promise.resolve()),
        pause: pauseMock,
        load: loadMock,
      },
    })

    expect(mock.subscriptions).toHaveLength(1)
    expect(mock.subscriptions[0]!.args).toEqual({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
    })
    // Before snapshot arrives, lifecycle stays pending_access (controls disabled).
    expect(live.liveStatus.value).toBe('pending')
    expect(live.studio.lifecycle.value).toBe('pending_access')
    expect(live.studio.controlsDisabled.value).toBe(true)

    // Deliver server snapshot.
    const snapshot = buildLiveServerSnapshot()
    mock.subscriptions[0]!.onNext(snapshot)
    await nextTick()

    expect(live.liveStatus.value).toBe('ready')
    expect(live.studio.lifecycle.value).toBe('ready')
    expect(live.studio.controlsDisabled.value).toBe(false)
    expect(live.studio.projectedLecture.value?.lectureId).toBe('lec-live-1')
    expect(live.studio.projectedSlideGuide.value?.slides.length).toBeGreaterThan(0)
    expect(live.studio.projectedDrillDeck.value?.cards).toHaveLength(1)
    expect(live.studio.projectedOralPrompt.value?.promptId).toBe('speak-live-1')
    expect(live.studio.projectedOralFeedback.value?.feedbackId).toBe('fb-live-1')
    expect(live.conceptLabCacheEntries.value).toHaveLength(1)
    expect(live.audioQuota.value?.allowed).toBe(true)

    // Triggering SM-2 drill rating fires real mutation with exact server-validator fields.
    live.studio.setMode('drill')
    live.studio.revealDrillCard()
    live.studio.rateDrillCard('good')
    await nextTick()
    expect(mock.mutationCalls).toHaveLength(1)
    expect(mock.mutationCalls[0]!.args).toEqual({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      objectiveId: OBJ_A_ID,
      cardId: 'drill-live-1',
      quality: 4,
    })

    // Start playback on Audio Brief, then flip allowed: true -> false synchronously (G-01).
    live.studio.setMode('audio')
    live.studio.togglePlayback()
    expect(live.studio.isPlaying.value).toBe(true)

    allowed.value = false
    expect(mock.subscriptions[0]!.unsubscribed).toBe(true)
    expect(live.liveState.value).toBeNull()
    expect(live.studio.lifecycle.value).toBe('disabled')
    expect(live.studio.projectedLecture.value).toBeNull()
    expect(live.studio.projectedDrillDeck.value).toBeNull()
    expect(live.conceptLabCacheEntries.value).toEqual([])
    expect(live.studio.isPlaying.value).toBe(false)
    expect(adapterSrc).toBeNull()
    expect(pauseMock).toHaveBeenCalled()
    expect(loadMock).toHaveBeenCalled()

    // Late stale callback from unsubscribed subscription is strictly ignored (G-08).
    mock.subscriptions[0]!.onNext(snapshot)
    expect(live.liveState.value).toBeNull()
    expect(live.studio.lifecycle.value).toBe('disabled')
  })

  it('wipes previous void state synchronously on void change and surfaces live canonical withdrawal suppression', async () => {
    m4LiveFlag.enabled = true
    const mock = createMockConvexClient()
    const voidId = ref<Id<'learningVoids'>>(VOID_A_ID)

    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: voidId,
      allowed: true,
      checkingAccess: false,
      convexClient: mock.client,
    })

    expect(mock.subscriptions).toHaveLength(1)
    mock.subscriptions[0]!.onNext(buildLiveServerSnapshot({ voidId: VOID_A_ID, subjectTitle: 'Void A Subject' }))
    expect(live.studio.safeSubjectTitle.value).toBe('Void A Subject')
    expect(live.studio.lifecycle.value).toBe('ready')

    // Switch void: old subscription is unsubscribed and hydrated state wiped synchronously before new data arrives.
    voidId.value = VOID_B_ID
    expect(mock.subscriptions[0]!.unsubscribed).toBe(true)
    expect(mock.subscriptions).toHaveLength(2)
    expect(live.liveState.value).toBeNull()
    expect(live.studio.projectedLecture.value).toBeNull()
    expect(live.studio.lifecycle.value).toBe('pending_access')

    // Stale Void A delivery after switch must NOT overwrite Void B.
    mock.subscriptions[0]!.onNext(buildLiveServerSnapshot({ voidId: VOID_A_ID, subjectTitle: 'Stale Void A' }))
    expect(live.liveState.value).toBeNull()

    // Void B delivers a canonically withdrawn snapshot -> fail-closed suppressed UI state.
    mock.subscriptions[1]!.onNext(buildLiveServerSnapshot({ voidId: VOID_B_ID, subjectTitle: 'Void B Subject', withdrawn: true }))
    expect(live.studio.lifecycle.value).toBe('suppressed')
    expect(live.studio.projectedLecture.value).toBeNull()
    expect(live.studio.authorizedAudioUrl.value).toBeNull()
    expect(live.conceptLabCacheEntries.value[0]?.availability).toBe('source_withdrawn_suppressed')
    expect(live.conceptLabCacheEntries.value[0]?.template).toBeNull()
  })

  it('Finding #7: awaits server confirmation before advancing/completing drill cards and wipes hydrated state on { enabled: false }, withdrawn refusal, or thrown access refusal', async () => {
    m4LiveFlag.enabled = true

    const refusalCases = [
      {
        label: 'mutation returns { enabled: false }',
        rejectWith: null as Error | null,
        resolveWith: { ok: false, enabled: false, reason: 'multimodal_studio_disabled' },
        expectedReason: 'multimodal_studio_disabled',
      },
      {
        label: 'mutation returns source_withdrawn_suppressed',
        rejectWith: null as Error | null,
        resolveWith: { ok: false, enabled: true, reason: 'source_withdrawn_suppressed' },
        expectedReason: 'source_withdrawn_suppressed',
      },
      {
        label: 'mutation throws access refusal error',
        rejectWith: Object.assign(new Error('Multimodal Studio resource access denied'), { name: 'LearnAccessError' }),
        resolveWith: null,
        expectedReason: 'mutation_failed',
      },
      {
        label: 'mutation throws account deletion in progress refusal',
        rejectWith: new Error('Account deletion is in progress'),
        resolveWith: null,
        expectedReason: 'mutation_failed',
      },
    ] as const

    for (const refusalCase of refusalCases) {
      let resolveMutation!: (value: unknown) => void
      let rejectMutation!: (error: unknown) => void
      const subscriptions: MockSubscription[] = []
      const mutationCalls: Array<{ ref: FunctionReference<'mutation'>, args: Record<string, unknown> }> = []
      const onDrillRated = vi.fn()

      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: (mutationRef, args) => {
          mutationCalls.push({ ref: mutationRef, args })
          return new Promise((resolve, reject) => {
            resolveMutation = resolve
            rejectMutation = reject
          })
        },
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
        onDrillRated,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot())
      await nextTick()

      // Mount Folio wired to the SINGLE live Studio controller (Finding #6 + #7)
      const wrapper = mount(MultimodalStudioQuietVoidFolio, {
        props: {
          enabled: live.studio.isEnabled.value,
          checkingAccess: false,
          showBackAction: true,
          studioController: live.studio,
        },
      })
      expect(wrapper.vm.controller).toBe(live.studio)
      expect(wrapper.get('[data-testid="multimodal-drill-counter"]').text()).toContain('Card 1 of 1')

      // Reveal last card and click Good -> MUST stay unadvanced & pending while in-flight!
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await nextTick()

      expect(mutationCalls).toHaveLength(1)
      expect(live.studio.drillSubmitting.value).toBe(true)
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.drillComplete.value).toBe(false)
      expect(wrapper.find('[data-testid="multimodal-drill-submitting"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Next review dates updated')

      // Settle server refusal -> MUST NOT advance/complete and MUST immediately wipe ALL hydrated state!
      if (refusalCase.rejectWith) {
        rejectMutation(refusalCase.rejectWith)
      }
      else {
        resolveMutation(refusalCase.resolveWith)
      }
      await flushPromises()
      await nextTick()

      expect(live.liveState.value, refusalCase.label).toBeNull()
      expect(live.studio.lifecycle.value, refusalCase.label).toBe('disabled')
      expect(live.studio.projectedLecture.value, refusalCase.label).toBeNull()
      expect(live.studio.projectedSlideGuide.value, refusalCase.label).toBeNull()
      expect(live.studio.projectedDrillDeck.value, refusalCase.label).toBeNull()
      expect(live.studio.drillComplete.value, refusalCase.label).toBe(false)
      expect(live.studio.cardIndex.value, refusalCase.label).toBe(0)
      expect(live.studio.ratedCards.value, refusalCase.label).toEqual({})
      expect(live.conceptLabCacheEntries.value, refusalCase.label).toEqual([])
      expect(live.audioQuota.value, refusalCase.label).toBeNull()
      expect(live.lastMutationReason.value, refusalCase.label).toBe(refusalCase.expectedReason)
      expect(onDrillRated, refusalCase.label).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists(), refusalCase.label).toBe(false)
      expect(wrapper.find('[data-testid="multimodal-quiet-void-folio"]').exists(), refusalCase.label).toBe(false)
      expect(wrapper.text(), refusalCase.label).not.toContain('Next review dates updated')

      wrapper.unmount()
    }
  })

  it('Finding #7: ordinary transient error preserves hydrated state and retry without claiming completion, then completes on confirmed retry', async () => {
    m4LiveFlag.enabled = true
    const subscriptions: MockSubscription[] = []
    let attempt = 0
    const onDrillRated = vi.fn()

    const client: LiveMultimodalConvexClientLike = {
      onUpdate: (queryRef, args, onNext, onError) => {
        const sub: MockSubscription = {
          queryRef,
          args,
          onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
          onError,
          unsubscribed: false,
        }
        subscriptions.push(sub)
        return () => { sub.unsubscribed = true }
      },
      mutation: async () => {
        attempt += 1
        if (attempt === 1) {
          throw new Error('503 Service Unavailable')
        }
        return { ok: true, enabled: true, awardsMastery: false }
      },
    }

    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed: true,
      checkingAccess: false,
      initialMode: 'drill',
      convexClient: client,
      onDrillRated,
    })

    subscriptions[0]!.onNext(buildLiveServerSnapshot())
    await nextTick()

    const wrapper = mount(MultimodalStudioQuietVoidFolio, {
      props: {
        enabled: live.studio.isEnabled.value,
        checkingAccess: false,
        showBackAction: true,
        studioController: live.studio,
      },
    })

    await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
    await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
    await flushPromises()
    await nextTick()

    // First attempt failed transiently -> state stays hydrated, card stays revealed/unadvanced, error shown!
    expect(attempt).toBe(1)
    expect(live.liveState.value).not.toBeNull()
    expect(live.studio.lifecycle.value).toBe('ready')
    expect(live.studio.cardIndex.value).toBe(0)
    expect(live.studio.cardRevealed.value).toBe(true)
    expect(live.studio.drillComplete.value).toBe(false)
    expect(live.studio.drillRatingRetryable.value).toBe(true)
    expect(wrapper.get('[data-testid="multimodal-drill-rating-error"]').text()).toContain('503 Service Unavailable')
    expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(false)
    expect(onDrillRated).not.toHaveBeenCalled()

    // Retry rating -> server confirms { ok: true } -> NOW advances and shows completion!
    await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(attempt).toBe(2)
    expect(live.studio.drillRatingError.value).toBeNull()
    expect(live.studio.drillComplete.value).toBe(true)
    expect(wrapper.get('[data-testid="multimodal-drill-complete"]').text()).toContain('Maintenance check finished')
    expect(onDrillRated).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  it('Finding #7: serializes rapid concurrent rating writes strictly FIFO and discards queued writes after refusal wipe', async () => {
    m4LiveFlag.enabled = true
    const subscriptions: MockSubscription[] = []
    const events: string[] = []
    const resolvers: Array<(value: unknown) => void> = []

    const client: LiveMultimodalConvexClientLike = {
      onUpdate: (queryRef, args, onNext, onError) => {
        const sub: MockSubscription = {
          queryRef,
          args,
          onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
          onError,
          unsubscribed: false,
        }
        subscriptions.push(sub)
        return () => { sub.unsubscribed = true }
      },
      mutation: (_ref, args) => {
        const label = `q=${String(args.quality)}`
        events.push(`start:${label}`)
        return new Promise((resolve) => {
          resolvers.push((val) => {
            events.push(`end:${label}`)
            resolve(val)
          })
        })
      },
    }

    const live = useLearnM4MultimodalStudioLive({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed: true,
      checkingAccess: false,
      convexClient: client,
    })

    subscriptions[0]!.onNext(buildLiveServerSnapshot())
    await nextTick()

    // Fire 2 rapid concurrent mutations -> Mutation 2 MUST NOT start until Mutation 1 settles!
    const firstPromise = live.submitDrillRating('drill-live-1', 'good')
    const secondPromise = live.submitDrillRating('drill-live-1', 'easy')
    expect(live.submittingMutation.value).toBe(true)
    expect(events).toEqual(['start:q=4'])
    expect(resolvers).toHaveLength(1)

    // Resolve first cleanly -> second starts immediately in FIFO order
    resolvers[0]!({ ok: true, enabled: true, awardsMastery: false })
    expect(await firstPromise).toEqual({ ok: true, enabled: true, awardsMastery: false })
    await Promise.resolve()
    expect(events).toEqual(['start:q=4', 'end:q=4', 'start:q=5'])
    expect(live.submittingMutation.value).toBe(true)

    // Queue a 3rd mutation behind the 2nd, then have the 2nd return { enabled: false } refusal!
    const thirdPromise = live.submitDrillRating('drill-live-1', 'again')
    resolvers[1]!({ ok: false, enabled: false, reason: 'multimodal_studio_disabled' })

    expect(await secondPromise).toEqual({ ok: false, enabled: false, reason: 'multimodal_studio_disabled' })
    expect(await thirdPromise).toEqual({ ok: false, reason: 'stale_epoch_discarded' })
    // 3rd mutation NEVER touched Convex after refusal wipe!
    expect(events).toEqual(['start:q=4', 'end:q=4', 'start:q=5', 'end:q=5'])
    expect(live.liveState.value).toBeNull()
    expect(live.submittingMutation.value).toBe(false)
  })

  it('preserves confirmed drill completion and index across SM-2 schedule-only subscription refreshes BOTH after and before mutation resolution, while still resetting immediately on withdrawal, removal, or content change', async () => {
    m4LiveFlag.enabled = true

    const initialCard = {
      cardId: 'drill-live-1',
      conceptId: 'base-rate-dominance',
      conceptLabel: 'Base-Rate Dominance',
      prompt: 'State the Bayes odds-form relationship between prior odds and posterior odds.',
      explanation: 'Posterior odds equal prior odds multiplied by the likelihood ratio.',
      dueAtMs: BASE_NOW_MS - 1_000,
      stabilityDays: 6,
      easeFactor: 2.5,
      repetitions: 2,
      intervalDays: 6,
    }
    const scheduleUpdatedCard = {
      ...initialCard,
      dueAtMs: BASE_NOW_MS + 15 * 86_400_000,
      stabilityDays: 15,
      easeFactor: 2.6,
      repetitions: 3,
      intervalDays: 15,
    }

    // ---- Case A: Schedule-only live subscription refresh arrives AFTER rateDrillCard resolves ----
    {
      const subscriptions: MockSubscription[] = []
      const onDrillRated = vi.fn()
      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: async () => ({ ok: true, enabled: true, awardsMastery: false }),
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
        onDrillRated,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot({ drillCards: [initialCard] }))
      await nextTick()

      const wrapper = mount(MultimodalStudioQuietVoidFolio, {
        props: {
          enabled: live.studio.isEnabled.value,
          checkingAccess: false,
          showBackAction: true,
          studioController: live.studio,
        },
      })

      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()

      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.drillComplete.value).toBe(true)
      expect(live.studio.ratedCards.value['drill-live-1']?.rating).toBe('good')
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="multimodal-drill-reveal"]').exists()).toBe(false)

      // Push live Convex subscription refresh reflecting the new SM-2 schedule + newer evaluatedAtMs
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 60_000,
        drillCards: [scheduleUpdatedCard],
      }))
      await nextTick()

      // Confirmed completion, index, and rating MUST remain intact (never reset to card 0 / reveal button!)
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.drillComplete.value).toBe(true)
      expect(live.studio.ratedCards.value['drill-live-1']?.rating).toBe('good')
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="multimodal-drill-reveal"]').exists()).toBe(false)

      // Substantive content edit (prompt changed) MUST reset synchronously!
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 120_000,
        drillCards: [{
          ...scheduleUpdatedCard,
          prompt: 'Revised prompt: compare prior odds and posterior odds under a 5x likelihood ratio.',
        }],
      }))
      await nextTick()

      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.drillComplete.value).toBe(false)
      expect(live.studio.ratedCards.value).toEqual({})
      expect(wrapper.find('[data-testid="multimodal-drill-reveal"]').exists()).toBe(true)

      wrapper.unmount()
    }

    // ---- Case B: Schedule-only live subscription refresh arrives BEFORE rateDrillCard mutation resolves ----
    {
      let resolveRating!: (value: unknown) => void
      const subscriptions: MockSubscription[] = []
      const onDrillRated = vi.fn()
      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: () => new Promise((resolve) => { resolveRating = resolve }),
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
        onDrillRated,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot({ drillCards: [initialCard] }))
      await nextTick()

      const wrapper = mount(MultimodalStudioQuietVoidFolio, {
        props: {
          enabled: live.studio.isEnabled.value,
          checkingAccess: false,
          showBackAction: true,
          studioController: live.studio,
        },
      })

      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await nextTick()

      expect(live.studio.drillSubmitting.value).toBe(true)
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.drillComplete.value).toBe(false)

      // Convex pushes the updated SM-2 schedule BEFORE the mutation promise resolves on the client!
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 30_000,
        drillCards: [scheduleUpdatedCard],
      }))
      await nextTick()

      // In-flight rating submission MUST remain active and un-reset!
      expect(live.studio.drillSubmitting.value).toBe(true)
      expect(live.studio.cardRevealed.value).toBe(true)
      expect(live.studio.cardIndex.value).toBe(0)

      // Now the mutation promise resolves -> MUST commit cleanly and complete the drill!
      resolveRating({ ok: true, enabled: true, awardsMastery: false })
      await flushPromises()
      await nextTick()

      expect(live.studio.drillSubmitting.value).toBe(false)
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.drillComplete.value).toBe(true)
      expect(live.studio.ratedCards.value['drill-live-1']?.rating).toBe('good')
      expect(onDrillRated).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(true)

      // Live canonical withdrawal MUST immediately wipe confirmed completion & enter suppressed state!
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 90_000,
        withdrawn: true,
        drillCards: [scheduleUpdatedCard],
      }))
      await nextTick()

      expect(live.studio.lifecycle.value).toBe('suppressed')
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.drillComplete.value).toBe(false)
      expect(live.studio.ratedCards.value).toEqual({})

      wrapper.unmount()
    }

    // ---- Case C: Multi-card deck preserves index on same-order schedule update, resets immediately on removal & reorder ----
    {
      const cardA = {
        ...initialCard,
        cardId: 'drill-live-a',
        conceptId: 'concept-a',
        conceptLabel: 'Concept A',
        dueAtMs: BASE_NOW_MS - 10_000,
      }
      const cardB = {
        ...initialCard,
        cardId: 'drill-live-b',
        conceptId: 'concept-b',
        conceptLabel: 'Concept B',
        prompt: 'Explain why independent evidence multiplies likelihood ratios.',
        explanation: 'Conditional independence lets joint likelihood factor into individual ratios.',
        dueAtMs: BASE_NOW_MS + 86_400_000,
      }

      const subscriptions: MockSubscription[] = []
      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: async () => ({ ok: true, enabled: true, awardsMastery: false }),
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot({ drillCards: [cardA, cardB] }))
      await nextTick()

      // Rate Card A -> advances to Card B (cardIndex = 1)
      live.studio.revealDrillCard()
      await live.studio.rateDrillCard('again')
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.ratedCards.value['drill-live-a']?.rating).toBe('again')

      // Schedule-only update where order stays [cardA, cardB] -> preserves cardIndex = 1!
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 5_000,
        drillCards: [{ ...cardA, dueAtMs: BASE_NOW_MS + 3_600_000, repetitions: 0, intervalDays: 1, easeFactor: 2.3 }, cardB],
      }))
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.ratedCards.value['drill-live-a']?.rating).toBe('again')

      // Schedule-only update where cardA jumps past cardB -> preserves active session order [cardA, cardB] and cardIndex = 1!
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 10_000,
        drillCards: [{ ...cardA, dueAtMs: BASE_NOW_MS + 10 * 86_400_000 }, { ...cardB, dueAtMs: BASE_NOW_MS - 500 }],
      }))
      await nextTick()
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-live-a', 'drill-live-b'])
      expect(live.studio.projectedDrillDeck.value?.cards[0]?.card.dueAtMs).toBe(BASE_NOW_MS + 10 * 86_400_000)
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.ratedCards.value['drill-live-a']?.rating).toBe('again')

      // Explicit restartDrill() adopts the fresh SM-2 dueAtMs-sorted queue order [cardB, cardA]!
      live.studio.restartDrill()
      await nextTick()
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-live-b', 'drill-live-a'])
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})

      // Advance again, then remove card-a -> MUST reset immediately!
      live.studio.revealDrillCard()
      await live.studio.rateDrillCard('good')
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)

      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 15_000,
        drillCards: [{ ...cardB, dueAtMs: BASE_NOW_MS - 500 }],
      }))
      await nextTick()
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-live-b'])
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})
    }
  })

  it('Stage 0 Delta P1: preserves active card order across realistic multi-card overdue SM-2 live refreshes (before & after mutation resolution), adopts fresh SM-2 order on restartDrill(), and resets synchronously on withdrawal, removal, addition, or content edit', async () => {
    m4LiveFlag.enabled = true

    const buildOverdueCards = () => {
      const cardA = {
        cardId: 'drill-overdue-a',
        conceptId: 'concept-overdue-a',
        conceptLabel: 'Prior Odds Updating',
        prompt: 'Explain how prior odds transform into posterior odds.',
        explanation: 'Multiply prior odds by the likelihood ratio.',
        dueAtMs: BASE_NOW_MS - 10_000,
        stabilityDays: 1,
        easeFactor: 2.5,
        repetitions: 1,
        intervalDays: 1,
      }
      const cardB = {
        cardId: 'drill-overdue-b',
        conceptId: 'concept-overdue-b',
        conceptLabel: 'Likelihood Ratio Factoring',
        prompt: 'When can two sequential likelihood ratios be multiplied directly?',
        explanation: 'When the two observations are conditionally independent given the hypothesis.',
        dueAtMs: BASE_NOW_MS - 5_000,
        stabilityDays: 6,
        easeFactor: 2.5,
        repetitions: 2,
        intervalDays: 6,
      }
      return { cardA, cardB }
    }

    const applySm2RatingToSpec = <T extends {
      readonly repetitions: number
      readonly intervalDays: number
      readonly easeFactor: number
      readonly stabilityDays: number
      readonly dueAtMs: number
    }>(card: T, quality: 1 | 4 | 5, reviewedAtMs: number): T => {
      const next = computeMaintenanceDrillNextReview({
        quality,
        repetitions: card.repetitions,
        intervalDays: card.intervalDays,
        easeFactor: card.easeFactor,
        reviewedAtMs,
        masteryRung: 'retained',
      })
      return {
        ...card,
        dueAtMs: next.nextDueAtMs,
        stabilityDays: next.stabilityDays,
        easeFactor: next.easeFactor,
        repetitions: next.repetitions,
        intervalDays: next.intervalDays,
      }
    }

    // ---- Flow 1: Live subscription pushes SM-2 dueAtMs re-sort BEFORE mutation resolution ----
    {
      const { cardA, cardB } = buildOverdueCards()
      const cardAAfterGood = applySm2RatingToSpec(cardA, 4, BASE_NOW_MS + 1_000)
      const cardBAfterGood = applySm2RatingToSpec(cardB, 4, BASE_NOW_MS + 2_000)

      // Prove realistic SM-2 re-sort flips server queue order on BOTH ratings:
      // Initially cardA (-10s) < cardB (-5s); after rating cardA -> cardA (+6d) > cardB (-5s);
      // after rating cardB -> cardB (+15d) > cardA (+6d).
      expect(cardAAfterGood.dueAtMs).toBeGreaterThan(cardB.dueAtMs)
      expect(cardBAfterGood.dueAtMs).toBeGreaterThan(cardAAfterGood.dueAtMs)

      const subscriptions: MockSubscription[] = []
      const pendingResolvers: Array<(value: unknown) => void> = []
      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: () => new Promise((resolve) => { pendingResolvers.push(resolve) }),
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot({ evaluatedAtMs: BASE_NOW_MS, drillCards: [cardA, cardB] }))
      await nextTick()
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-a', 'drill-overdue-b'])

      const wrapper = mount(MultimodalStudioQuietVoidFolio, {
        props: {
          enabled: live.studio.isEnabled.value,
          checkingAccess: false,
          showBackAction: true,
          studioController: live.studio,
        },
      })

      // 1. Reveal & rate cardA (good); Convex subscription pushes [cardB, cardA] BEFORE mutation resolves!
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await nextTick()
      expect(live.studio.drillSubmitting.value).toBe(true)

      const afterCardASnapshot = buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 1_000,
        drillCards: [cardAAfterGood, cardB],
      })
      // Verify server queue really re-sorted to [cardB, cardA]
      expect(afterCardASnapshot.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-overdue-b', 'drill-overdue-a'])

      subscriptions[0]!.onNext(afterCardASnapshot)
      await nextTick()

      // Active session order MUST stay [cardA, cardB] with fresh cardA SM-2 fields and in-flight submission intact
      expect(live.studio.drillSubmitting.value).toBe(true)
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-a', 'drill-overdue-b'])
      expect(live.studio.projectedDrillDeck.value?.cards[0]?.card.dueAtMs).toBe(cardAAfterGood.dueAtMs)
      expect(live.studio.projectedDrillDeck.value?.cards[0]?.card.intervalDays).toBe(cardAAfterGood.intervalDays)

      // Mutation 1 resolves -> advances cleanly to cardIndex = 1 (cardB) with cardA preserved in ratedCards!
      pendingResolvers[0]!({ ok: true, enabled: true, awardsMastery: false })
      await flushPromises()
      await nextTick()

      expect(live.studio.drillSubmitting.value).toBe(false)
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-overdue-b')
      expect(live.studio.ratedCards.value['drill-overdue-a']?.rating).toBe('good')
      expect(live.studio.drillComplete.value).toBe(false)

      // 2. Reveal & rate cardB (good); Convex pushes cardB.dueAtMs > cardA.dueAtMs BEFORE mutation resolves!
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await nextTick()
      expect(live.studio.drillSubmitting.value).toBe(true)

      const afterCardBSnapshot = buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 2_000,
        drillCards: [cardAAfterGood, cardBAfterGood],
      })
      expect(afterCardBSnapshot.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-overdue-a', 'drill-overdue-b'])

      subscriptions[0]!.onNext(afterCardBSnapshot)
      await nextTick()
      expect(live.studio.drillSubmitting.value).toBe(true)
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.projectedDrillDeck.value?.cards[1]?.card.dueAtMs).toBe(cardBAfterGood.dueAtMs)

      // Mutation 2 resolves -> drillComplete === true with BOTH cardA and cardB preserved in ratedCards!
      pendingResolvers[1]!({ ok: true, enabled: true, awardsMastery: false })
      await flushPromises()
      await nextTick()

      expect(live.studio.drillSubmitting.value).toBe(false)
      expect(live.studio.cardIndex.value).toBe(2)
      expect(live.studio.drillComplete.value).toBe(true)
      expect(Object.keys(live.studio.ratedCards.value).sort()).toEqual(['drill-overdue-a', 'drill-overdue-b'])
      expect(live.studio.ratedCards.value['drill-overdue-a']?.rating).toBe('good')
      expect(live.studio.ratedCards.value['drill-overdue-b']?.rating).toBe('good')
      expect(wrapper.find('[data-testid="multimodal-drill-complete"]').exists()).toBe(true)

      wrapper.unmount()
    }

    // ---- Flow 2: Live subscription pushes SM-2 dueAtMs re-sort AFTER mutation resolution + restartDrill() + structural resets ----
    {
      const { cardA: baseA, cardB: baseB } = buildOverdueCards()
      // Give cardA higher initial interval (6d -> +15d on good) and cardB lower (1d -> +6d on good)
      // so after rating BOTH cards, server dueAtMs order is [cardB (+6d), cardA (+15d)] while active order stays [cardA, cardB],
      // proving restartDrill() adopts the fresh SM-2 dueAtMs-sorted order [cardB, cardA]!
      const cardA = { ...baseA, repetitions: 2, intervalDays: 6, stabilityDays: 6 }
      const cardB = { ...baseB, repetitions: 1, intervalDays: 1, stabilityDays: 1 }
      const cardAAfterGood = applySm2RatingToSpec(cardA, 4, BASE_NOW_MS + 1_000)
      const cardBAfterGood = applySm2RatingToSpec(cardB, 4, BASE_NOW_MS + 2_000)
      expect(cardAAfterGood.dueAtMs).toBeGreaterThan(cardB.dueAtMs)
      expect(cardAAfterGood.dueAtMs).toBeGreaterThan(cardBAfterGood.dueAtMs)

      const subscriptions: MockSubscription[] = []
      const client: LiveMultimodalConvexClientLike = {
        onUpdate: (queryRef, args, onNext, onError) => {
          const sub: MockSubscription = {
            queryRef,
            args,
            onNext: onNext as (value: MultimodalStudioLiveStateDto | null) => void,
            onError,
            unsubscribed: false,
          }
          subscriptions.push(sub)
          return () => { sub.unsubscribed = true }
        },
        mutation: async () => ({ ok: true, enabled: true, awardsMastery: false }),
      }

      const live = useLearnM4MultimodalStudioLive({
        learningVoidId: VOID_A_ID,
        blueprintRevisionId: REV_A_ID,
        allowed: true,
        checkingAccess: false,
        initialMode: 'drill',
        convexClient: client,
      })

      subscriptions[0]!.onNext(buildLiveServerSnapshot({ evaluatedAtMs: BASE_NOW_MS, drillCards: [cardA, cardB] }))
      await nextTick()

      const wrapper = mount(MultimodalStudioQuietVoidFolio, {
        props: {
          enabled: live.studio.isEnabled.value,
          checkingAccess: false,
          showBackAction: true,
          studioController: live.studio,
        },
      })

      // Rate cardA (good) -> resolves first -> advances to cardIndex = 1 (cardB)
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-overdue-b')

      // Live subscription pushes re-sorted [cardB, cardA] AFTER mutation resolution -> NO reset!
      const afterCardASnapshot = buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 1_000,
        drillCards: [cardAAfterGood, cardB],
      })
      expect(afterCardASnapshot.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-overdue-b', 'drill-overdue-a'])
      subscriptions[0]!.onNext(afterCardASnapshot)
      await nextTick()

      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-overdue-b')
      expect(live.studio.ratedCards.value['drill-overdue-a']?.rating).toBe('good')
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-a', 'drill-overdue-b'])
      expect(live.studio.projectedDrillDeck.value?.cards[0]?.card.dueAtMs).toBe(cardAAfterGood.dueAtMs)

      // Rate cardB (good) -> resolves -> drillComplete === true
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.drillComplete.value).toBe(true)

      // Live subscription pushes updated cardB (still earlier than cardA: +6d < +15d) AFTER mutation resolution -> NO reset!
      const afterCardBSnapshot = buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 2_000,
        drillCards: [cardAAfterGood, cardBAfterGood],
      })
      expect(afterCardBSnapshot.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-overdue-b', 'drill-overdue-a'])
      subscriptions[0]!.onNext(afterCardBSnapshot)
      await nextTick()

      expect(live.studio.drillComplete.value).toBe(true)
      expect(Object.keys(live.studio.ratedCards.value).sort()).toEqual(['drill-overdue-a', 'drill-overdue-b'])
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-a', 'drill-overdue-b'])
      expect(live.studio.projectedDrillDeck.value?.cards[1]?.card.dueAtMs).toBe(cardBAfterGood.dueAtMs)

      // Clicking restartDrill() adopts the fresh SM-2 dueAtMs-sorted queue order [cardB, cardA]!
      await wrapper.get('[data-testid="multimodal-drill-restart"]').trigger('click')
      await nextTick()
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-b', 'drill-overdue-a'])
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-overdue-b')
      expect(live.studio.drillComplete.value).toBe(false)
      expect(live.studio.ratedCards.value).toEqual({})

      // ---- Structural reset checks: addition, substantive edit, removal, withdrawal ----
      // 1. Adding a new card (cardC) triggers synchronous resetDrillInteractiveState() and adopts fresh order
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)
      expect(live.studio.ratedCards.value['drill-overdue-b']?.rating).toBe('good')

      const cardC = {
        cardId: 'drill-overdue-c',
        conceptId: 'concept-overdue-c',
        conceptLabel: 'Base-Rate Prevalence',
        prompt: 'Why does low prevalence amplify false-positive volume?',
        explanation: 'A large unaffected population multiplies even small false-alarm rates.',
        dueAtMs: BASE_NOW_MS - 1_000,
        stabilityDays: 2,
        easeFactor: 2.5,
        repetitions: 1,
        intervalDays: 2,
      }
      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 3_000,
        drillCards: [cardAAfterGood, cardBAfterGood, cardC],
      }))
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual([
        'drill-overdue-c',
        'drill-overdue-b',
        'drill-overdue-a',
      ])

      // 2. Substantively editing a card prompt (even alongside a dueAtMs reorder) triggers synchronous reset & fresh order!
      await nextTick()
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)

      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 4_000,
        drillCards: [
          { ...cardAAfterGood, dueAtMs: BASE_NOW_MS - 20_000, prompt: 'Edited prompt: derive posterior odds from prior odds.' },
          cardBAfterGood,
          cardC,
        ],
      }))
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual([
        'drill-overdue-a',
        'drill-overdue-c',
        'drill-overdue-b',
      ])

      // 3. Removing a card triggers synchronous resetDrillInteractiveState()
      await nextTick()
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)

      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 5_000,
        drillCards: [cardBAfterGood, cardC],
      }))
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual([
        'drill-overdue-c',
        'drill-overdue-b',
      ])

      // 4. Withdrawing a card triggers synchronous resetDrillInteractiveState()
      await nextTick()
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(live.studio.cardIndex.value).toBe(1)

      subscriptions[0]!.onNext(buildLiveServerSnapshot({
        evaluatedAtMs: BASE_NOW_MS + 6_000,
        drillCards: [{ ...cardBAfterGood, withdrawn: true }, cardC],
      }))
      expect(live.studio.cardIndex.value).toBe(0)
      expect(live.studio.ratedCards.value).toEqual({})
      expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-overdue-c'])

      wrapper.unmount()
    }
  })
})
