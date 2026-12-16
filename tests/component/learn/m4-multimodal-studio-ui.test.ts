import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  computeMaintenanceDrillNextReview,
  projectPublicMilestoneLecture,
  projectPublicOralTeachBackFeedback,
  projectPublicOralTeachBackPrompt,
  type ActiveViewingVideoLesson,
  type AudioMilestoneLecture,
  type AudioMilestoneQuotaInput,
  type M3BillingEntitlementSnapshot,
  type MaintenanceDrillCandidate,
  type OralTeachBackFeedback,
  type OralTeachBackPrompt,
} from '~~/shared/learn-m4-multimodal-voids'
import MultimodalStudioQuietVoidFolio from '~/components/learn-v2/multimodal/MultimodalStudioQuietVoidFolio.vue'
import { useLearnM4MultimodalStudio } from '~/composables/useLearnM4MultimodalStudio'
import {
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED,
  MultimodalStudioQuietVoidFolioEntry,
} from '~/lib/learn-m4-multimodal-entry'
import {
  MULTIMODAL_DRILL_SUPPRESSED_TITLE,
  MULTIMODAL_UNGRADED_LABEL,
  assertCombinedMultimodalStandard20Clean,
  computeMultimodalStudioFingerprint,
  projectSafeMilestoneLecture,
  projectSafeOralTeachBackFeedback,
  projectSafeOralTeachBackPrompt,
  type MultimodalAudioChapterInput,
  type MultimodalAudioMediaAdapter,
  type MultimodalDrillCardInputRecord,
  type MultimodalSlideGuideEnvelope,
  type MultimodalStudioMode,
} from '~/utils/learn-m4-multimodal-ui'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BASE_NOW_MS = 1_765_800_000_000
const SOURCE_URL_1 = 'https://openstax.org/details/books/introductory-statistics-2e'
const SOURCE_URL_2 = 'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022'

function buildStudioEntitlement(tier: 'studio' | 'free' = 'studio'): M3BillingEntitlementSnapshot {
  if (tier === 'free') {
    return {
      policyVersion: 'learn-v2.m3-billing.v1',
      effectiveTier: 'free',
      displayName: 'Explorer',
      subscriptionStatus: 'free_default',
      reason: 'server_owned_free_default',
      isPaidActive: false,
      provider: null,
      billingInterval: null,
      cancelAtPeriodEnd: false,
      currentPeriodEndAt: null,
      evaluatedAt: BASE_NOW_MS,
      maxActiveSubjects: 2,
      effectivePortfolioSubjectCeiling: 2,
      dailyHostedTutorTurns: 25,
      allowedHarnessLanes: ['web_open_weight'],
      managedFrontierReasoningAllowed: false,
      audioOverviewsAllowed: false,
      oralDefensePacksAllowed: false,
    }
  }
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

function buildQuotaInput(overrides: Partial<AudioMilestoneQuotaInput> = {}): AudioMilestoneQuotaInput {
  return {
    entitlement: overrides.entitlement !== undefined ? overrides.entitlement : buildStudioEntitlement('studio'),
    requestedDurationMinutes: overrides.requestedDurationMinutes ?? 9,
    studioIncludedMinutesLimit: overrides.studioIncludedMinutesLimit ?? 120,
    studioMinutesUsedThisPeriod: overrides.studioMinutesUsedThisPeriod ?? 36,
    mediaPackRemainingMinutes: overrides.mediaPackRemainingMinutes ?? 0,
  }
}

function buildSampleAudioLecture(tier: 'T0' | 'T1' | 'T2' = 'T0'): AudioMilestoneLecture {
  const isRights = tier !== 'T2'
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: 'lec-bayes-m2',
    subjectId: 'subj-probability',
    milestoneId: 'ms-base-rate',
    title: 'Why Rare Base Rates Outweigh High Test Sensitivity',
    summary: 'Two-host grounded walkthrough connecting prior prevalence, Bayes odds form, and sequential evidence updates.',
    conceptIds: ['base-rate-dominance', 'bayes-odds-form', 'specificity-leverage'],
    provenanceTier: tier,
    rightsDependent: isRights,
    sourceDependencies: isRights
      ? [
          {
            canonicalUrl: SOURCE_URL_1,
            license: 'CC-BY-4.0',
            attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
          },
          {
            canonicalUrl: SOURCE_URL_2,
            license: 'CC-BY-4.0',
            attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
          },
        ]
      : [],
    targetDurationMinutes: 9,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    audioUrl: isRights ? 'https://media.budds.example.org/audio/bayes-m2.mp3' : null,
    transcriptSegments: [
      {
        segmentIndex: 0,
        speaker: 'host_a',
        startSeconds: 0,
        endSeconds: 52,
        text: 'Suppose a screening test catches 95% of true cases and raises a false alarm 5% of the time.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_1] } : {}),
      },
      {
        segmentIndex: 1,
        speaker: 'host_b',
        startSeconds: 52,
        endSeconds: 105,
        text: 'At 1% prevalence, the 99 unaffected cases generate nearly five times as many false alarms as true positives.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_1] } : {}),
      },
      {
        segmentIndex: 2,
        speaker: 'host_a',
        startSeconds: 105,
        endSeconds: 210,
        text: 'Rewriting Bayes rule in odds form gives posterior odds equal to prior odds multiplied by the likelihood ratio.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_2] } : {}),
      },
    ],
  }
}

function buildSampleChapters(): MultimodalAudioChapterInput[] {
  return [
    { id: 'ch-1', title: 'The base-rate puzzle', startSeconds: 0, endSeconds: 105 },
    { id: 'ch-2', title: 'Reading Bayes in odds form', startSeconds: 105, endSeconds: 210 },
  ]
}

function buildSampleSlideGuide(tier: 'T0' | 'T1' | 'T2' = 'T0'): MultimodalSlideGuideEnvelope {
  const isRights = tier !== 'T2'
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    guideId: 'guide-bayes-m2',
    title: 'Visual Guide to Bayesian Prior Updating',
    summary: 'Three conceptual frames connecting prior prevalence, natural frequencies, and odds multiplication.',
    provenanceTier: tier,
    rightsDependent: isRights,
    sourceDependencies: isRights
      ? [
          {
            canonicalUrl: SOURCE_URL_1,
            license: 'CC-BY-4.0',
            attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
          },
          {
            canonicalUrl: SOURCE_URL_2,
            license: 'CC-BY-4.0',
            attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
          },
        ]
      : [],
    awardsMastery: false,
    slides: [
      {
        slideId: 'slide-1',
        shortTitle: 'Prior vs. posterior',
        title: 'Separating Prior Prevalence from Evidence Strength',
        focalHeading: 'Two directions of conditioning',
        focalExpression: 'P(E | H) != P(H | E)',
        diagramItems: [
          { id: 'd-1', label: 'Forward sensitivity', value: '95.0%', detail: 'Fixed test property', emphasis: 'secondary' },
          { id: 'd-2', label: 'Inverse posterior', value: '16.1%', detail: 'Depends on 1% base rate', emphasis: 'primary' },
        ],
        takeaways: [
          'Sensitivity P(E | H) does not depend on population prevalence.',
          'Posterior probability P(H | E) shifts strongly with base-rate prevalence.',
        ],
        speakerNotes: 'Contrast both directions of conditioning so learners spot the base-rate inversion trap immediately.',
        fallbackText: 'Forward sensitivity stays at 95% while inverse posterior drops to 16.1% at 1% prevalence.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_1] } : {}),
      },
      {
        slideId: 'slide-2',
        shortTitle: 'Odds & likelihood ratio',
        title: 'Odds Form of Bayes Rule & Likelihood Ratios',
        focalHeading: 'Multiplicative odds update',
        focalExpression: 'Posterior Odds = Prior Odds x LR',
        diagramItems: [
          { id: 'd-3', label: '1. Prior odds', value: '1 : 99', detail: 'P(H) = 1.0%', emphasis: 'neutral' },
          { id: 'd-4', label: '2. Likelihood ratio', value: 'LR = 19', detail: '0.95 / 0.05', emphasis: 'secondary' },
          { id: 'd-5', label: '3. Posterior odds', value: '19 : 99', detail: 'P(H | E) ~ 16.1%', emphasis: 'primary' },
        ],
        takeaways: [
          'Odds form separates base-rate prevalence cleanly from test strength.',
          'Converting odds 19:99 to probability gives 19 / 118, roughly 16.1%.',
        ],
        speakerNotes: 'Walk through the three boxes left to right to show why odds multiplication avoids repeated denominator algebra.',
        fallbackText: 'Prior odds 1:99 multiplied by likelihood ratio 19 yields posterior odds 19:99, or 16.1%.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_2] } : {}),
      },
      {
        slideId: 'slide-3',
        shortTitle: 'Independence check',
        title: 'Guarding Against Shared-Noise Double Counting',
        focalHeading: 'Conditional independence check',
        diagramItems: [
          { id: 'd-6', label: 'Independent signals', value: 'LR1 x LR2', detail: 'Valid sequential chaining', emphasis: 'primary' },
          { id: 'd-7', label: 'Shared artifact U', value: 'Overcounts', detail: 'Do not multiply naively', emphasis: 'secondary' },
        ],
        takeaways: [
          'Chaining LR1 x LR2 requires conditional independence given H and not-H.',
          'Shared calibration drift reduces the true combined likelihood ratio.',
        ],
        speakerNotes: 'Remind learners to inspect measurement independence before chaining consecutive updates.',
        fallbackText: 'Independent sensors permit multiplying likelihood ratios; shared noise breaks independence.',
        ...(isRights ? { citedSourceUrls: [SOURCE_URL_2] } : {}),
      },
    ],
  }
}

function buildSampleActiveViewingLesson(): ActiveViewingVideoLesson {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: 'av-bayes-1',
    title: 'Active Viewing: Natural Frequency Trees',
    conceptIds: ['base-rate-dominance', 'natural-frequencies'],
    videoUrl: 'https://video.budds.example.org/lessons/frequency-trees',
    durationSeconds: 240,
    captionTrack: {
      language: 'en-US',
      cues: [
        { startSeconds: 0, endSeconds: 80, text: 'Start with 1,000 people: 10 have the condition and 990 do not.' },
        { startSeconds: 80, endSeconds: 160, text: 'Combine the 9.5 true flags and 49.5 false alarms into 59 total positive results.' },
      ],
    },
    accessibleTranscript: 'Start with 1,000 people at 1% prevalence. Ten carry the condition and produce 9.5 positive flags while 990 unaffected people produce 49.5 false alarms.',
    preWatchPredictionPrompt: 'Before watching, estimate how many of 59 positive flags are true positives at 1% prevalence.',
    takeawaysPrompt: 'Summarize why natural counts make the denominator transparent.',
    uncertaintyPrompt: 'Note one scenario where base-rate estimates are uncertain.',
    freshTransferPrompt: 'Apply a 1,000-case frequency tree to a 2% prevalence screening scenario.',
    textOnlyFallbackSummary: 'A 1,000-case frequency tree turns conditional probabilities into counts: 9.5 true positives out of 59 positive flags.',
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL_1,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
      },
    ],
    awardsMastery: false,
  }
}

function buildDrillCandidate(overrides: Partial<MaintenanceDrillCandidate> & { cardId: string, conceptId: string }): MaintenanceDrillCandidate {
  const isRights = (overrides.provenanceTier ?? 'T0') !== 'T2'
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill',
    cardId: overrides.cardId,
    conceptId: overrides.conceptId,
    masteryRung: overrides.masteryRung ?? 'retained',
    evidenceAvailability: overrides.evidenceAvailability ?? 'available',
    prompt: overrides.prompt ?? 'Why can a 95%-sensitive test still yield fewer than 1 in 5 true positives at 1% prevalence?',
    estimatedSeconds: overrides.estimatedSeconds ?? 40,
    dueAtMs: overrides.dueAtMs ?? BASE_NOW_MS - 3_600_000,
    stabilityDays: overrides.stabilityDays ?? 6,
    easeFactor: overrides.easeFactor ?? 2.5,
    repetitions: overrides.repetitions ?? 2,
    intervalDays: overrides.intervalDays ?? 6,
    provenanceTier: overrides.provenanceTier ?? 'T0',
    rightsDependent: overrides.rightsDependent ?? isRights,
    sourceDependencies: overrides.sourceDependencies ?? (isRights
      ? [
          {
            canonicalUrl: SOURCE_URL_1,
            license: 'CC-BY-4.0',
            attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
          },
        ]
      : []),
    awardsMastery: false,
  }
}

function buildSampleDrillItems(): MultimodalDrillCardInputRecord[] {
  return [
    {
      card: buildDrillCandidate({
        cardId: 'card-base-rate',
        conceptId: 'base-rate-dominance',
        masteryRung: 'retained',
        dueAtMs: BASE_NOW_MS - 7_200_000,
        repetitions: 1,
        intervalDays: 1,
        easeFactor: 2.5,
      }),
      conceptLabel: 'Base-rate dominance',
      explanation: 'Because 99% of tested cases do not carry the condition, a 5% false-alarm rate generates ~49.5 false alarms versus ~9.5 true positives.',
    },
    {
      card: buildDrillCandidate({
        cardId: 'card-odds-form',
        conceptId: 'bayes-odds-form',
        masteryRung: 'independent',
        dueAtMs: BASE_NOW_MS - 3_600_000,
        repetitions: 2,
        intervalDays: 6,
        easeFactor: 2.5,
        prompt: 'How do prior odds of 1:99 update after observing evidence with likelihood ratio 19?',
        sourceDependencies: [
          {
            canonicalUrl: SOURCE_URL_2,
            license: 'CC-BY-4.0',
            attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
          },
        ],
      }),
      conceptLabel: 'Bayes odds form',
      explanation: 'Multiply prior odds by the likelihood ratio: (1:99) x 19 = 19:99, which corresponds to 19 / 118 or ~16.1%.',
    },
  ]
}

function buildSampleOralPrompt(): OralTeachBackPrompt {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    promptId: 'oral-bayes-1',
    conceptId: 'base-rate-dominance',
    title: 'Explain Base-Rate Dominance Aloud',
    prompt: 'In 60 seconds, explain in your own words why reducing false alarms matters more than small sensitivity gains when prevalence is rare.',
    targetDurationSeconds: 60,
    supportsTranscriptFallback: true,
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL_1,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
      },
    ],
  }
}

function buildSampleOralFeedback(): OralTeachBackFeedback {
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    feedbackId: 'oral-fb-1',
    promptId: 'oral-bayes-1',
    conceptId: 'base-rate-dominance',
    intelligibilityBand: 'clear',
    organizationBand: 'well_structured',
    conceptCoverageNotes: ['Clearly separated prevalence from test sensitivity.'],
    followUpPrompt: 'How does a second independent test shift posterior odds further?',
    transcriptExcerpt: 'When prevalence is one percent, false positives dominate the denominator.',
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: SOURCE_URL_1,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
      },
    ],
  }
}

function mountFolio(overrides: Partial<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  audioLecture: unknown
  audioChapters: MultimodalAudioChapterInput[] | null
  slideGuide: unknown
  activeViewingLesson: unknown
  drillItems: readonly unknown[] | null
  oralTeachBackPrompt: unknown
  oralTeachBackFeedback: unknown
  quotaInput: AudioMilestoneQuotaInput | null
  withdrawnCanonicalUrls: ReadonlySet<string> | ReadonlyArray<string> | null
  subjectTitle: string | null
  milestoneTitle: string | null
  initialMode: MultimodalStudioMode
  nowMs: number
  playbackTickMs: number
  mediaAdapter: MultimodalAudioMediaAdapter | null
}> = {}) {
  return mount(MultimodalStudioQuietVoidFolio, {
    attachTo: document.body,
    props: {
      enabled: overrides.enabled ?? true,
      checkingAccess: overrides.checkingAccess ?? false,
      showBackAction: overrides.showBackAction ?? true,
      audioLecture: overrides.audioLecture !== undefined ? overrides.audioLecture : buildSampleAudioLecture('T0'),
      audioChapters: overrides.audioChapters !== undefined ? overrides.audioChapters : buildSampleChapters(),
      slideGuide: overrides.slideGuide !== undefined ? overrides.slideGuide : buildSampleSlideGuide('T0'),
      activeViewingLesson: overrides.activeViewingLesson ?? null,
      drillItems: overrides.drillItems !== undefined ? overrides.drillItems : buildSampleDrillItems(),
      oralTeachBackPrompt: overrides.oralTeachBackPrompt ?? null,
      oralTeachBackFeedback: overrides.oralTeachBackFeedback ?? null,
      quotaInput: overrides.quotaInput !== undefined ? overrides.quotaInput : buildQuotaInput(),
      withdrawnCanonicalUrls: overrides.withdrawnCanonicalUrls ?? null,
      subjectTitle: overrides.subjectTitle !== undefined ? overrides.subjectTitle : 'Probability & Bayesian Reasoning',
      milestoneTitle: overrides.milestoneTitle !== undefined ? overrides.milestoneTitle : 'Milestone 2 · Updating Priors Under Base-Rate Shifts',
      initialMode: overrides.initialMode ?? 'audio',
      nowMs: overrides.nowMs ?? BASE_NOW_MS,
      playbackTickMs: overrides.playbackTickMs ?? 100,
      mediaAdapter: overrides.mediaAdapter ?? null,
    },
  })
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('M4-05C Multimodal Studio Void UI (Concept 1 — Quiet Void Folio)', () => {
  describe('Default-off tree-shaking seam, static guardrails & CI env parity (G-02 / G-07 / G-08)', () => {
    it('keeps entry seam strictly default-off with null component export', () => {
      expect(LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED).toBe(false)
      expect(MultimodalStudioQuietVoidFolioEntry).toBeNull()
    })

    it('renders nothing when enabled is false and wipes hydrated state & timers synchronously on true -> false', () => {
      const wrapperOff = mountFolio({ enabled: false })
      expect(wrapperOff.find('[data-testid="multimodal-quiet-void-folio"]').exists()).toBe(false)
      expect(wrapperOff.findAll('button, input, section')).toHaveLength(0)

      vi.useFakeTimers()
      const enabledRef = ref(true)
      const checkingRef = ref(false)
      const lectureRef = ref<unknown>(buildSampleAudioLecture('T0'))
      let adapterSrc: string | null = null
      const pauseMock = vi.fn()
      const loadMock = vi.fn()
      const playMock = vi.fn(() => Promise.resolve())

      const ctrl = useLearnM4MultimodalStudio({
        enabled: enabledRef,
        checkingAccess: checkingRef,
        audioLecture: lectureRef,
        audioChapters: buildSampleChapters(),
        slideGuide: buildSampleSlideGuide('T0'),
        drillItems: buildSampleDrillItems(),
        quotaInput: buildQuotaInput(),
        subjectTitle: 'Custom Probability Track',
        milestoneTitle: 'Custom Milestone Heading',
        nowMs: BASE_NOW_MS,
        mediaAdapter: {
          getSrc: () => adapterSrc,
          setSrc: (src) => { adapterSrc = src },
          setCurrentTime: vi.fn(),
          setPlaybackRate: vi.fn(),
          play: playMock,
          pause: pauseMock,
          load: loadMock,
        },
      })

      ctrl.togglePlayback()
      expect(playMock).toHaveBeenCalledTimes(1)
      expect(ctrl.isPlaying.value).toBe(true)
      expect(ctrl.templateFingerprint.value).toMatch(/^msfp_[0-9a-f]{32}$/)
      const epochBefore = ctrl.controllerEpoch.value

      // Synchronous true -> false flip stops playback, clears media source, and wipes all hydrated state
      enabledRef.value = false
      expect(ctrl.lifecycle.value).toBe('disabled')
      expect(ctrl.isPlaying.value).toBe(false)
      expect(pauseMock).toHaveBeenCalled()
      expect(loadMock).toHaveBeenCalled()
      expect(adapterSrc).toBeNull()
      expect(ctrl.projectedLecture.value).toBeNull()
      expect(ctrl.projectedSlideGuide.value).toBeNull()
      expect(ctrl.projectedDrillDeck.value).toBeNull()
      expect(ctrl.templateFingerprint.value).toBe('')
      expect(ctrl.liveAnnouncement.value).toBe('')
      expect(ctrl.safeSubjectTitle.value).not.toContain('Custom Probability Track')
      expect(ctrl.safeMilestoneTitle.value).not.toContain('Custom Milestone Heading')
      expect(ctrl.controllerEpoch.value).toBeGreaterThan(epochBefore)

      vi.advanceTimersByTime(500)
      expect(ctrl.currentSeconds.value).toBe(0)
      expect(ctrl.isPlaying.value).toBe(false)
    })

    it('enforces zero optional boolean props, zero 100vh/100dvh, zero role=tablist, zero raw hex, zero <style>, and zero Math.random', () => {
      const componentsDir = resolve(REPO_ROOT, 'app/components/learn-v2/multimodal')
      const vueFiles = readdirSync(componentsDir)
        .filter(name => name.endsWith('.vue'))
        .sort()
        .map(name => resolve(componentsDir, name))
      expect(vueFiles).toHaveLength(4)

      for (const filePath of vueFiles) {
        const source = readFileSync(filePath, 'utf8')
        expect(source, filePath).not.toMatch(/\?\s*:\s*boolean\b/u)
        expect(source, filePath).not.toMatch(/100d?vh|min-h-screen|h-screen/u)
        expect(source, filePath).not.toMatch(/role=["']tablist["']/u)
        expect(source, filePath).not.toMatch(/<style\b/iu)
        expect(source, filePath).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/iu)
      }

      const logicFiles = [
        resolve(REPO_ROOT, 'app/composables/useLearnM4MultimodalStudio.ts'),
        resolve(REPO_ROOT, 'app/utils/learn-m4-multimodal-ui.ts'),
        resolve(REPO_ROOT, 'app/lib/learn-m4-multimodal-entry.ts'),
      ]
      for (const filePath of logicFiles) {
        const source = readFileSync(filePath, 'utf8')
        const codeOnly = source
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/^\s*\/\/.*$/gmu, '')
        expect(codeOnly, filePath).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
      }
    })

    it('operates cleanly with CI NUXT_PUBLIC_CONVEX_URL parity (empty runtime config URL)', () => {
      const prev = process.env.NUXT_PUBLIC_CONVEX_URL
      process.env.NUXT_PUBLIC_CONVEX_URL = ''
      try {
        const wrapper = mountFolio()
        expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('ready')
        expect(wrapper.get('[data-testid="multimodal-ungraded-pill"]').text()).toBe(MULTIMODAL_UNGRADED_LABEL)
      }
      finally {
        if (prev === undefined) delete process.env.NUXT_PUBLIC_CONVEX_URL
        else process.env.NUXT_PUBLIC_CONVEX_URL = prev
      }
    })
  })

  describe('Artifact 1: Audio-Synced Concept Brief (MultimodalAudioBriefPane)', () => {
    it('supports playback, -15s/+15s, scrubbing, cue click, playback speed, citation focus, and oral teach-back disclosure', async () => {
      vi.useFakeTimers()
      const wrapper = mountFolio({
        oralTeachBackPrompt: buildSampleOralPrompt(),
        oralTeachBackFeedback: buildSampleOralFeedback(),
        playbackTickMs: 100,
      })

      expect(wrapper.get('[data-testid="multimodal-provenance-pill"]').text()).toContain('T0 · Source-checked')
      expect(wrapper.get('[data-testid="multimodal-ungraded-pill"]').text()).toBe(MULTIMODAL_UNGRADED_LABEL)
      expect(wrapper.get('[data-testid="multimodal-quota-pill"]').text()).toContain('84 / 120 min remaining · Studio')
      expect(wrapper.findAll('[role="tablist"]')).toHaveLength(0)

      const audioEl = wrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      const playSpy = vi.spyOn(audioEl, 'play').mockImplementation(() => Promise.resolve())
      const pauseSpy = vi.spyOn(audioEl, 'pause').mockImplementation(() => undefined)
      expect(audioEl.getAttribute('preload')).toBe('none')
      expect(audioEl.getAttribute('src')).toBe('https://media.budds.example.org/audio/bayes-m2.mp3')

      // Cue click seeks directly to segment 2 (105s) and highlights it
      await wrapper.get('[data-testid="multimodal-audio-cue-btn-2"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-cue-2"]').attributes('data-active')).toBe('true')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:45')
      expect(wrapper.get('[data-testid="multimodal-live-region"]').text()).toContain('01:45')
      expect(audioEl.currentTime).toBe(105)

      // Skip forward +15s -> 120s (02:00), skip back -15s -> 105s (01:45)
      await wrapper.get('[data-testid="multimodal-audio-skip-forward"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('02:00')
      expect(audioEl.currentTime).toBe(120)
      await wrapper.get('[data-testid="multimodal-audio-skip-back"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:45')
      expect(audioEl.currentTime).toBe(105)

      // Set playback speed to 1.5x and play -> real <audio> element receives playbackRate, currentTime, and play()
      await wrapper.get('[data-testid="multimodal-audio-speed-1.5"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-speed-1.5"]').attributes('aria-pressed')).toBe('true')
      expect(audioEl.playbackRate).toBe(1.5)
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Pause')
      expect(playSpy).toHaveBeenCalledTimes(1)

      // Media timeupdate advances synced readout & transcript highlight cleanly (108s = 01:48)
      audioEl.currentTime = 108
      audioEl.dispatchEvent(new Event('timeupdate'))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:48')

      // Scrub to 60s -> updates audioEl.currentTime and highlights segment 1 (52..105)
      await wrapper.get('[data-testid="multimodal-audio-scrubber"]').setValue('60')
      expect(audioEl.currentTime).toBe(60)
      expect(wrapper.get('[data-testid="multimodal-audio-cue-1"]').attributes('data-active')).toBe('true')

      // Pause cleanly invokes audioEl.pause()
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(pauseSpy).toHaveBeenCalled()
      expect(wrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Play')

      // Ended event stops playback and announces completion
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(wrapper.vm.controller.isPlaying.value).toBe(true)
      audioEl.dispatchEvent(new Event('ended'))
      await nextTick()
      expect(wrapper.vm.controller.isPlaying.value).toBe(false)
      expect(wrapper.get('[data-testid="multimodal-live-region"]').text()).toContain('completed')

      // Click citation [2] -> opens Sources disclosure and highlights citation 2
      await wrapper.get('[data-testid="multimodal-audio-cite-2-2"]').trigger('click')
      const sourcesDetails = wrapper.get('[data-testid="multimodal-audio-sources"]').element as HTMLDetailsElement
      expect(sourcesDetails.open).toBe(true)
      expect(wrapper.get('[data-citation-id="2"]').attributes('data-highlighted')).toBe('true')

      // Oral teach-back disclosure renders projected prompt & feedback
      expect(wrapper.get('[data-testid="multimodal-oral-teach-back"]').text()).toContain('Explain Base-Rate Dominance Aloud')
      expect(wrapper.get('[data-testid="multimodal-oral-feedback"]').text()).toContain('Clearly separated prevalence')
    })

    it('strictly disables Play & transport CTAs when checkingAccess is true (pending_access) or quotaExceeded is true (G-06 / G-08)', async () => {
      vi.useFakeTimers()
      // 1. pending_access disables primary Play and all transport controls
      const pendingWrapper = mountFolio({ checkingAccess: true })
      expect(pendingWrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('pending_access')
      expect(pendingWrapper.get('[data-testid="multimodal-quota-pill"]').text()).toContain('Checking access')
      expect(pendingWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
      expect(pendingWrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Checking access')
      expect(pendingWrapper.get('[data-testid="multimodal-audio-skip-back"]').attributes('disabled')).toBeDefined()
      expect(pendingWrapper.get('[data-testid="multimodal-audio-skip-forward"]').attributes('disabled')).toBeDefined()
      expect(pendingWrapper.get('[data-testid="multimodal-audio-scrubber"]').attributes('disabled')).toBeDefined()

      // Clicking disabled Play cannot start playback
      await pendingWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(pendingWrapper.vm.controller.isPlaying.value).toBe(false)

      // Unlocking access enables Play; re-entering pending_access stops active playback immediately
      await pendingWrapper.setProps({ checkingAccess: false })
      await pendingWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(pendingWrapper.vm.controller.isPlaying.value).toBe(true)
      await pendingWrapper.setProps({ checkingAccess: true })
      expect(pendingWrapper.vm.controller.isPlaying.value).toBe(false)
      expect(pendingWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()

      // 2. Studio quota exceeded (120 / 120 min used) disables Play while keeping transcript & other modes accessible
      const quotaExceededWrapper = mountFolio({
        quotaInput: buildQuotaInput({ studioMinutesUsedThisPeriod: 120 }),
      })
      expect(quotaExceededWrapper.get('[data-testid="multimodal-quota-pill"]').text()).toContain('Quota exceeded')
      expect(quotaExceededWrapper.get('[data-testid="multimodal-quota-banner"]').text()).toContain('Monthly Studio audio quota exceeded')
      expect(quotaExceededWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
      expect(quotaExceededWrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Quota exceeded')
      expect(quotaExceededWrapper.get('[data-testid="multimodal-audio-transcript"]').text()).toContain('Suppose a screening test')

      // 3. Free tier without media pack maps distinct truthful reason ('Studio tier or media pack required')
      const freeTierWrapper = mountFolio({
        quotaInput: buildQuotaInput({ entitlement: buildStudioEntitlement('free'), mediaPackRemainingMinutes: 0 }),
      })
      expect(freeTierWrapper.get('[data-testid="multimodal-quota-banner"]').text()).toContain('Studio tier or media pack required')
      expect(freeTierWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
      expect(freeTierWrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Studio required')
      expect(freeTierWrapper.get('[data-testid="multimodal-audio-element"]').attributes('src')).toBeUndefined()
    })

    it('binds Studio audio quota authorization strictly to projected lecture duration and stops playback on live lecture swap or quota drop (Invariant 2)', async () => {
      // 1. 9-minute (540s) lecture with only 2 remaining Studio minutes & quotaInput.requestedDurationMinutes: 2 MUST NOT play
      const underAuthorizedWrapper = mountFolio({
        audioLecture: buildSampleAudioLecture('T0'), // targetDurationMinutes: 9 (540s)
        quotaInput: buildQuotaInput({
          requestedDurationMinutes: 2,
          studioIncludedMinutesLimit: 120,
          studioMinutesUsedThisPeriod: 118, // only 2 minutes remaining
        }),
      })

      expect(underAuthorizedWrapper.vm.controller.quotaView.value.canPlayAudio).toBe(false)
      expect(underAuthorizedWrapper.vm.controller.audioPlaybackDisabled.value).toBe(true)
      expect(underAuthorizedWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
      expect(underAuthorizedWrapper.get('[data-testid="multimodal-quota-banner"]').text()).toContain('Monthly Studio audio quota exceeded')
      expect(underAuthorizedWrapper.get('[data-testid="multimodal-audio-element"]').attributes('src')).toBeUndefined()
      expect(underAuthorizedWrapper.html()).not.toContain('media.budds.example.org')

      await underAuthorizedWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      underAuthorizedWrapper.vm.controller.togglePlayback()
      expect(underAuthorizedWrapper.vm.controller.isPlaying.value).toBe(false)

      // 2. 9-minute lecture with ample remaining minutes (84 min) but mismatched requestedDurationMinutes: 2 MUST NOT play
      const mismatchedWrapper = mountFolio({
        audioLecture: buildSampleAudioLecture('T0'),
        quotaInput: buildQuotaInput({
          requestedDurationMinutes: 2,
          studioIncludedMinutesLimit: 120,
          studioMinutesUsedThisPeriod: 36,
        }),
      })
      expect(mismatchedWrapper.vm.controller.quotaView.value.canPlayAudio).toBe(false)
      expect(mismatchedWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
      expect(mismatchedWrapper.get('[data-testid="multimodal-quota-banner"]').text()).toContain('Audio quota authorization mismatch')
      expect(mismatchedWrapper.get('[data-testid="multimodal-audio-element"]').attributes('src')).toBeUndefined()
      mismatchedWrapper.vm.controller.togglePlayback()
      expect(mismatchedWrapper.vm.controller.isPlaying.value).toBe(false)

      // 3. Live lecture swap from an authorized 2-min lecture to a 9-min lecture synchronously stops playback & strips <audio> src
      const shortLecture = buildSampleAudioLecture('T0')
      shortLecture.lectureId = 'lec-bayes-short-2m'
      shortLecture.targetDurationMinutes = 2
      shortLecture.audioUrl = 'https://media.budds.example.org/audio/bayes-2m.mp3'
      shortLecture.transcriptSegments = [
        {
          segmentIndex: 0,
          speaker: 'host_a',
          startSeconds: 0,
          endSeconds: 60,
          text: 'At 1% prevalence, false positives outnumber true positives roughly five to one.',
          citedSourceUrls: [SOURCE_URL_1],
        },
        {
          segmentIndex: 1,
          speaker: 'host_b',
          startSeconds: 60,
          endSeconds: 115,
          text: 'Odds multiplication shows why specificity drives rare-event precision.',
          citedSourceUrls: [SOURCE_URL_2],
        },
      ]

      const swapWrapper = mountFolio({
        audioLecture: shortLecture,
        audioChapters: [{ id: 'ch-short', title: 'Short overview', startSeconds: 0, endSeconds: 115 }],
        quotaInput: buildQuotaInput({
          requestedDurationMinutes: 2,
          studioIncludedMinutesLimit: 120,
          studioMinutesUsedThisPeriod: 118, // 2 min remaining: enough for 2-min lecture, NOT 9-min lecture
        }),
      })

      const swapAudioEl = swapWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      const playSpy = vi.spyOn(swapAudioEl, 'play').mockImplementation(() => Promise.resolve())
      const pauseSpy = vi.spyOn(swapAudioEl, 'pause').mockImplementation(() => undefined)
      const loadSpy = vi.spyOn(swapAudioEl, 'load').mockImplementation(() => undefined)

      expect(swapWrapper.vm.controller.quotaView.value.canPlayAudio).toBe(true)
      expect(swapAudioEl.getAttribute('src')).toBe('https://media.budds.example.org/audio/bayes-2m.mp3')
      await swapWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(playSpy).toHaveBeenCalledTimes(1)
      expect(swapWrapper.vm.controller.isPlaying.value).toBe(true)

      // Swap live to the 9-minute lecture -> synchronously stops playback, strips src, calls load()
      await swapWrapper.setProps({
        audioLecture: buildSampleAudioLecture('T0'),
        audioChapters: buildSampleChapters(),
      })
      expect(swapWrapper.vm.controller.isPlaying.value).toBe(false)
      expect(swapWrapper.vm.controller.quotaView.value.canPlayAudio).toBe(false)
      expect(pauseSpy).toHaveBeenCalled()
      expect(loadSpy).toHaveBeenCalled()
      expect(swapAudioEl.getAttribute('src')).toBeNull()
      expect(swapWrapper.html()).not.toContain('media.budds.example.org')
      expect(swapWrapper.get('[data-testid="multimodal-audio-play"]').attributes('disabled')).toBeDefined()
    })

    it('disables playback without synthetic timer simulation when audioUrl is null while keeping synced transcript and chapters accessible (Invariant 4)', async () => {
      vi.useFakeTimers()
      const nullUrlLecture = buildSampleAudioLecture('T0')
      nullUrlLecture.audioUrl = null

      const wrapper = mountFolio({
        audioLecture: nullUrlLecture,
        audioChapters: buildSampleChapters(),
        quotaInput: buildQuotaInput(),
      })

      expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('ready')
      expect(wrapper.vm.controller.quotaView.value.canPlayAudio).toBe(true)
      expect(wrapper.vm.controller.authorizedAudioUrl.value).toBeNull()
      expect(wrapper.vm.controller.audioPlaybackDisabled.value).toBe(true)

      const audioEl = wrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      expect(audioEl.getAttribute('src')).toBeNull()

      const playBtn = wrapper.get('[data-testid="multimodal-audio-play"]')
      expect(playBtn.attributes('disabled')).toBeDefined()
      expect(playBtn.attributes('aria-disabled')).toBe('true')

      // Attempting playback via click or controller does NOT start simulated playback or advance time
      await playBtn.trigger('click')
      wrapper.vm.controller.togglePlayback()
      vi.advanceTimersByTime(5_000)

      expect(wrapper.vm.controller.isPlaying.value).toBe(false)
      expect(wrapper.vm.controller.currentSeconds.value).toBe(0)
      expect(wrapper.vm.controller.liveAnnouncement.value).not.toContain('Playing audio brief')

      // Synced transcript cues & chapter navigation remain fully accessible
      await wrapper.get('[data-testid="multimodal-audio-cue-btn-2"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-cue-2"]').attributes('data-active')).toBe('true')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:45')
      expect(wrapper.vm.controller.isPlaying.value).toBe(false)
    })

    it('synchronously pauses, strips src, and calls load() on <audio> across withdrawal, enabled=false, quota exceeded, mode switch, and rejected play() (Invariant 4)', async () => {
      // 1. Rejected HTMLAudioElement.play() fails gracefully without crashing or unhandled rejection
      const rejectWrapper = mountFolio()
      const rejectAudioEl = rejectWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      vi.spyOn(rejectAudioEl, 'play').mockImplementation(() => Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError')))
      vi.spyOn(rejectAudioEl, 'pause').mockImplementation(() => undefined)
      await rejectWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      await Promise.resolve()
      await nextTick()
      expect(rejectWrapper.vm.controller.isPlaying.value).toBe(false)
      expect(rejectWrapper.get('[data-testid="multimodal-live-region"]').text()).toContain('synced transcript remains ready')

      // 2. Canonical rights withdrawal synchronously calls pause(), removes src, calls load(), leaving ZERO audioUrl in DOM
      const withdrawWrapper = mountFolio()
      const withdrawAudioEl = withdrawWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      vi.spyOn(withdrawAudioEl, 'play').mockImplementation(() => Promise.resolve())
      const withdrawPauseSpy = vi.spyOn(withdrawAudioEl, 'pause').mockImplementation(() => undefined)
      const withdrawLoadSpy = vi.spyOn(withdrawAudioEl, 'load').mockImplementation(() => undefined)
      expect(withdrawAudioEl.getAttribute('src')).toBe('https://media.budds.example.org/audio/bayes-m2.mp3')

      await withdrawWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(withdrawWrapper.vm.controller.isPlaying.value).toBe(true)

      await withdrawWrapper.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      expect(withdrawPauseSpy).toHaveBeenCalled()
      expect(withdrawLoadSpy).toHaveBeenCalled()
      expect(withdrawAudioEl.getAttribute('src')).toBeNull()
      expect(withdrawWrapper.html()).not.toContain('media.budds.example.org')

      // 3. enabled: true -> false synchronously pauses, strips src, calls load(), leaving ZERO audioUrl in DOM
      const disableWrapper = mountFolio()
      const disableAudioEl = disableWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      vi.spyOn(disableAudioEl, 'play').mockImplementation(() => Promise.resolve())
      const disablePauseSpy = vi.spyOn(disableAudioEl, 'pause').mockImplementation(() => undefined)
      const disableLoadSpy = vi.spyOn(disableAudioEl, 'load').mockImplementation(() => undefined)
      await disableWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')

      await disableWrapper.setProps({ enabled: false })
      expect(disablePauseSpy).toHaveBeenCalled()
      expect(disableLoadSpy).toHaveBeenCalled()
      expect(disableAudioEl.getAttribute('src')).toBeNull()
      expect(disableWrapper.html()).not.toContain('media.budds.example.org')

      // 4. Quota exceeded synchronously pauses, strips src, calls load(), leaving ZERO audioUrl in DOM while pane stays mounted
      const quotaDropWrapper = mountFolio()
      const quotaAudioEl = quotaDropWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      vi.spyOn(quotaAudioEl, 'play').mockImplementation(() => Promise.resolve())
      const quotaPauseSpy = vi.spyOn(quotaAudioEl, 'pause').mockImplementation(() => undefined)
      const quotaLoadSpy = vi.spyOn(quotaAudioEl, 'load').mockImplementation(() => undefined)
      await quotaDropWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(quotaDropWrapper.vm.controller.isPlaying.value).toBe(true)

      await quotaDropWrapper.setProps({
        quotaInput: buildQuotaInput({ studioMinutesUsedThisPeriod: 120 }),
      })
      expect(quotaDropWrapper.vm.controller.isPlaying.value).toBe(false)
      expect(quotaPauseSpy).toHaveBeenCalled()
      expect(quotaLoadSpy).toHaveBeenCalled()
      expect(quotaAudioEl.getAttribute('src')).toBeNull()
      expect(quotaDropWrapper.html()).not.toContain('media.budds.example.org')

      // 5. Mode switch away from 'audio' synchronously pauses, strips src, calls load(), leaving ZERO audioUrl in DOM
      const modeWrapper = mountFolio()
      const modeAudioEl = modeWrapper.get('[data-testid="multimodal-audio-element"]').element as HTMLAudioElement
      vi.spyOn(modeAudioEl, 'play').mockImplementation(() => Promise.resolve())
      const modePauseSpy = vi.spyOn(modeAudioEl, 'pause').mockImplementation(() => undefined)
      const modeLoadSpy = vi.spyOn(modeAudioEl, 'load').mockImplementation(() => undefined)
      await modeWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')

      await modeWrapper.get('[data-testid="multimodal-mode-slides"]').trigger('click')
      expect(modePauseSpy).toHaveBeenCalled()
      expect(modeLoadSpy).toHaveBeenCalled()
      expect(modeAudioEl.getAttribute('src')).toBeNull()
      expect(modeWrapper.html()).not.toContain('media.budds.example.org')

      // 6. Injectable mediaAdapter receives full transport lifecycle cleanly
      const adapterState = { src: null as string | null, currentTime: 0, playbackRate: 1 }
      const customAdapter: MultimodalAudioMediaAdapter = {
        play: vi.fn(() => Promise.resolve()),
        pause: vi.fn(),
        load: vi.fn(),
        setSrc: vi.fn((src) => { adapterState.src = src }),
        getSrc: () => adapterState.src,
        setCurrentTime: vi.fn((seconds) => { adapterState.currentTime = seconds }),
        getCurrentTime: () => adapterState.currentTime,
        setPlaybackRate: vi.fn((rate) => { adapterState.playbackRate = rate }),
        getPlaybackRate: () => adapterState.playbackRate,
      }
      const adapterWrapper = mountFolio({ mediaAdapter: customAdapter })
      expect(customAdapter.setSrc).toHaveBeenCalledWith('https://media.budds.example.org/audio/bayes-m2.mp3')
      await adapterWrapper.get('[data-testid="multimodal-audio-speed-1.25"]').trigger('click')
      expect(customAdapter.setPlaybackRate).toHaveBeenCalledWith(1.25)
      await adapterWrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(customAdapter.play).toHaveBeenCalledTimes(1)
      await adapterWrapper.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      expect(customAdapter.pause).toHaveBeenCalled()
      expect(customAdapter.setSrc).toHaveBeenLastCalledWith(null)
      expect(customAdapter.load).toHaveBeenCalled()
    })
  })

  describe('Artifact 2: Visual Slide Guide (MultimodalSlideGuidePane)', () => {
    it('steps slides via buttons and guarded ArrowLeft/ArrowRight keys, toggles text-only fallback, and projects ActiveViewingVideoLesson', async () => {
      const wrapper = mountFolio({ initialMode: 'slides' })

      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 1 of 3')
      expect(wrapper.get('[data-testid="multimodal-slide-visual"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="multimodal-slide-prev"]').attributes('disabled')).toBeDefined()

      // Next slide via button
      await wrapper.get('[data-testid="multimodal-slide-next"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')

      // ArrowRight / ArrowLeft scoped to slide study surface container
      const slidePane = wrapper.get('[data-testid="multimodal-slides-pane"]')
      ;(slidePane.element as HTMLElement).focus()
      await slidePane.trigger('keydown', { key: 'ArrowRight' })
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 3 of 3')
      await slidePane.trigger('keydown', { key: 'ArrowLeft' })
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')

      // Guard: window-level ArrowRight and controls outside the slide pane MUST NOT hijack slides
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')

      const externalButton = document.createElement('button')
      document.body.appendChild(externalButton)
      externalButton.focus()
      externalButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')
      externalButton.remove()

      // Guard: typing inside an <input> must NOT hijack ArrowLeft/ArrowRight
      const externalInput = document.createElement('input')
      document.body.appendChild(externalInput)
      externalInput.focus()
      externalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')
      externalInput.remove()

      // Toggle Text-only fallback
      const fallbackToggle = wrapper.get('[data-testid="multimodal-slide-fallback-toggle"]')
      expect(fallbackToggle.attributes('aria-pressed')).toBe('false')
      await fallbackToggle.trigger('click')
      expect(fallbackToggle.attributes('aria-pressed')).toBe('true')
      expect(wrapper.find('[data-testid="multimodal-slide-visual"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="multimodal-slide-text-fallback"]').text()).toContain('likelihood ratio 19')

      // Projecting an ActiveViewingVideoLesson directly synthesizes conceptual slides cleanly
      const activeViewingWrapper = mountFolio({
        initialMode: 'slides',
        slideGuide: null,
        activeViewingLesson: buildSampleActiveViewingLesson(),
      })
      expect(activeViewingWrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 1 of 4')
      expect(activeViewingWrapper.get('[data-testid="multimodal-slide-title"]').text()).toContain('Pre-watch prediction')
    })
  })

  describe('Artifact 3: Ungraded Maintenance Drill (MultimodalMaintenanceDrillPane)', () => {
    it('strictly gates to Phase E independent/retained rungs, reveals explanation, computes deterministic SM-2 reviews, and completes calmly', async () => {
      const mixedCandidates: MultimodalDrillCardInputRecord[] = [
        {
          card: buildDrillCandidate({
            cardId: 'card-ineligible-unseen',
            conceptId: 'unseen-concept',
            masteryRung: 'unseen',
            prompt: 'LEAK_SENTINEL_UNSEEN_CONCEPT prompt that must never enter Maintenance Drill',
          }),
          conceptLabel: 'LEAK_SENTINEL_UNSEEN',
          explanation: 'LEAK_SENTINEL_UNSEEN explanation.',
        },
        {
          card: buildDrillCandidate({
            cardId: 'card-ineligible-practising',
            conceptId: 'practising-concept',
            masteryRung: 'practising',
            prompt: 'LEAK_SENTINEL_PRACTISING_CONCEPT prompt that must never enter Maintenance Drill',
          }),
          conceptLabel: 'LEAK_SENTINEL_PRACTISING',
          explanation: 'LEAK_SENTINEL_PRACTISING explanation.',
        },
        ...buildSampleDrillItems(),
      ]

      const wrapper = mountFolio({
        initialMode: 'drill',
        drillItems: mixedCandidates,
      })

      // ZERO unmastered cards appear in DOM or projected deck
      expect(wrapper.text()).not.toContain('LEAK_SENTINEL_UNSEEN')
      expect(wrapper.text()).not.toContain('LEAK_SENTINEL_PRACTISING')
      expect(wrapper.get('[data-testid="multimodal-drill-counter"]').text()).toContain('Card 1 of 2')
      expect(wrapper.get('[data-testid="multimodal-drill-rung"]').text()).toBe('Phase E: Retained')

      // Verify SM-2 preview matches computeMaintenanceDrillNextReview directly
      const card1 = wrapper.vm.controller.activeDrillItem.value!.card
      const expectedGood = computeMaintenanceDrillNextReview({
        quality: 4,
        repetitions: card1.repetitions,
        intervalDays: card1.intervalDays,
        easeFactor: card1.easeFactor,
        reviewedAtMs: BASE_NOW_MS,
        masteryRung: card1.masteryRung,
      })

      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-drill-revealed"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="multimodal-drill-explanation"]').text()).toContain('49.5 false alarms')
      expect(wrapper.get('[data-testid="multimodal-drill-rate-good"]').text()).toContain(`Review in ${expectedGood.intervalDays} days`)

      // Rate Card 1 as Good -> advances to Card 2 (Independent) and emits ungraded event
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      const ratedEvents = wrapper.emitted('drill-rated')
      expect(ratedEvents).toHaveLength(1)
      expect((ratedEvents![0]![0] as { result: { awardsMastery: false, intervalDays: number } }).result.awardsMastery).toBe(false)
      expect((ratedEvents![0]![0] as { result: { intervalDays: number } }).result.intervalDays).toBe(expectedGood.intervalDays)

      expect(wrapper.get('[data-testid="multimodal-drill-counter"]').text()).toContain('Card 2 of 2')
      expect(wrapper.get('[data-testid="multimodal-drill-rung"]').text()).toBe('Phase E: Independent')

      // Reveal & rate Card 2 as Easy -> reaches completion panel
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-easy"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-drill-complete"]').text()).toContain('Maintenance check finished')
      expect(wrapper.get('[data-testid="multimodal-drill-complete"]').text()).toContain('without changing mastery grades')

      // Restart returns to Card 1 cleanly
      await wrapper.get('[data-testid="multimodal-drill-restart"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-drill-counter"]').text()).toContain('Card 1 of 2')
    })
  })

  describe('Live & Mid-Session Canonical Rights-Withdrawal Suppression (G-01)', () => {
    it('synchronously suppresses audio, slides, and drill with 0 leaked source strings, empty fingerprint, empty liveAnnouncement, and focus retention', async () => {
      vi.useFakeTimers()
      const wrapper = mountFolio({
        oralTeachBackPrompt: buildSampleOralPrompt(),
        playbackTickMs: 100,
      })

      // Seed active playback + source-derived liveAnnouncement + keyboard focus inside the folio
      const cueBtn = wrapper.get('[data-testid="multimodal-audio-cue-btn-2"]')
      ;(cueBtn.element as HTMLButtonElement).focus()
      await cueBtn.trigger('click')
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(wrapper.vm.controller.liveAnnouncement.value).not.toBe('')
      expect(wrapper.vm.controller.templateFingerprint.value).toMatch(/^msfp_[0-9a-f]{32}$/)
      expect(wrapper.vm.controller.templateFingerprint.value).not.toContain('openstax')

      const epochBefore = wrapper.vm.controller.controllerEpoch.value

      // Withdraw both backing sources using mixed case + trailing slash + default :443
      await wrapper.setProps({
        withdrawnCanonicalUrls: [
          'HTTPS://OPENSTAX.ORG:443/details/books/introductory-statistics-2e/',
          'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022/',
        ],
      })
      await nextTick()

      // Audio mode fails closed synchronously
      expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('suppressed')
      expect(wrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(epochBefore)
      expect(wrapper.vm.controller.isPlaying.value).toBe(false)
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapper.get('[data-testid="multimodal-live-region"]').text()).toBe('')
      expect(wrapper.get('[data-testid="multimodal-suppression-title"]').text()).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture)
      expect(wrapper.get('[data-testid="multimodal-suppression-notice"]').text()).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture)

      // Focus retained cleanly on suppression notice heading (not document.body)
      expect(document.activeElement).toBe(wrapper.get('[data-testid="multimodal-suppression-title"]').element)

      // ZERO source-derived strings in DOM or exposed controller refs
      const domText = wrapper.text()
      const controllerDump = JSON.stringify({
        fp: wrapper.vm.controller.templateFingerprint.value,
        live: wrapper.vm.controller.liveAnnouncement.value,
        lecture: wrapper.vm.controller.projectedLecture.value,
        chapters: wrapper.vm.controller.resolvedAudioChapters.value,
        slides: wrapper.vm.controller.projectedSlideGuide.value,
        activeViewing: wrapper.vm.controller.projectedActiveViewing.value,
        drill: wrapper.vm.controller.projectedDrillDeck.value,
        oralPrompt: wrapper.vm.controller.projectedOralPrompt.value,
        oralFeedback: wrapper.vm.controller.projectedOralFeedback.value,
      })
      for (const forbidden of [
        'Why Rare Base Rates Outweigh High Test Sensitivity',
        'Suppose a screening test catches 95%',
        'media.budds.example.org',
        'OpenStax Introductory Statistics',
        'MIT OpenCourseWare 18.05',
        'Separating Prior Prevalence from Evidence Strength',
        '49.5 false alarms',
        'Explain Base-Rate Dominance Aloud',
      ]) {
        expect(domText).not.toContain(forbidden)
        expect(controllerDump).not.toContain(forbidden)
      }

      // Switching to Slide Guide and Maintenance Drill also displays exact fixed suppression titles & notices
      await wrapper.get('[data-testid="multimodal-mode-slides"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-suppression-title"]').text()).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.active_viewing_video)
      expect(wrapper.get('[data-testid="multimodal-suppression-notice"]').text()).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.active_viewing_video)
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')

      await wrapper.get('[data-testid="multimodal-mode-drill"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-suppression-title"]').text()).toBe(MULTIMODAL_DRILL_SUPPRESSED_TITLE)
      expect(wrapper.get('[data-testid="multimodal-suppression-notice"]').text()).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.maintenance_drill)
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')

      // Advancing timers proves playback timer stopped synchronously
      vi.advanceTimersByTime(500)
      expect(wrapper.vm.controller.currentSeconds.value).toBe(0)
    })

    it('fails closed on pre-projected suppressed DTOs even if polluted with stale audio/transcript fields', () => {
      const suppressedDto = projectPublicMilestoneLecture(buildSampleAudioLecture('T0'), [SOURCE_URL_1])
      const polluted = {
        ...suppressedDto,
        title: 'POLLUTED_TITLE_MUST_NOT_LEAK',
        summary: 'POLLUTED_SUMMARY_MUST_NOT_LEAK',
        audioUrl: 'https://media.budds.example.org/leaked.mp3',
        transcriptSegments: buildSampleAudioLecture('T0').transcriptSegments,
      }
      const res = projectSafeMilestoneLecture(polluted)
      expect(res.status).toBe('suppressed')
      expect(res.data?.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture)
      expect(res.data?.summary).toBeNull()
      expect(res.data?.audioUrl).toBeNull()
      expect(res.data?.transcriptSegments).toEqual([])
      expect(res.data?.sourceDependencies).toEqual([])
      expect(res.data?.suppressionNotice).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture)
    })

    it('rejects unknown/non-available availability and malformed suppressed envelopes fail-closed on public oral teach-back DTOs (G-01)', () => {
      const availablePromptDto = projectPublicOralTeachBackPrompt(buildSampleOralPrompt())
      const availableFeedbackDto = projectPublicOralTeachBackFeedback(buildSampleOralFeedback())

      for (const bogusAvailability of ['pending', 'revoked', 'draft', '', null, 42]) {
        const promptRes = projectSafeOralTeachBackPrompt({
          ...availablePromptDto,
          availability: bogusAvailability,
        })
        expect(promptRes.status, `prompt availability=${String(bogusAvailability)}`).toBe('rejected')
        expect(promptRes.unavailableReason).toBe('invalid_envelope')
        expect(promptRes.data).toBeNull()

        const feedbackRes = projectSafeOralTeachBackFeedback({
          ...availableFeedbackDto,
          availability: bogusAvailability,
        })
        expect(feedbackRes.status, `feedback availability=${String(bogusAvailability)}`).toBe('rejected')
        expect(feedbackRes.unavailableReason).toBe('invalid_envelope')
        expect(feedbackRes.data).toBeNull()
      }

      // Valid suppressed oral DTOs stay suppressed with stripped source fields
      const suppressedPromptDto = projectPublicOralTeachBackPrompt(buildSampleOralPrompt(), [SOURCE_URL_1])
      const cleanSuppressedPrompt = projectSafeOralTeachBackPrompt({
        ...suppressedPromptDto,
        prompt: 'POLLUTED_PROMPT_MUST_NOT_LEAK',
      })
      expect(cleanSuppressedPrompt.status).toBe('suppressed')
      expect(cleanSuppressedPrompt.data?.prompt).toBeNull()
      expect(cleanSuppressedPrompt.data?.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back)

      const suppressedFeedbackDto = projectPublicOralTeachBackFeedback(buildSampleOralFeedback(), [SOURCE_URL_1])
      const cleanSuppressedFeedback = projectSafeOralTeachBackFeedback({
        ...suppressedFeedbackDto,
        transcriptExcerpt: 'POLLUTED_EXCERPT_MUST_NOT_LEAK',
      })
      expect(cleanSuppressedFeedback.status).toBe('suppressed')
      expect(cleanSuppressedFeedback.data?.transcriptExcerpt).toBeNull()
      expect(cleanSuppressedFeedback.data?.conceptCoverageNotes).toEqual([])

      // Malformed suppressed oral DTO fields fail closed (consistent with buildCleanSuppressedLecture)
      expect(projectSafeOralTeachBackPrompt({ ...suppressedPromptDto, promptId: 'INVALID ID!' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackPrompt({ ...suppressedPromptDto, conceptId: 'BAD CONCEPT' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackPrompt({ ...suppressedPromptDto, provenanceLabel: 'Forged Label' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackPrompt({ ...suppressedPromptDto, targetDurationSeconds: 5 }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackPrompt({ ...suppressedPromptDto, targetDurationSeconds: 60.5 }).unavailableReason).toBe('invalid_envelope')

      expect(projectSafeOralTeachBackFeedback({ ...suppressedFeedbackDto, feedbackId: 'INVALID ID!' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackFeedback({ ...suppressedFeedbackDto, promptId: 'BAD PROMPT' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackFeedback({ ...suppressedFeedbackDto, conceptId: 'BAD CONCEPT' }).unavailableReason).toBe('invalid_envelope')
      expect(projectSafeOralTeachBackFeedback({ ...suppressedFeedbackDto, provenanceLabel: 'Forged Label' }).unavailableReason).toBe('invalid_envelope')
    })

    it('synchronously prunes withdrawn drill card rating state and lastRatingNote when another mode is active (G-01)', async () => {
      // Case A: Active mode stays ready (T2 audio) while Card 1's source is withdrawn and Card 2 stays valid
      const wrapperReadyAudio = mountFolio({
        initialMode: 'drill',
        audioLecture: buildSampleAudioLecture('T2'),
        slideGuide: buildSampleSlideGuide('T2'),
        drillItems: buildSampleDrillItems(),
      })

      const card1 = wrapperReadyAudio.vm.controller.activeDrillItem.value!
      expect(card1.card.cardId).toBe('card-base-rate')
      await wrapperReadyAudio.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapperReadyAudio.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')

      expect(wrapperReadyAudio.vm.controller.ratedCards.value[card1.card.cardId]).toBeDefined()
      expect(wrapperReadyAudio.vm.controller.lastRatingNote.value).toContain(card1.conceptLabel)

      // Switch to audio mode (T2 stays ready)
      await wrapperReadyAudio.get('[data-testid="multimodal-mode-audio"]').trigger('click')
      expect(wrapperReadyAudio.vm.controller.activeMode.value).toBe('audio')

      // Withdraw ONLY Card 1's backing source mid-session (Card 2 uses SOURCE_URL_2 and remains valid)
      await wrapperReadyAudio.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      await nextTick()

      // BEFORE switching back to drill, Card 1's rated state & lastRatingNote are synchronously wiped
      expect(wrapperReadyAudio.vm.controller.activeMode.value).toBe('audio')
      expect(wrapperReadyAudio.vm.controller.lifecycle.value).toBe('ready')
      expect(wrapperReadyAudio.vm.controller.ratedCards.value[card1.card.cardId]).toBeUndefined()
      expect(wrapperReadyAudio.vm.controller.lastRatingNote.value).not.toContain(card1.conceptLabel)
      expect(wrapperReadyAudio.vm.controller.lastRatingNote.value).toBe('')
      expect(wrapperReadyAudio.vm.controller.liveAnnouncement.value).not.toContain(card1.conceptLabel)
      expect(wrapperReadyAudio.vm.controller.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['card-odds-form'])

      // Case B: Active mode itself becomes suppressed (T0 slides) while Card 1 is partially withdrawn from drill
      const wrapperSuppressedSlides = mountFolio({
        initialMode: 'drill',
        slideGuide: buildSampleSlideGuide('T0'),
        drillItems: buildSampleDrillItems(),
      })
      const slideCaseCard1 = wrapperSuppressedSlides.vm.controller.activeDrillItem.value!
      await wrapperSuppressedSlides.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapperSuppressedSlides.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      expect(wrapperSuppressedSlides.vm.controller.ratedCards.value[slideCaseCard1.card.cardId]).toBeDefined()

      await wrapperSuppressedSlides.get('[data-testid="multimodal-mode-slides"]').trigger('click')
      expect(wrapperSuppressedSlides.vm.controller.activeMode.value).toBe('slides')

      await wrapperSuppressedSlides.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      await nextTick()

      expect(wrapperSuppressedSlides.vm.controller.activeMode.value).toBe('slides')
      expect(wrapperSuppressedSlides.vm.controller.lifecycle.value).toBe('suppressed')
      expect(wrapperSuppressedSlides.vm.controller.ratedCards.value[slideCaseCard1.card.cardId]).toBeUndefined()
      expect(wrapperSuppressedSlides.vm.controller.lastRatingNote.value).toBe('')
      expect(wrapperSuppressedSlides.vm.controller.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['card-odds-form'])

      // Case C: Unrated revealed card withdrawn while returning to an already-visited audio mode
      const wrapperUnratedRevealed = mountFolio({
        initialMode: 'audio',
        audioLecture: buildSampleAudioLecture('T2'),
        slideGuide: buildSampleSlideGuide('T2'),
        drillItems: buildSampleDrillItems(),
      })
      await wrapperUnratedRevealed.get('[data-testid="multimodal-mode-drill"]').trigger('click')
      const unratedCard1 = wrapperUnratedRevealed.vm.controller.activeDrillItem.value!
      await wrapperUnratedRevealed.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      expect(wrapperUnratedRevealed.vm.controller.cardRevealed.value).toBe(true)
      expect(wrapperUnratedRevealed.vm.controller.liveAnnouncement.value).toContain(unratedCard1.conceptLabel)

      // Return to already-visited audio mode -> liveAnnouncement clears immediately
      await wrapperUnratedRevealed.get('[data-testid="multimodal-mode-audio"]').trigger('click')
      expect(wrapperUnratedRevealed.vm.controller.liveAnnouncement.value).toBe('')

      // Withdraw Card 1's source while in audio mode -> cardRevealed resets synchronously
      await wrapperUnratedRevealed.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      await nextTick()
      expect(wrapperUnratedRevealed.vm.controller.cardRevealed.value).toBe(false)
      expect(wrapperUnratedRevealed.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapperUnratedRevealed.get('[data-testid="multimodal-live-region"]').text()).not.toContain(unratedCard1.conceptLabel)

      // Case D: Upcoming next card (Card 2) withdrawn while in already-visited audio mode -> cardIndex clamps cleanly
      const wrapperNextCardWithdrawn = mountFolio({
        initialMode: 'audio',
        audioLecture: buildSampleAudioLecture('T2'),
        slideGuide: buildSampleSlideGuide('T2'),
        drillItems: buildSampleDrillItems(),
      })
      await wrapperNextCardWithdrawn.get('[data-testid="multimodal-mode-drill"]').trigger('click')
      await wrapperNextCardWithdrawn.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapperNextCardWithdrawn.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      expect(wrapperNextCardWithdrawn.vm.controller.cardIndex.value).toBe(1)

      await wrapperNextCardWithdrawn.get('[data-testid="multimodal-mode-audio"]').trigger('click')
      expect(wrapperNextCardWithdrawn.vm.controller.liveAnnouncement.value).toBe('')

      // Withdraw Card 2's source (SOURCE_URL_2) while Card 1 remains valid
      await wrapperNextCardWithdrawn.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_2] })
      await nextTick()
      expect(wrapperNextCardWithdrawn.vm.controller.cardIndex.value).toBe(0)
      expect(wrapperNextCardWithdrawn.vm.controller.cardRevealed.value).toBe(false)
      expect(wrapperNextCardWithdrawn.vm.controller.lastRatingNote.value).toBe('')
      expect(wrapperNextCardWithdrawn.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapperNextCardWithdrawn.vm.controller.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['card-base-rate'])
      expect(wrapperNextCardWithdrawn.get('[data-testid="multimodal-live-region"]').text()).not.toContain('Odds Form Updating')
    }, 15_000)
  })

  describe('Learn Standard #20 Combined Heading Boundary BEFORE Withdrawal Suppression (G-03)', () => {
    it('rejects split #20 disclosure across subjectTitle -> artifact title BEFORE withdrawal suppression can swap it to suppressed', async () => {
      const lecture = buildSampleAudioLecture('T0')
      lecture.title = 'is B for this milestone exercise'
      const wrapper = mountFolio({
        audioLecture: lecture,
        subjectTitle: 'The correct answer',
        milestoneTitle: 'Study Review',
      })

      expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wrapper.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wrapper.text()).not.toContain('The correct answer')
      expect(wrapper.text()).not.toContain('is B for this milestone exercise')
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')

      // Withdrawing the backing source MUST remain unavailable/disclosure_rejected (NEVER flip to suppressed)
      await wrapper.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wrapper.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wrapper.text()).not.toContain('The correct answer')
      expect(wrapper.text()).not.toContain('is B for this milestone exercise')
    })

    it('rejects #20 disclosure in split title->summary, slide speaker notes, and drill explanation with opaque wiped state', () => {
      // 1. Split title -> summary
      const splitLecture = buildSampleAudioLecture('T2')
      splitLecture.title = 'Bayes rule overview answer'
      splitLecture.summary = 'key principles for interpreting rare screening positives.'
      const w1 = mountFolio({ audioLecture: splitLecture })
      expect(w1.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w1.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w1.text()).not.toContain('Bayes rule overview answer')

      // 2. Slide speaker notes rubric leak
      const taintedSlides = buildSampleSlideGuide('T2')
      taintedSlides.slides[0]!.speakerNotes = 'Internal grading rubric criteria: award 40% weight for prior odds.'
      const w2 = mountFolio({ slideGuide: taintedSlides, initialMode: 'slides' })
      expect(w2.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w2.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w2.text()).not.toContain('grading rubric')

      // 3. Drill companion explanation answer key leak
      const taintedDrill = buildSampleDrillItems()
      taintedDrill[0]!.explanation = 'The model solution and answer key require writing 19/118.'
      const w3 = mountFolio({ drillItems: taintedDrill, initialMode: 'drill' })
      expect(w3.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w3.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w3.text()).not.toContain('model solution')
      expect(w3.vm.controller.templateFingerprint.value).toBe('')
    })

    it('rejects compact 2-field/3-field splits and non-adjacent splits across benign intervening fields (G-03)', () => {
      // Direct scanner assertions: compact 2-field, compact 3-field, non-adjacent 2-field & 3-field splits
      expect(() =>
        assertCombinedMultimodalStandard20Clean(['ans', 'wer_key: B'], 'compact 2-field'),
      ).toThrow(/Learn Standard #20/u)
      expect(() =>
        assertCombinedMultimodalStandard20Clean(['an', 'swer', '_key: B'], 'compact 3-field'),
      ).toThrow(/Learn Standard #20/u)
      expect(() =>
        assertCombinedMultimodalStandard20Clean(['ans', 'Benign Intervening Heading', 'wer_key: B'], 'non-adjacent compact 2-field'),
      ).toThrow(/Learn Standard #20/u)
      expect(() =>
        assertCombinedMultimodalStandard20Clean(['The', 'correct', 'Benign Intervening Title', 'answer is B'], 'non-adjacent spaced 3-field'),
      ).toThrow(/Learn Standard #20/u)
      expect(() =>
        assertCombinedMultimodalStandard20Clean(['an', 'Benign One', 'swer', 'Benign Two', '_key: B'], 'non-adjacent compact 3-field'),
      ).toThrow(/Learn Standard #20/u)

      // Mounted folio: non-adjacent 3-field split across subjectTitle + milestoneTitle + benign lecture title -> lecture summary
      const nonAdjLecture = buildSampleAudioLecture('T0')
      nonAdjLecture.title = 'Benign Probability Overview'
      nonAdjLecture.summary = 'answer is B when prevalence drops below one percent.'
      const wNonAdj = mountFolio({
        subjectTitle: 'The',
        milestoneTitle: 'correct',
        audioLecture: nonAdjLecture,
      })
      expect(wNonAdj.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wNonAdj.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
    })

    it('rejects split #20 disclosure across drill explanation, slide focalHeading, textOnlyFallbackSummary, and chapters BEFORE withdrawal suppression', async () => {
      // 1. Compact 2-field split: subjectTitle ("ans") -> drill explanation ("wer_key: B ...")
      const drillItems = buildSampleDrillItems()
      drillItems[0]!.explanation = 'wer_key: B explains why prevalence outweighs sensitivity.'
      const wDrill = mountFolio({
        initialMode: 'drill',
        subjectTitle: 'ans',
        milestoneTitle: 'Probability Maintenance',
        drillItems,
      })
      expect(wDrill.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wDrill.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      await wDrill.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2] })
      expect(wDrill.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wDrill.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')

      // 2. Non-adjacent 3-field split: subjectTitle ("The") + milestoneTitle ("correct") + benign guide title -> slide focalHeading ("answer is B")
      const slides = buildSampleSlideGuide('T0')
      slides.slides[1]!.focalHeading = 'answer is B under rare prevalence'
      const wSlide = mountFolio({
        initialMode: 'slides',
        subjectTitle: 'The',
        milestoneTitle: 'correct',
        slideGuide: slides,
      })
      expect(wSlide.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wSlide.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      await wSlide.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2] })
      expect(wSlide.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wSlide.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')

      // 3. Compact split: subjectTitle ("ans") -> activeViewingLesson textOnlyFallbackSummary ("wer_key: B ...")
      const avLesson = buildSampleActiveViewingLesson()
      avLesson.textOnlyFallbackSummary = 'wer_key: B summarizes the 1,000-case frequency tree.'
      const wAv = mountFolio({
        initialMode: 'slides',
        subjectTitle: 'ans',
        milestoneTitle: 'Visual Frequency Trees',
        slideGuide: null,
        activeViewingLesson: avLesson,
      })
      expect(wAv.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wAv.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      await wAv.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1] })
      expect(wAv.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wAv.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')

      // 4. Split across subjectTitle ("The") + lecture title ("correct") + chapter title ("answer is B")
      const chapLecture = buildSampleAudioLecture('T0')
      chapLecture.title = 'correct'
      const chapters = buildSampleChapters()
      chapters[1]!.title = 'answer is B in odds form'
      const wChap = mountFolio({
        subjectTitle: 'The',
        milestoneTitle: 'Odds Form Walkthrough',
        audioLecture: chapLecture,
        audioChapters: chapters,
      })
      expect(wChap.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wChap.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      await wChap.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2] })
      expect(wChap.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wChap.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
    })

    it('rejects split #20 disclosure across milestoneTitle + slide diagramItems label/value/detail AND milestoneTitle + focalHeading + speakerNotes BEFORE withdrawal suppression (P1 G-03)', async () => {
      // 1. Exact repro 1: milestoneTitle ("correct") + slide diagram node label ("answer is B")
      const diagramLabelSlides = buildSampleSlideGuide('T0')
      diagramLabelSlides.slides[0]!.diagramItems[0] = {
        ...diagramLabelSlides.slides[0]!.diagramItems[0]!,
        label: 'answer is B',
      }
      const wDiagramLabel = mountFolio({
        initialMode: 'slides',
        subjectTitle: 'Probability & Bayesian Reasoning',
        milestoneTitle: 'correct',
        slideGuide: diagramLabelSlides,
      })
      expect(wDiagramLabel.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wDiagramLabel.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wDiagramLabel.vm.controller.projectedSlideGuide.value).toBeNull()
      expect(wDiagramLabel.vm.controller.projectedLecture.value).toBeNull()
      expect(wDiagramLabel.vm.controller.projectedDrillDeck.value).toBeNull()
      expect(wDiagramLabel.vm.controller.templateFingerprint.value).toBe('')
      expect(wDiagramLabel.vm.controller.liveAnnouncement.value).toBe('')
      expect(wDiagramLabel.text()).not.toContain('answer is B')

      // With subsequent canonical rights withdrawal: MUST remain unavailable / disclosure_rejected
      await wDiagramLabel.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2] })
      expect(wDiagramLabel.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wDiagramLabel.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wDiagramLabel.vm.controller.templateFingerprint.value).toBe('')
      expect(wDiagramLabel.text()).not.toContain('answer is B')

      // 2. Exact repro 2: milestoneTitle ("an") + slide focalHeading ("swer") + slide speakerNotes ("_key: B because prevalence is low.")
      const tripleSplitSlides = buildSampleSlideGuide('T0')
      tripleSplitSlides.slides[0]!.focalHeading = 'swer'
      tripleSplitSlides.slides[0]!.speakerNotes = '_key: B because prevalence is low.'
      const wTripleSplit = mountFolio({
        initialMode: 'slides',
        subjectTitle: 'Probability & Bayesian Reasoning',
        milestoneTitle: 'an',
        slideGuide: tripleSplitSlides,
      })
      expect(wTripleSplit.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wTripleSplit.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wTripleSplit.vm.controller.projectedSlideGuide.value).toBeNull()
      expect(wTripleSplit.vm.controller.projectedLecture.value).toBeNull()
      expect(wTripleSplit.vm.controller.projectedDrillDeck.value).toBeNull()
      expect(wTripleSplit.vm.controller.templateFingerprint.value).toBe('')
      expect(wTripleSplit.vm.controller.liveAnnouncement.value).toBe('')
      expect(wTripleSplit.text()).not.toContain('_key: B')
      expect(wTripleSplit.text()).not.toContain('swer')

      // With subsequent canonical rights withdrawal: MUST remain unavailable / disclosure_rejected
      await wTripleSplit.setProps({ withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2] })
      expect(wTripleSplit.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wTripleSplit.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wTripleSplit.vm.controller.templateFingerprint.value).toBe('')
      expect(wTripleSplit.text()).not.toContain('_key: B')

      // 3. Diagram detail + value split across milestoneTitle ("an") + diagramItem value ("swer") + diagramItem detail ("_key: B")
      const diagramDetailSlides = buildSampleSlideGuide('T0')
      diagramDetailSlides.slides[1]!.diagramItems[1] = {
        ...diagramDetailSlides.slides[1]!.diagramItems[1]!,
        value: 'swer',
        detail: '_key: B under rare prevalence',
      }
      const wDiagramDetail = mountFolio({
        initialMode: 'slides',
        subjectTitle: 'Probability & Bayesian Reasoning',
        milestoneTitle: 'an',
        slideGuide: diagramDetailSlides,
      })
      expect(wDiagramDetail.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wDiagramDetail.get('[data-testid="multimodal-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wDiagramDetail.vm.controller.templateFingerprint.value).toBe('')
      expect(wDiagramDetail.text()).not.toContain('_key: B')
    })

    it('produces strictly opaque 128-bit msfp_* fingerprints containing zero raw substrings', () => {
      const lecture = buildSampleAudioLecture('T0')
      const fp = computeMultimodalStudioFingerprint(lecture)
      expect(fp).toMatch(/^msfp_[0-9a-f]{32}$/)
      expect(fp).not.toContain('openstax')
      expect(fp).not.toContain('screening')
      expect(computeMultimodalStudioFingerprint(structuredClone(lecture))).toBe(fp)
    })
  })
})
