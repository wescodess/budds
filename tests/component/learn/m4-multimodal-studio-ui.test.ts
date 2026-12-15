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
  computeMultimodalStudioFingerprint,
  projectSafeMilestoneLecture,
  type MultimodalAudioChapterInput,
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
        playbackTickMs: 100,
      })

      ctrl.togglePlayback()
      expect(ctrl.isPlaying.value).toBe(true)
      expect(ctrl.templateFingerprint.value).toMatch(/^msfp_[0-9a-f]{32}$/)
      const epochBefore = ctrl.controllerEpoch.value

      // Synchronous true -> false flip stops playback and wipes all hydrated state
      enabledRef.value = false
      expect(ctrl.lifecycle.value).toBe('disabled')
      expect(ctrl.isPlaying.value).toBe(false)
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

      // Cue click seeks directly to segment 2 (105s) and highlights it
      await wrapper.get('[data-testid="multimodal-audio-cue-btn-2"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-cue-2"]').attributes('data-active')).toBe('true')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:45')
      expect(wrapper.get('[data-testid="multimodal-live-region"]').text()).toContain('01:45')

      // Skip forward +15s -> 120s (02:00), skip back -15s -> 105s (01:45)
      await wrapper.get('[data-testid="multimodal-audio-skip-forward"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('02:00')
      await wrapper.get('[data-testid="multimodal-audio-skip-back"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:45')

      // Set playback speed to 1.5x and play for 2 ticks -> advances 3s (108s = 01:48)
      await wrapper.get('[data-testid="multimodal-audio-speed-1.5"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-speed-1.5"]').attributes('aria-pressed')).toBe('true')
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Pause')
      vi.advanceTimersByTime(210)
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-audio-time-readout"]').text()).toContain('01:48')

      // Scrub to 60s -> active cue becomes segment 1 (52..105)
      await wrapper.get('[data-testid="multimodal-audio-scrubber"]').setValue('60')
      expect(wrapper.get('[data-testid="multimodal-audio-cue-1"]').attributes('data-active')).toBe('true')

      // Pause cleanly
      await wrapper.get('[data-testid="multimodal-audio-play"]').trigger('click')
      expect(wrapper.get('[data-testid="multimodal-audio-play"]').text()).toContain('Play')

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

      // ArrowRight steps to Slide 3, ArrowLeft steps back to Slide 2
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 3 of 3')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
      await nextTick()
      expect(wrapper.get('[data-testid="multimodal-slide-counter"]').text()).toContain('Slide 2 of 3')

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
