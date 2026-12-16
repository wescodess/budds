import { computed, defineComponent, h, markRaw, nextTick, provide, reactive, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  HAS_M4_PHASE_F_CAPABILITIES,
  LEARN_M4_PHASE_F_CAPABILITIES,
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
} from '~~/shared/learn-m4-phase-f-planner'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  buildConceptMicroLabCacheKey,
  evaluateAudioMilestoneQuota,
  projectCachedConceptMicroLab,
  projectPublicActiveViewingLesson,
  projectPublicMaintenanceDrillCard,
  projectPublicMilestoneLecture,
  selectMaintenanceDrillQueue,
  type M3BillingEntitlementSnapshot,
} from '~~/shared/learn-m4-multimodal-voids'
import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  getDeclarativeMicroLabTemplateById,
} from '~~/shared/learn-m4-microlabs'
import {
  LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED,
  loadLearnM4PhaseFPlanner,
} from '~/lib/learn-m4-phase-f-planner-entry'
import {
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED,
  MultimodalStudioQuietVoidFolioEntry,
  loadLearnM4MultimodalStudioLive,
} from '~/lib/learn-m4-multimodal-entry'
import {
  LEARN_M4_MICROLAB_ENTRY_ENABLED,
  MicroLabQuietVoidSheetEntry,
  loadLearnM4MicroLabTemplates,
} from '~/lib/learn-m4-microlab-entry'
import {
  LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
  CodeSandboxQuietVoidSheetEntry,
  loadLearnM4CodeSandboxTemplates,
} from '~/lib/learn-m4-code-sandbox-entry'
import {
  LEARN_M4_VOID_HOST_ENTRY_ENABLED,
  LearnM4VoidHostEntry,
} from '~/lib/learn-m4-void-host-entry'
import {
  LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED,
  PhaseFGradedActivityEntry as TreeShakenPhaseFEntry,
} from '~/lib/learn-phase-f-graded-activity-entry'
import PhaseFGradedActivityEntry from '~/components/learn-v2/graded-activities/PhaseFGradedActivityEntry.vue'
import MultimodalStudioQuietVoidFolio from '~/components/learn-v2/multimodal/MultimodalStudioQuietVoidFolio.vue'
import MicroLabQuietVoidSheet from '~/components/learn-v2/microlabs/MicroLabQuietVoidSheet.vue'
import CodeSandboxQuietVoidSheet from '~/components/learn-v2/microlabs/CodeSandboxQuietVoidSheet.vue'
import {
  LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
  LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
  LEARN_V2_POST_SEAL_TEACHING_VERSION,
} from '~~/shared/learn-v2-assessment-disclosure'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '~~/shared/learn-v2-responses'
import { LEARN_PHASE_F_PUBLIC_API_VERSION } from '~/utils/learn-phase-f-graded-activity'

const hoistedFlags = vi.hoisted(() => ({
  phaseFNextMove: false,
  phaseFSequencing: false,
  multimodalStudioBackend: false,
}))

vi.mock('#shared/learn-m4-phase-f-planner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m4-phase-f-planner')>()
  return {
    ...actual,
    get HAS_M4_PHASE_F_CAPABILITIES() {
      return hoistedFlags.phaseFNextMove || hoistedFlags.phaseFSequencing
    },
    get LEARN_M4_PHASE_F_CAPABILITIES() {
      return Object.freeze({
        nextMovePlanner: hoistedFlags.phaseFNextMove,
        milestoneSequencingExperiment: hoistedFlags.phaseFSequencing,
      })
    },
    isPhaseFNextMovePlannerEnabled: () => hoistedFlags.phaseFNextMove,
    isPhaseFMilestoneSequencingExperimentEnabled: () => hoistedFlags.phaseFSequencing,
  }
})

vi.mock('#shared/learn-m4-multimodal-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m4-multimodal-capabilities')>()
  return {
    ...actual,
    get HAS_M4_MULTIMODAL_CAPABILITIES() {
      return hoistedFlags.multimodalStudioBackend
    },
    get LEARN_M4_MULTIMODAL_CAPABILITIES() {
      return Object.freeze({
        studioBackend: hoistedFlags.multimodalStudioBackend,
        audioMilestoneLectures: hoistedFlags.multimodalStudioBackend,
        oralTeachBack: hoistedFlags.multimodalStudioBackend,
        maintenanceDrills: hoistedFlags.multimodalStudioBackend,
        activeViewingVideo: hoistedFlags.multimodalStudioBackend,
        conceptLabCache: hoistedFlags.multimodalStudioBackend,
      })
    },
    isLearnM4MultimodalStudioBackendEnabled: () => hoistedFlags.multimodalStudioBackend,
  }
})

const BASE_NOW_MS = 1_765_800_000_000
const VOID_ID = 'void_m4_host_1' as Id<'learningVoids'>
const REV_ID = 'rev_m4_host_1' as Id<'learnBlueprintRevisions'>
const OBJ_ID = 'obj_m4_host_1' as Id<'learnObjectives'>
const OPP_ID = 'opp_m4_phase_f_1'
const GRANT_ID = 'grant_m4_phase_f_1'
const SUB_ID = 'sub_m4_phase_f_1'
const PROMPT_DIGEST = `sha256:${'d'.repeat(64)}`
const SOURCE_URL = 'https://openstax.org/details/books/introductory-statistics-2e'

const routeState = reactive({
  params: { learningVoidId: VOID_ID as string } as Record<string, string>,
  query: {} as Record<string, string | undefined>,
})

const allowedRef = ref(true)
const checkingAccessRef = ref(false)
const treatmentContractRef = ref<'learn-v2.teaching.v1' | null>(null)
const todayQueryDataRef = ref<Record<string, unknown> | null>(null)
const navigateToSpy = vi.fn()

const journeyState = reactive({
  mission: null as Record<string, unknown> | null,
  readFailure: null as { reason: string, retryable: boolean } | null,
  snapshot: null as Record<string, unknown> | null,
  sources: [] as Array<Record<string, unknown>>,
  objectives: [] as Array<Record<string, unknown>>,
  readiness: [] as Array<Record<string, unknown>>,
  plan: null as Record<string, unknown> | null,
})

mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useLearnV2Access', () => () => ({
  allowed: computed(() => allowedRef.value),
  checkingAccess: computed(() => checkingAccessRef.value),
  treatmentContract: treatmentContractRef as Ref<'learn-v2.teaching.v1' | null>,
}))
mockNuxtImport('useConvexQuery', () => () => ({
  data: todayQueryDataRef,
  pending: ref(false),
  error: ref(null),
  refresh: async () => {},
}))
mockNuxtImport('useConvexMutation', () => () => ({
  mutate: vi.fn(async () => ({})),
}))
mockNuxtImport('useConvexAction', () => () => ({
  mutate: vi.fn(async () => ({})),
}))
mockNuxtImport('navigateTo', () => (...args: unknown[]) => navigateToSpy(...args))
mockNuxtImport('useLearnV2Journey', () => () => ({
  allowed: computed(() => allowedRef.value),
  checkingAccess: computed(() => checkingAccessRef.value),
  mission: computed(() => journeyState.mission),
  missionPending: computed(() => false),
  missionError: computed(() => null),
  readFailure: computed(() => journeyState.readFailure),
  snapshot: computed(() => journeyState.snapshot),
  sources: computed(() => journeyState.sources),
  objectives: computed(() => journeyState.objectives),
  readiness: computed(() => journeyState.readiness),
  plan: computed(() => journeyState.plan),
  busy: ref(false),
  error: ref<string | null>(null),
  generation: ref(null),
  generationIsActive: ref(false),
  canResearch: ref(true),
  researching: ref(false),
  researchResults: ref([]),
  retryRead: vi.fn(async () => {}),
  planInput: vi.fn(() => ({})),
  editPlanPreview: vi.fn(async () => {}),
  createPlanPreview: vi.fn(async () => {}),
  acceptPlan: vi.fn(async () => {}),
  researchPublicSources: vi.fn(async () => {}),
  acceptSource: vi.fn(async () => {}),
  prepareSource: vi.fn(async () => {}),
  rejectSource: vi.fn(async () => {}),
  addUrlSource: vi.fn(async () => {}),
  startMapGeneration: vi.fn(async () => {}),
  editLearningMap: vi.fn(async () => ({ ok: true })),
  acceptLearningMap: vi.fn(async () => {}),
}))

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

function buildLiveStudioSnapshot() {
  const lecture = projectPublicMilestoneLecture({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: 'lec-host-1',
    subjectId: 'subj-prob',
    milestoneId: 'ms-bayes',
    title: 'Prior Odds in Practice',
    summary: 'Two-host synthesis explaining how prior odds shape screening outcomes.',
    conceptIds: ['base-rate-dominance'],
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [{ canonicalUrl: SOURCE_URL, license: 'CC-BY-4.0', attribution: 'OpenStax Intro Stats 2e' }],
    targetDurationMinutes: 5,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    audioUrl: 'https://media.budds.example.org/audio/host-1.mp3',
    transcriptSegments: [
      { segmentIndex: 0, speaker: 'host_a', startSeconds: 0, endSeconds: 150, text: 'Rare base rates produce many false positives.', citedSourceUrls: [SOURCE_URL] },
      { segmentIndex: 1, speaker: 'host_b', startSeconds: 150, endSeconds: 300, text: 'Odds form makes likelihood ratio updates transparent.', citedSourceUrls: [SOURCE_URL] },
    ],
  }, [])

  const activeViewing = projectPublicActiveViewingLesson({
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: 'vid-host-1',
    title: 'Visualizing Likelihood Ratios',
    conceptIds: ['base-rate-dominance'],
    videoUrl: 'https://media.budds.example.org/video/host-1.mp4',
    durationSeconds: 180,
    captionTrack: { language: 'en', cues: [{ startSeconds: 0, endSeconds: 90, text: 'Scale the prevalence area.' }] },
    accessibleTranscript: 'Scale the prevalence area by sensitivity and false-positive rate.',
    preWatchPredictionPrompt: 'Predict whether false alarms exceed true positives.',
    takeawaysPrompt: 'Summarize the specificity effect.',
    uncertaintyPrompt: 'Note one independence assumption.',
    freshTransferPrompt: 'Apply to a two-stage screening test.',
    textOnlyFallbackSummary: 'Text-only summary of likelihood ratio updates.',
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [{ canonicalUrl: SOURCE_URL, license: 'CC-BY-4.0', attribution: 'OpenStax Intro Stats 2e' }],
    awardsMastery: false,
  }, [])

  const rawCard = {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill' as const,
    cardId: 'drill-host-1',
    conceptId: 'base-rate-dominance',
    masteryRung: 'retained',
    evidenceAvailability: 'available' as const,
    prompt: 'How do prior odds combine with the likelihood ratio?',
    estimatedSeconds: 40,
    dueAtMs: BASE_NOW_MS - 1_000,
    stabilityDays: 6,
    easeFactor: 2.5,
    repetitions: 2,
    intervalDays: 6,
    provenanceTier: 'T0' as const,
    rightsDependent: true,
    sourceDependencies: [{ canonicalUrl: SOURCE_URL, license: 'CC-BY-4.0', attribution: 'OpenStax Intro Stats 2e' }],
    awardsMastery: false as const,
  }
  const drillQueue = selectMaintenanceDrillQueue([rawCard], { nowMs: BASE_NOW_MS, withdrawnCanonicalUrls: [] })
  const projectedCard = projectPublicMaintenanceDrillCard(rawCard, { nowMs: BASE_NOW_MS, withdrawnCanonicalUrls: [] })

  const digest = 'b'.repeat(64)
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
      title: 'Cached BFS Queue Explorer',
      provenanceTier: 'T0',
      provenanceLabel: MICROLAB_T0_PROVENANCE_LABEL,
      rightsDependent: true,
      sourceDependencies: [{ canonicalUrl: SOURCE_URL, license: 'CC-BY-4.0', attribution: 'OpenStax Intro Stats 2e' }],
    },
  }, [])

  const quotaInput = {
    entitlement: buildStudioEntitlement(),
    requestedDurationMinutes: 5,
    studioIncludedMinutesLimit: 120,
    studioMinutesUsedThisPeriod: 10,
    mediaPackRemainingMinutes: 0,
  }

  return {
    enabled: true as const,
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    learningVoidId: VOID_ID,
    blueprintRevisionId: REV_ID,
    subjectTitle: 'Probability & Inference',
    milestoneTitle: lecture.title,
    awardsMastery: false as const,
    evaluatedAtMs: BASE_NOW_MS,
    withdrawnSourceDetected: false,
    audioLecture: lecture,
    audioLectures: [lecture],
    activeViewingLesson: activeViewing,
    activeViewingLessons: [activeViewing],
    oralTeachBackPrompt: null,
    oralTeachBackPrompts: [],
    oralTeachBackFeedback: null,
    oralTeachBackFeedbackHistory: [],
    maintenanceDrillQueue: drillQueue,
    maintenanceDrillItems: [{
      card: projectedCard,
      objectiveId: OBJ_ID,
      conceptLabel: 'Base-Rate Dominance',
      explanation: 'Multiply prior odds by the likelihood ratio to obtain posterior odds.',
    }],
    conceptLabCacheEntries: [cacheEntry],
    quotaInput,
    audioQuota: evaluateAudioMilestoneQuota(quotaInput),
  }
}

function seedReadyVoidJourney(): void {
  journeyState.mission = {
    learningVoid: { _id: VOID_ID, title: 'Probability & Inference', status: 'active', revision: 2 },
    currentBlueprint: { _id: REV_ID, status: 'accepted', revision: 1, recordRevision: 3 },
    sources: { counts: { accepted: 1 }, items: [] },
    map: { milestones: [], objectives: [] },
    plan: { sessions: [] },
  }
  journeyState.readFailure = null
  journeyState.snapshot = {
    id: VOID_ID,
    title: 'Probability & Inference',
    folderName: 'Statistics',
    lifecycle: 'active',
    nextAction: { kind: 'start_session', label: 'Start next session', detail: 'Your next session is ready.' },
    mastery: { retained: 1, independent: 1, learning: 0, needsReview: 0, total: 2 },
  }
  journeyState.sources = []
  journeyState.objectives = []
  journeyState.readiness = []
  journeyState.plan = null
}

async function flushHostAsync(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await flushPromises()
    await nextTick()
  }
}

beforeEach(() => {
  hoistedFlags.phaseFNextMove = false
  hoistedFlags.phaseFSequencing = false
  hoistedFlags.multimodalStudioBackend = false
  allowedRef.value = true
  checkingAccessRef.value = false
  treatmentContractRef.value = null
  todayQueryDataRef.value = null
  routeState.params.learningVoidId = VOID_ID
  routeState.query = {}
  navigateToSpy.mockReset()
  seedReadyVoidJourney()
})

afterEach(() => {
  hoistedFlags.phaseFNextMove = false
  hoistedFlags.phaseFSequencing = false
  hoistedFlags.multimodalStudioBackend = false
  vi.doUnmock('~/lib/learn-phase-f-graded-activity-entry')
  vi.doUnmock('~/lib/learn-m4-phase-f-planner-entry')
  vi.doUnmock('~/lib/learn-m4-multimodal-entry')
  vi.doUnmock('~/lib/learn-m4-microlab-entry')
  vi.doUnmock('~/lib/learn-m4-code-sandbox-entry')
  vi.doUnmock('~/lib/learn-m4-void-host-entry')
  vi.resetModules()
  document.body.innerHTML = ''
})

describe('M4 Exit Audit Host-Wiring Closure (Findings #4 & #6)', () => {
  describe('Default-off capability lock & zero off-mode leakage (G-07)', () => {
    it('keeps all M4/Phase F entry flags strictly literal false and locked to shared capabilities', () => {
      expect(LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED).toBe(false)
      expect(TreeShakenPhaseFEntry).toBeNull()
      expect(LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED).toBe(false)
      expect(LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED).toBe(HAS_M4_PHASE_F_CAPABILITIES)
      expect(LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED).toBe(
        LEARN_M4_PHASE_F_CAPABILITIES.nextMovePlanner || LEARN_M4_PHASE_F_CAPABILITIES.milestoneSequencingExperiment,
      )
      expect(loadLearnM4PhaseFPlanner).toBeNull()

      expect(LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED).toBe(false)
      expect(MultimodalStudioQuietVoidFolioEntry).toBeNull()
      expect(loadLearnM4MultimodalStudioLive).toBeNull()

      expect(LEARN_M4_MICROLAB_ENTRY_ENABLED).toBe(false)
      expect(MicroLabQuietVoidSheetEntry).toBeNull()
      expect(loadLearnM4MicroLabTemplates).toBeNull()

      expect(LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED).toBe(false)
      expect(CodeSandboxQuietVoidSheetEntry).toBeNull()
      expect(loadLearnM4CodeSandboxTemplates).toBeNull()

      expect(LEARN_M4_VOID_HOST_ENTRY_ENABLED).toBe(false)
      expect(LEARN_M4_VOID_HOST_ENTRY_ENABLED).toBe(
        LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
        || LEARN_M4_MICROLAB_ENTRY_ENABLED
        || LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
      )
      expect(LearnM4VoidHostEntry).toBeNull()
    })

    it('keeps today.vue 100% unchanged when default-off even if a Phase F payload is present', async () => {
      const subscribedQueries: string[] = []
      const stubConvex = {
        query: vi.fn(async () => null),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async () => ({})),
        onUpdate: vi.fn((refFn: FunctionReference<'query'>) => {
          subscribedQueries.push(getFunctionName(refFn))
          return vi.fn()
        }),
      }
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_off_1',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 1, blueprintRevisionId: REV_ID, blueprintRecordRevision: 1 },
        objective: { id: OBJ_ID, title: 'Enzyme reaction kinetics', estimatedMinutes: 15 },
        scheduledStartAt: BASE_NOW_MS,
        timezone: 'UTC',
        phaseFGradedActivity: {
          enabled: true,
          format: 'numeric',
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
        },
      }

      const TodayPage = (await import('~/pages/app/learn/today.vue')).default
      const Host = defineComponent({
        setup() {
          provide(CONVEX_INJECTION_KEY, stubConvex as never)
          return () => h(TodayPage)
        },
      })
      const wrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync()

      expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
      expect(subscribedQueries.filter(name => name.includes('learnM4PhaseFPlanner'))).toHaveLength(0)
      wrapper.unmount()
    })

    it('keeps [learningVoidId]/index.vue 100% free of M4 Studio/Micro-Lab/Code-Sandbox DOM and subscriptions when default-off', async () => {
      const subscribedQueries: string[] = []
      const stubConvex = {
        query: vi.fn(async () => null),
        mutation: vi.fn(async () => ({})),
        onUpdate: vi.fn((refFn: FunctionReference<'query'>) => {
          subscribedQueries.push(getFunctionName(refFn))
          return vi.fn()
        }),
      }

      const VoidPage = (await import('~/pages/app/learn/[learningVoidId]/index.vue')).default
      const Host = defineComponent({
        setup() {
          provide(CONVEX_INJECTION_KEY, stubConvex as never)
          return () => h(VoidPage)
        },
      })
      const wrapper = await mountSuspended(Host)
      await flushHostAsync()

      expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-void-m4-microlab-host"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-void-m4-code-sandbox-host"]').exists()).toBe(false)
      expect(subscribedQueries.filter(name => name.includes('learnM4MultimodalStudio'))).toHaveLength(0)
      wrapper.unmount()
    })
  })

  describe('Finding #4: today.vue Phase F Graded Activity + useLearnM4PhaseFPlanner host wiring', () => {
    it('drives Phase F graded activity bench and Planner freeze -> admission -> submission -> exposure end-to-end from real today.vue without stubbing TodaySession', async () => {
      hoistedFlags.phaseFNextMove = true
      hoistedFlags.phaseFSequencing = true

      vi.resetModules()
      vi.doMock('~/lib/learn-phase-f-graded-activity-entry', () => ({
        LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED: true,
        PhaseFGradedActivityEntry: markRaw(PhaseFGradedActivityEntry),
      }))
      vi.doMock('~/lib/learn-m4-phase-f-planner-entry', () => ({
        LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED: true,
        loadLearnM4PhaseFPlanner: () => import('~/composables/useLearnM4PhaseFPlanner'),
      }))

      let assessmentPhase: 'ready' | 'test_open' | 'submitted_sealed' | 'scored_pass' = 'ready'
      let assessmentRevision = 1
      let submittedSubmissionId: string | null = null
      let plannerWorkState: 'unstarted' | 'admitted' | 'submitted' = 'unstarted'
      const plannerListeners: Array<(payload: unknown) => void> = []
      const plannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []
      const assessmentMutations: Array<{ name: string, args: Record<string, unknown> }> = []

      const deliveredOptions = [
        { optionId: 'opt_denatures', text: 'The enzyme loses its folded active site above 55 °C.' },
        { optionId: 'opt_freezes', text: 'The substrate turns into a solid crystal above 55 °C.' },
      ]

      const pushPlannerState = (hasDecision: boolean) => {
        const snapshot = {
          enabled: true,
          capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
          policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
          analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          withdrawnSourceDetected: false,
          awardsMastery: false,
          evaluatedAtMs: BASE_NOW_MS,
          decisions: hasDecision
            ? [{
                decisionId: 'dec_today_1',
                decisionKey: 'pfd_today_1',
                objectiveId: OBJ_ID,
                policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
                snapshotDigest: 'c'.repeat(64),
                workState: plannerWorkState,
                plannedMove: 'held_out_transfer_check',
                reasonCode: 'independent_ready',
                availability: 'available',
                decision: null,
                pointOfUse: null,
                replay: null,
                originalActivityPinId: plannerWorkState === 'unstarted' ? null : OPP_ID,
                originalSubmissionPinId: plannerWorkState === 'submitted' ? SUB_ID : null,
                awardsMastery: false,
                revision: 1,
                createdAt: BASE_NOW_MS,
                updatedAt: BASE_NOW_MS,
              }]
            : [],
          milestoneAssignments: [{
            assignmentId: 'assign_today_1',
            assignmentKey: 'mseq_today_1',
            milestoneId: 'ms_1',
            milestoneRevisionId: 'mrev:rev_m4_host_1:ms_1',
            measurementObjectiveId: OBJ_ID,
            analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
            arm: 'adaptive',
            rootAssignmentKey: 'mseq_today_1',
            availability: 'available',
            assignment: null,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS,
            updatedAt: BASE_NOW_MS,
          }],
          deliveredExposures: [],
        }
        for (const listener of plannerListeners) {
          listener(snapshot)
        }
      }

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState(false))
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnV2Assessments:getAssessmentState') {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'available',
              assessmentOpportunityId: OPP_ID,
              revision: assessmentRevision,
              phase: assessmentPhase,
              submissionId: submittedSubmissionId,
              capabilities: {
                version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
                status: 'available',
                canDeliver: assessmentPhase === 'ready',
                canSubmit: assessmentPhase === 'test_open',
                canRequestAssistance: false,
                canTeachSeparateCase: false,
                canReadFeedback: assessmentPhase === 'scored_pass',
                reasonCodes: [],
              },
            }
          }
          if (name === 'learnV2Assessments:getAssessment') {
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: OPP_ID,
              deliveryGrantId: GRANT_ID,
              identity: {
                kind: 'measurement',
                itemId: 'item_m4_today_1',
                itemRevision: 1,
                promptDigest: PROMPT_DIGEST,
              },
              phase: assessmentPhase,
              prompt: 'Why does reaction rate drop sharply above 55 °C?',
              declaredStimulus: 'Two enzymes are compared at 40 °C and 55 °C under excess substrate.',
              instructions: 'Select the best explanation from the delivered options.',
              responseSpec: { kind: 'keyed', version: 'response.v1', maxSelections: 1 },
              deliveredOptions,
            }
          }
          if (name === 'learnV2Responses:getResponseState') {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'available',
              target: { assessmentOpportunityId: OPP_ID },
              revision: 3,
              state: 'accepted',
              work: {
                version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
                submissionId: SUB_ID,
                acceptedAt: BASE_NOW_MS,
                excludedByEvidence: false,
                currentEligibility: 'eligible',
                body: { bodyAvailability: 'available', payload: { kind: 'keyed', keys: ['opt_denatures'] } },
                result: {
                  attemptId: 'att_today_1',
                  scorePercent: 100,
                  thresholdPercent: 80,
                  scoreCommittedAt: BASE_NOW_MS + 1000,
                  feedbackCodes: ['pass'],
                },
              },
            }
          }
          if (name === 'learnV2Assessments:getPostSealTeaching') {
            return {
              version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
              status: 'available',
              feedback: { tier: 'T0', summary: 'Thermal denaturation disrupts the active site.', citations: [] },
              lesson: null,
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name.startsWith('learnM4PhaseFPlanner:')) {
            plannerMutations.push({ name, args })
            if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
              pushPlannerState(true)
              return { ok: true, enabled: true, decisionKey: 'pfd_today_1', workState: 'unstarted' }
            }
            if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
              if (args.targetWorkState === 'admitted') plannerWorkState = 'admitted'
              if (args.targetWorkState === 'submitted') plannerWorkState = 'submitted'
              pushPlannerState(true)
              return { ok: true, enabled: true, decisionKey: 'pfd_today_1', workState: plannerWorkState }
            }
            if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
              return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
            }
          }
          assessmentMutations.push({ name, args })
          if (name === 'learnV2Assessments:grantAssessmentDelivery') {
            assessmentPhase = 'test_open'
            assessmentRevision = 2
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'granted',
              assessmentOpportunityId: OPP_ID,
              deliveryGrantId: GRANT_ID,
              revision: 2,
              phase: 'test_open',
            }
          }
          if (name === 'learnV2Mastery:acceptMasterySubmission') {
            assessmentPhase = 'submitted_sealed'
            assessmentRevision = 3
            submittedSubmissionId = SUB_ID
            return {
              kind: 'accepted',
              version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
              target: { assessmentOpportunityId: OPP_ID },
              submissionId: SUB_ID,
              acceptedAt: BASE_NOW_MS,
              revision: 3,
              phase: 'submitted_sealed',
              bodyAvailability: 'available',
            }
          }
          return { ok: true }
        }),
        action: vi.fn(async (refFn: FunctionReference<'action'>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnV2Mastery:scoreMasterySubmission') {
            assessmentPhase = 'scored_pass'
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'scored',
              submissionId: SUB_ID,
              result: {
                attemptId: 'att_today_1',
                scorePercent: 100,
                thresholdPercent: 80,
                scoreCommittedAt: BASE_NOW_MS + 1000,
                feedbackCodes: ['pass'],
              },
            }
          }
          return null
        }),
      }

      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_today_phase_f',
        sessionRevision: 1,
        content: { revision: 2 },
        plan: { recordRevision: 3, blueprintRevisionId: REV_ID, blueprintRecordRevision: 4 },
        objective: { id: OBJ_ID, title: 'Enzyme temperature stability', estimatedMinutes: 12 },
        scheduledStartAt: BASE_NOW_MS,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_ID, phase: 'ready', submissionId: null },
        },
        phaseFGradedActivity: {
          enabled: true,
          format: 'single_choice',
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          subjectTitle: 'Biology 201',
          activityTitle: 'Thermal Denaturation Check',
          deliveredOptions,
        },
        phaseFPlanner: {
          snapshotJson: JSON.stringify({ snapshotVersion: 'v1' }),
        },
      }

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const TodayPage = (await import('~/pages/app/learn/today.vue')).default
      const Host = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClient as never)
          return () => h(TodayPage)
        },
      })
      const wrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync(8)

      // 1. Real TodayPage -> real TodaySession -> real PhaseFGradedActivityEntry rendered with delivered options!
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="phase-f-choice-option-A"]').text()).toContain('loses its folded active site')
        // 2. Planner automatically subscribed, froze decision, admitted activity, and recorded delivered exposure!
        expect(plannerMutations.some(call => call.name === 'learnM4PhaseFPlanner:freezeNextMoveDecision')).toBe(true)
        expect(plannerMutations.some(
          call => call.name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision'
            && call.args.targetWorkState === 'admitted'
            && call.args.originalActivityPinId === OPP_ID,
        )).toBe(true)
        expect(plannerMutations.some(
          call => call.name === 'learnM4PhaseFPlanner:recordDeliveredExposure'
            && call.args.assignmentKey === 'mseq_today_1'
            && call.args.exposureStatus === 'delivered',
        )).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      // 3. Learner selects option and submits -> real acceptMasterySubmission + Planner advances to submitted!
      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(assessmentMutations.some(call => call.name === 'learnV2Mastery:acceptMasterySubmission')).toBe(true)
        expect(plannerMutations.some(
          call => call.name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision'
            && call.args.targetWorkState === 'submitted'
            && call.args.originalActivityPinId === OPP_ID
            && call.args.originalSubmissionPinId === SUB_ID,
        )).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      // 4. Access revocation wipes hydrated bench immediately
      allowedRef.value = false
      await flushHostAsync(3)
      expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-today-denied"]').exists()).toBe(true)

      wrapper.unmount()
    }, 30_000)

    it('probes authoritative getAssessment in today.vue for numeric opportunities and fails closed for bounded_rubric opportunities', async () => {
      vi.resetModules()
      vi.doMock('~/lib/learn-phase-f-graded-activity-entry', () => ({
        LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED: true,
        PhaseFGradedActivityEntry: markRaw(PhaseFGradedActivityEntry),
      }))

      let responseSpecKind: 'numeric' | 'bounded_rubric' = 'bounded_rubric'

      const convexClient = {
        onUpdate: vi.fn(() => vi.fn()),
        query: vi.fn(async (refFn: FunctionReference<'query'>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnV2Assessments:getAssessment') {
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: OPP_ID,
              deliveryGrantId: GRANT_ID,
              identity: {
                kind: 'measurement',
                itemId: 'item_m4_probe_1',
                itemRevision: 1,
                promptDigest: PROMPT_DIGEST,
              },
              phase: 'test_open',
              prompt: 'Compute the average reaction rate over 6 minutes.',
              declaredStimulus: 'Concentration rises from 14.0 mmol/L to 38.0 mmol/L over 6 minutes.',
              instructions: 'Enter the finite numeric rate in the declared unit.',
              responseSpec: responseSpecKind === 'numeric'
                ? { kind: 'numeric', version: 'response.v1', unit: 'mmol/L per min' }
                : { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
            }
          }
          if (name === 'learnV2Assessments:getAssessmentState') {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'available',
              assessmentOpportunityId: OPP_ID,
              revision: 2,
              phase: 'test_open',
              submissionId: null,
              capabilities: {
                version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
                status: 'available',
                canDeliver: false,
                canSubmit: true,
                canRequestAssistance: false,
                canTeachSeparateCase: false,
                canReadFeedback: false,
                reasonCodes: [],
              },
            }
          }
          return null
        }),
        mutation: vi.fn(async () => ({ ok: true })),
        action: vi.fn(async () => ({})),
      }

      // Case 1: bounded_rubric MUST stay on ordinary TodaySession (never divert to Phase F bench)
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_probe_1',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 1, blueprintRevisionId: REV_ID, blueprintRecordRevision: 1 },
        objective: { id: OBJ_ID, title: 'Reaction rate analysis', estimatedMinutes: 10 },
        scheduledStartAt: BASE_NOW_MS,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_ID, phase: 'test_open', submissionId: null },
        },
      }

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const TodayPage = (await import('~/pages/app/learn/today.vue')).default
      const Host = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClient as never)
          return () => h(TodayPage)
        },
      })
      const boundedWrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync(6)
      expect(boundedWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      expect(boundedWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
      boundedWrapper.unmount()

      // Case 2: numeric opportunity discovered via read-only getAssessment mounts Phase F bench!
      responseSpecKind = 'numeric'
      const numericWrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync(6)
      expect(numericWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
      expect(numericWrapper.find('[data-testid="phase-f-numeric-input"]').exists()).toBe(true)
      numericWrapper.unmount()
    }, 30_000)

    it('wipes Session 1 submittedWork and admittedOpportunityId on session transition so Session 2 unstarted planner decision is never auto-advanced', async () => {
      hoistedFlags.phaseFNextMove = true
      hoistedFlags.phaseFSequencing = true

      vi.resetModules()
      vi.doMock('~/lib/learn-phase-f-graded-activity-entry', () => ({
        LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED: true,
        PhaseFGradedActivityEntry: markRaw(PhaseFGradedActivityEntry),
      }))
      vi.doMock('~/lib/learn-m4-phase-f-planner-entry', () => ({
        LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED: true,
        loadLearnM4PhaseFPlanner: () => import('~/composables/useLearnM4PhaseFPlanner'),
      }))

      const OBJ_1 = 'obj_m4_sess_1' as Id<'learnObjectives'>
      const OBJ_2 = 'obj_m4_sess_2' as Id<'learnObjectives'>
      const OPP_1 = 'opp_m4_sess_1'
      const OPP_2 = 'opp_m4_sess_2'
      const SUB_1 = 'sub_m4_sess_1'

      const deliveredOptions1 = [
        { optionId: 'opt_s1_a', text: 'Session 1 option A' },
        { optionId: 'opt_s1_b', text: 'Session 1 option B' },
      ]
      const deliveredOptions2 = [
        { optionId: 'opt_s2_a', text: 'Session 2 option A' },
        { optionId: 'opt_s2_b', text: 'Session 2 option B' },
      ]

      let sess1Phase: 'ready' | 'test_open' | 'submitted_sealed' | 'scored_pass' = 'ready'
      let sess1Revision = 1
      let sess1SubmissionId: string | null = null
      let sess1DecisionWorkState: 'unstarted' | 'admitted' | 'submitted' = 'unstarted'
      let sess2DecisionWorkState: 'unstarted' | 'admitted' | 'submitted' = 'unstarted'
      let hasSess1Decision = false
      let hasSess2Decision = false

      const plannerListeners: Array<(payload: unknown) => void> = []
      const plannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []

      const pushPlannerState = () => {
        const decisions: Array<Record<string, unknown>> = []
        if (hasSess1Decision) {
          decisions.push({
            decisionId: 'dec_sess_1',
            decisionKey: 'pfd_sess_1',
            objectiveId: OBJ_1,
            policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
            snapshotDigest: 'c'.repeat(64),
            workState: sess1DecisionWorkState,
            plannedMove: 'held_out_transfer_check',
            reasonCode: 'independent_ready',
            availability: 'available',
            decision: null,
            pointOfUse: null,
            replay: null,
            originalActivityPinId: sess1DecisionWorkState === 'unstarted' ? null : OPP_1,
            originalSubmissionPinId: sess1DecisionWorkState === 'submitted' ? SUB_1 : null,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS,
            updatedAt: BASE_NOW_MS,
          })
        }
        if (hasSess2Decision) {
          decisions.push({
            decisionId: 'dec_sess_2',
            decisionKey: 'pfd_sess_2',
            objectiveId: OBJ_2,
            policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
            snapshotDigest: 'e'.repeat(64),
            workState: sess2DecisionWorkState,
            plannedMove: 'held_out_transfer_check',
            reasonCode: 'independent_ready',
            availability: 'available',
            decision: null,
            pointOfUse: null,
            replay: null,
            originalActivityPinId: null,
            originalSubmissionPinId: null,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS + 10_000,
            updatedAt: BASE_NOW_MS + 10_000,
          })
        }
        const snapshot = {
          enabled: true,
          capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
          policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
          analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          withdrawnSourceDetected: false,
          awardsMastery: false,
          evaluatedAtMs: BASE_NOW_MS,
          decisions,
          milestoneAssignments: [
            {
              assignmentId: 'assign_sess_1',
              assignmentKey: 'mseq_sess_1',
              milestoneId: 'ms_1',
              milestoneRevisionId: 'mrev:rev_m4_host_1:ms_1',
              measurementObjectiveId: OBJ_1,
              analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
              arm: 'adaptive',
              rootAssignmentKey: 'mseq_sess_1',
              availability: 'available',
              assignment: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS,
              updatedAt: BASE_NOW_MS,
            },
            {
              assignmentId: 'assign_sess_2',
              assignmentKey: 'mseq_sess_2',
              milestoneId: 'ms_2',
              milestoneRevisionId: 'mrev:rev_m4_host_1:ms_2',
              measurementObjectiveId: OBJ_2,
              analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
              arm: 'adaptive',
              rootAssignmentKey: 'mseq_sess_2',
              availability: 'available',
              assignment: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS + 10_000,
              updatedAt: BASE_NOW_MS + 10_000,
            },
          ],
          deliveredExposures: [],
        }
        for (const listener of plannerListeners) {
          listener(snapshot)
        }
      }

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState())
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          const oppId = String(args.assessmentOpportunityId ?? '')
          if (name === 'learnV2Assessments:getAssessmentState') {
            if (oppId === OPP_2) {
              // Session 2 is unstarted / awaiting delivery permission -> MUST NOT auto-admit or auto-submit!
              return {
                version: LEARN_PHASE_F_PUBLIC_API_VERSION,
                status: 'available',
                assessmentOpportunityId: OPP_2,
                revision: 1,
                phase: 'ready',
                submissionId: null,
                capabilities: {
                  version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
                  status: 'available',
                  canDeliver: false,
                  canSubmit: false,
                  canRequestAssistance: false,
                  canTeachSeparateCase: false,
                  canReadFeedback: false,
                  reasonCodes: [],
                },
              }
            }
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'available',
              assessmentOpportunityId: OPP_1,
              revision: sess1Revision,
              phase: sess1Phase,
              submissionId: sess1SubmissionId,
              capabilities: {
                version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
                status: 'available',
                canDeliver: sess1Phase === 'ready',
                canSubmit: sess1Phase === 'test_open',
                canRequestAssistance: false,
                canTeachSeparateCase: false,
                canReadFeedback: sess1Phase === 'scored_pass',
                reasonCodes: [],
              },
            }
          }
          if (name === 'learnV2Assessments:getAssessment') {
            if (oppId === OPP_2) {
              return { status: 'unavailable', version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, reasonCodes: ['not_delivered'] }
            }
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: OPP_1,
              deliveryGrantId: GRANT_ID,
              identity: {
                kind: 'measurement',
                itemId: 'item_m4_sess_1',
                itemRevision: 1,
                promptDigest: PROMPT_DIGEST,
              },
              phase: sess1Phase,
              prompt: 'Session 1 prompt',
              declaredStimulus: 'Session 1 stimulus',
              instructions: 'Choose one.',
              responseSpec: { kind: 'keyed', version: 'response.v1', maxSelections: 1 },
              deliveredOptions: deliveredOptions1,
            }
          }
          if (name === 'learnV2Responses:getResponseState') {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'available',
              target: { assessmentOpportunityId: OPP_1 },
              revision: 3,
              state: 'accepted',
              work: {
                version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
                submissionId: SUB_1,
                acceptedAt: BASE_NOW_MS,
                excludedByEvidence: false,
                currentEligibility: 'eligible',
                body: { bodyAvailability: 'available', payload: { kind: 'keyed', keys: ['opt_s1_a'] } },
                result: {
                  attemptId: 'att_sess_1',
                  scorePercent: 100,
                  thresholdPercent: 80,
                  scoreCommittedAt: BASE_NOW_MS + 1000,
                  feedbackCodes: ['pass'],
                },
              },
            }
          }
          if (name === 'learnV2Assessments:getPostSealTeaching') {
            return {
              version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
              status: 'available',
              feedback: { tier: 'T0', summary: 'Session 1 feedback.', citations: [] },
              lesson: null,
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name.startsWith('learnM4PhaseFPlanner:')) {
            plannerMutations.push({ name, args })
            if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
              if (args.objectiveId === OBJ_1) {
                hasSess1Decision = true
                pushPlannerState()
                return { ok: true, enabled: true, decisionKey: 'pfd_sess_1', workState: 'unstarted' }
              }
              if (args.objectiveId === OBJ_2) {
                hasSess2Decision = true
                pushPlannerState()
                return { ok: true, enabled: true, decisionKey: 'pfd_sess_2', workState: 'unstarted' }
              }
            }
            if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
              if (args.decisionKey === 'pfd_sess_1') {
                if (args.targetWorkState === 'admitted') sess1DecisionWorkState = 'admitted'
                if (args.targetWorkState === 'submitted') sess1DecisionWorkState = 'submitted'
                pushPlannerState()
                return { ok: true, enabled: true, decisionKey: 'pfd_sess_1', workState: sess1DecisionWorkState }
              }
              if (args.decisionKey === 'pfd_sess_2') {
                if (args.targetWorkState === 'admitted') sess2DecisionWorkState = 'admitted'
                if (args.targetWorkState === 'submitted') sess2DecisionWorkState = 'submitted'
                pushPlannerState()
                return { ok: true, enabled: true, decisionKey: 'pfd_sess_2', workState: sess2DecisionWorkState }
              }
            }
            if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
              return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
            }
          }
          if (name === 'learnV2Assessments:grantAssessmentDelivery') {
            sess1Phase = 'test_open'
            sess1Revision = 2
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'granted',
              assessmentOpportunityId: OPP_1,
              deliveryGrantId: GRANT_ID,
              revision: 2,
              phase: 'test_open',
            }
          }
          if (name === 'learnV2Mastery:acceptMasterySubmission') {
            sess1Phase = 'submitted_sealed'
            sess1Revision = 3
            sess1SubmissionId = SUB_1
            return {
              kind: 'accepted',
              version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
              target: { assessmentOpportunityId: OPP_1 },
              submissionId: SUB_1,
              acceptedAt: BASE_NOW_MS,
              revision: 3,
              phase: 'submitted_sealed',
              bodyAvailability: 'available',
            }
          }
          return { ok: true }
        }),
        action: vi.fn(async (refFn: FunctionReference<'action'>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnV2Mastery:scoreMasterySubmission') {
            sess1Phase = 'scored_pass'
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'scored',
              submissionId: SUB_1,
              result: {
                attemptId: 'att_sess_1',
                scorePercent: 100,
                thresholdPercent: 80,
                scoreCommittedAt: BASE_NOW_MS + 1000,
                feedbackCodes: ['pass'],
              },
            }
          }
          return null
        }),
      }

      // Mount Today with Session 1
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_transition_1',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 1, blueprintRevisionId: REV_ID, blueprintRecordRevision: 1 },
        objective: { id: OBJ_1, title: 'Session 1 objective', estimatedMinutes: 10 },
        scheduledStartAt: BASE_NOW_MS,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_1, phase: 'ready', submissionId: null },
        },
        phaseFGradedActivity: {
          enabled: true,
          format: 'single_choice',
          assessmentOpportunityId: OPP_1,
          opportunityMode: 'standard',
          activityTitle: 'Session 1 Check',
          deliveredOptions: deliveredOptions1,
        },
        phaseFPlanner: {
          snapshotJson: JSON.stringify({ snapshotVersion: 'v1', session: 1 }),
        },
      }

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const TodayPage = (await import('~/pages/app/learn/today.vue')).default
      const Host = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClient as never)
          return () => h(TodayPage)
        },
      })
      const wrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync(8)

      // Complete Session 1 submission so bridge populates admittedOpportunityId + submittedWork
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="phase-f-choice-option-A"]').exists()).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(sess1DecisionWorkState).toBe('submitted')
      }, { timeout: 5_000, interval: 20 })

      // Transition Today directly to Session 2 with a fresh unstarted opportunity/decision
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_transition_2',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 2, blueprintRevisionId: REV_ID, blueprintRecordRevision: 1 },
        objective: { id: OBJ_2, title: 'Session 2 objective', estimatedMinutes: 10 },
        scheduledStartAt: BASE_NOW_MS + 10_000,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_2, phase: 'ready', submissionId: null },
        },
        phaseFGradedActivity: {
          enabled: true,
          format: 'single_choice',
          assessmentOpportunityId: OPP_2,
          opportunityMode: 'standard',
          activityTitle: 'Session 2 Check',
          deliveredOptions: deliveredOptions2,
        },
        phaseFPlanner: {
          snapshotJson: JSON.stringify({ snapshotVersion: 'v1', session: 2 }),
        },
      }

      // Wait for Session 2's decision to freeze cleanly
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(hasSess2Decision).toBe(true)
      }, { timeout: 5_000, interval: 20 })
      await flushHostAsync(6)

      // Session 2's decision MUST remain strictly 'unstarted' — Session 1's submittedWork / admittedOpportunityId
      // MUST NEVER auto-advance pfd_sess_2!
      expect(sess2DecisionWorkState).toBe('unstarted')
      expect(
        plannerMutations.filter(
          call => call.name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision'
            && call.args.decisionKey === 'pfd_sess_2',
        ),
      ).toHaveLength(0)

      wrapper.unmount()
    }, 30_000)

    it('fails closed with zero mixed-scope descriptors, probes, or planner mutations when retained Session A stays active while live result switches to Session B', async () => {
      hoistedFlags.phaseFNextMove = true
      hoistedFlags.phaseFSequencing = true

      vi.resetModules()
      vi.doMock('~/lib/learn-phase-f-graded-activity-entry', () => ({
        LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED: true,
        PhaseFGradedActivityEntry: markRaw(PhaseFGradedActivityEntry),
      }))
      vi.doMock('~/lib/learn-m4-phase-f-planner-entry', () => ({
        LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED: true,
        loadLearnM4PhaseFPlanner: () => import('~/composables/useLearnM4PhaseFPlanner'),
      }))

      const VOID_A = 'void_retain_A' as Id<'learningVoids'>
      const VOID_B = 'void_live_B' as Id<'learningVoids'>
      const REV_A = 'rev_retain_A' as Id<'learnBlueprintRevisions'>
      const REV_B = 'rev_live_B' as Id<'learnBlueprintRevisions'>
      const OBJ_A = 'obj_retain_A' as Id<'learnObjectives'>
      const OBJ_B = 'obj_live_B' as Id<'learnObjectives'>
      const OPP_A = 'opp_retain_A'
      const OPP_B = 'opp_live_B'

      const deliveredOptionsB = [
        { optionId: 'opt_b1', text: 'Session B choice 1' },
        { optionId: 'opt_b2', text: 'Session B choice 2' },
      ]

      const subscribedVoidIds: string[] = []
      const probedOpportunityIds: string[] = []
      const plannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            subscribedVoidIds.push(String(args.learningVoidId ?? ''))
            queueMicrotask(() => {
              onNext({
                enabled: true,
                capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
                policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
                analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                learningVoidId: args.learningVoidId,
                blueprintRevisionId: args.blueprintRevisionId ?? REV_A,
                withdrawnSourceDetected: false,
                awardsMastery: false,
                evaluatedAtMs: BASE_NOW_MS,
                decisions: [],
                milestoneAssignments: [],
                deliveredExposures: [],
              })
            })
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnV2Assessments:getAssessment') {
            probedOpportunityIds.push(String(args.assessmentOpportunityId ?? ''))
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: args.assessmentOpportunityId,
              deliveryGrantId: GRANT_ID,
              identity: {
                kind: 'measurement',
                itemId: 'item_probe_mixed',
                itemRevision: 1,
                promptDigest: PROMPT_DIGEST,
              },
              phase: 'test_open',
              prompt: 'Enter the computed value.',
              declaredStimulus: 'Mixed-scope probe stimulus.',
              instructions: 'Enter a finite number.',
              responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name.startsWith('learnM4PhaseFPlanner:')) {
            plannerMutations.push({ name, args })
          }
          return { ok: true, enabled: true }
        }),
        action: vi.fn(async () => null),
      }

      // 1. Mount real today.vue with Session A active (ordinary session started -> retainedCandidate stays Session A)
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_A,
        sessionId: 'sess_retain_A',
        sessionRevision: 1,
        sessionStatus: 'ready',
        content: { revision: 1 },
        plan: { recordRevision: 1, blueprintRevisionId: REV_A, blueprintRecordRevision: 1 },
        objective: { id: OBJ_A, title: 'Retained Session A Objective', estimatedMinutes: 10 },
        scheduledStartAt: BASE_NOW_MS,
        timezone: 'UTC',
      }

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const TodayPage = (await import('~/pages/app/learn/today.vue')).default
      const StubTodaySession = defineComponent({
        name: 'LearnV2TodaySession',
        props: {
          candidate: { type: Object, required: true },
          phaseFGradedActivity: { type: Object, default: null },
        },
        emits: ['started', 'completed', 'continue-next', 'leave'],
        setup(props, { emit }) {
          return () => h('div', { 'data-testid': 'stub-today-session' }, [
            h('span', { 'data-testid': 'stub-candidate-session' }, String(props.candidate.studySessionId)),
            h('span', { 'data-testid': 'stub-phase-f-opp' }, props.phaseFGradedActivity ? String(props.phaseFGradedActivity.assessmentOpportunityId) : 'none'),
            h('button', { 'data-testid': 'stub-start-session', onClick: () => emit('started') }, 'Start'),
            h('button', { 'data-testid': 'stub-continue-next', onClick: () => emit('continue-next') }, 'Continue'),
          ])
        },
      })

      const Host = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClient as never)
          return () => h(TodayPage)
        },
      })
      const wrapper = await mountSuspended(Host, {
        global: {
          stubs: {
            LearnV2TodaySession: StubTodaySession,
            LearnV2CalendarProjectionCard: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
          },
        },
      })
      await flushHostAsync(6)

      // Start Session A so today.vue retains Session A in retainedCandidate (sessionActive = true)
      await wrapper.get('[data-testid="stub-start-session"]').trigger('click')
      await flushHostAsync(3)
      expect(wrapper.get('[data-testid="stub-candidate-session"]').text()).toBe('sess_retain_A')
      expect(wrapper.get('[data-testid="stub-phase-f-opp"]').text()).toBe('none')

      // Clear baseline counters from Session A mount
      subscribedVoidIds.length = 0
      probedOpportunityIds.length = 0
      plannerMutations.length = 0

      // 2. While Session A stays retained & active, live result switches to Session B (different void + inline Phase F + planner snapshot)
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_B,
        sessionId: 'sess_live_B',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 2, blueprintRevisionId: REV_B, blueprintRecordRevision: 1 },
        objective: { id: OBJ_B, title: 'Live Session B Objective', estimatedMinutes: 12 },
        scheduledStartAt: BASE_NOW_MS + 10_000,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_B, phase: 'ready', submissionId: null },
        },
        phaseFGradedActivity: {
          enabled: true,
          format: 'single_choice',
          assessmentOpportunityId: OPP_B,
          opportunityMode: 'standard',
          activityTitle: 'Session B Check',
          deliveredOptions: deliveredOptionsB,
        },
        phaseFPlanner: {
          snapshotJson: JSON.stringify({ snapshotVersion: 'v1', session: 'B' }),
        },
      }
      await flushHostAsync(6)

      // Candidate is STILL retained Session A -> bridge MUST fail closed:
      // ZERO mixed-scope descriptor, ZERO probes, ZERO VOID_B planner subscription, ZERO planner mutations!
      expect(wrapper.get('[data-testid="stub-candidate-session"]').text()).toBe('sess_retain_A')
      expect(wrapper.get('[data-testid="stub-phase-f-opp"]').text()).toBe('none')
      expect(probedOpportunityIds).toEqual([])
      expect(subscribedVoidIds).toEqual([])
      expect(plannerMutations).toEqual([])

      // 3. Even if live Session B shares VOID_A and omits inline phaseFGradedActivity (would trigger probe!), MUST still fail closed!
      todayQueryDataRef.value = {
        status: 'ready',
        learningVoidId: VOID_A,
        sessionId: 'sess_live_B_same_void',
        sessionRevision: 1,
        content: { revision: 1 },
        plan: { recordRevision: 3, blueprintRevisionId: REV_A, blueprintRecordRevision: 1 },
        objective: { id: OBJ_B, title: 'Same-Void Session B Objective', estimatedMinutes: 10 },
        scheduledStartAt: BASE_NOW_MS + 20_000,
        timezone: 'UTC',
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_B, phase: 'test_open', submissionId: null },
        },
        phaseFPlanner: {
          snapshotJson: JSON.stringify({ snapshotVersion: 'v1', session: 'B_same_void' }),
        },
      }
      await flushHostAsync(6)

      expect(wrapper.get('[data-testid="stub-candidate-session"]').text()).toBe('sess_retain_A')
      expect(wrapper.get('[data-testid="stub-phase-f-opp"]').text()).toBe('none')
      expect(probedOpportunityIds).toEqual([])
      expect(subscribedVoidIds).toEqual([])
      expect(plannerMutations).toEqual([])

      // 4. Once Session A releases (continue-next), candidate updates to Session B and ONLY THEN activates cleanly for Session B!
      await wrapper.get('[data-testid="stub-continue-next"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.get('[data-testid="stub-candidate-session"]').text()).toBe('sess_live_B_same_void')
        expect(wrapper.get('[data-testid="stub-phase-f-opp"]').text()).toBe(OPP_B)
      }, { timeout: 5_000, interval: 20 })
      expect(probedOpportunityIds).toEqual([OPP_B])
      expect(subscribedVoidIds).toEqual([VOID_A])
      expect(
        plannerMutations.some(
          call => call.name === 'learnM4PhaseFPlanner:freezeNextMoveDecision'
            && call.args.objectiveId === OBJ_B,
        ),
      ).toBe(true)

      wrapper.unmount()

      // 5. Direct bridge test: in-flight async probe + bridgeClient RPCs from Session A
      //    MUST be discarded and return unavailable/rejected (never raw Session A payloads)
      //    when live result switches to Session B before RPC or awaited planner notification settles!
      const { createLearnM4PhaseFTodayBridge } = await import('~/lib/learn-m4-phase-f-today-bridge')
      let resolveGetAssessmentA!: (val: unknown) => void
      let resolveGrantA!: (val: unknown) => void
      let resolveGetDeliveryA!: (val: unknown) => void
      let resolveAcceptResponseA!: (val: unknown) => void
      let deferNextPlannerMutation = false
      let resolveDeferredPlannerMutation: ((val: unknown) => void) | null = null
      const directPlannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []
      const directResult = ref<Record<string, unknown> | null>({
        status: 'ready',
        learningVoidId: VOID_A,
        sessionId: 'sess_inflight_A',
        plan: { blueprintRevisionId: REV_A, recordRevision: 1, blueprintRecordRevision: 1 },
        objective: { id: OBJ_A, title: 'In-flight Session A' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_A, phase: 'test_open', submissionId: null },
        },
      })
      const directCandidate = ref<Record<string, unknown> | null>({
        learningVoidId: VOID_A,
        studySessionId: 'sess_inflight_A',
        assessmentOpportunityId: OPP_A,
        objectiveTitle: 'In-flight Session A',
        reason: 'today',
      })
      const directClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            queueMicrotask(() => {
              onNext({
                enabled: true,
                capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
                policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
                analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                learningVoidId: VOID_A,
                blueprintRevisionId: REV_A,
                withdrawnSourceDetected: false,
                awardsMastery: false,
                evaluatedAtMs: BASE_NOW_MS,
                decisions: [{
                  decisionId: 'dec_inflight_a',
                  decisionKey: 'pfd_inflight_a',
                  objectiveId: OBJ_A,
                  policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
                  snapshotDigest: 'a'.repeat(64),
                  workState: 'unstarted',
                  plannedMove: 'held_out_transfer_check',
                  reasonCode: 'independent_ready',
                  availability: 'available',
                  decision: null,
                  pointOfUse: null,
                  replay: null,
                  originalActivityPinId: null,
                  originalSubmissionPinId: null,
                  awardsMastery: false,
                  revision: 1,
                  createdAt: BASE_NOW_MS,
                  updatedAt: BASE_NOW_MS,
                }],
                milestoneAssignments: [{
                  assignmentId: 'assign_inflight_a',
                  assignmentKey: 'mseq_inflight_a',
                  milestoneId: 'ms_a',
                  milestoneRevisionId: 'mrev:a',
                  measurementObjectiveId: OBJ_A,
                  analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                  arm: 'adaptive',
                  rootAssignmentKey: 'mseq_inflight_a',
                  availability: 'available',
                  assignment: null,
                  awardsMastery: false,
                  revision: 1,
                  createdAt: BASE_NOW_MS,
                  updatedAt: BASE_NOW_MS,
                }],
                deliveredExposures: [],
              })
            })
          }
          return vi.fn()
        }),
        query: vi.fn((refFn: FunctionReference<'query'>) => {
          if (getFunctionName(refFn) === 'learnV2Assessments:getAssessment') {
            return new Promise((resolve) => { resolveGetAssessmentA = resolve })
          }
          return Promise.resolve(null)
        }),
        mutation: vi.fn((refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name.startsWith('learnM4PhaseFPlanner:')) {
            directPlannerMutations.push({ name, args })
            if (deferNextPlannerMutation) {
              deferNextPlannerMutation = false
              return new Promise((resolve) => { resolveDeferredPlannerMutation = resolve })
            }
            return Promise.resolve({ ok: true, enabled: true })
          }
          if (name === 'learnV2Assessments:grantAssessmentDelivery') {
            return new Promise((resolve) => { resolveGrantA = resolve })
          }
          if (name === 'learnV2Assessments:getAssessmentDelivery') {
            return new Promise((resolve) => { resolveGetDeliveryA = resolve })
          }
          if (name === 'learnV2Mastery:acceptMasterySubmission' || name === 'learnV2Responses:acceptResponse') {
            return new Promise((resolve) => { resolveAcceptResponseA = resolve })
          }
          return Promise.resolve({ ok: true })
        }),
        action: vi.fn(async () => null),
      }

      const bridge = createLearnM4PhaseFTodayBridge({
        result: directResult as never,
        candidate: directCandidate as never,
        allowed: true,
        checkingAccess: false,
        hasBlockingCanvasCheck: false,
        convexClient: directClient as never,
      })
      await flushHostAsync(4)

      // Probe for Session A is now in-flight; switch live result to Session B while retained candidate stays Session A!
      directResult.value = {
        status: 'ready',
        learningVoidId: VOID_B,
        sessionId: 'sess_inflight_B',
        plan: { blueprintRevisionId: REV_B, recordRevision: 2, blueprintRecordRevision: 1 },
        objective: { id: OBJ_B, title: 'In-flight Session B' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_B, phase: 'test_open', submissionId: null },
        },
      }
      await flushHostAsync(2)

      // Settle Session A's stale probe AFTER live result switched to Session B -> MUST be discarded!
      resolveGetAssessmentA({
        status: 'delivered',
        version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        assessmentOpportunityId: OPP_A,
        deliveryGrantId: GRANT_ID,
        responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
      })
      await flushHostAsync(3)
      expect(bridge.gradedActivity.value).toBeNull()
      expect(directPlannerMutations).toEqual([])

      const expectedUnavailable = {
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        status: 'unavailable',
        reasonCodes: ['client_unavailable'],
      }
      const expectedRejectedUnavailable = {
        kind: 'rejected',
        version: 'learn-v2.responses.v1',
        reasonCode: 'unavailable',
      }
      const setInlineSessionA = async () => {
        directResult.value = {
          status: 'ready',
          learningVoidId: VOID_A,
          sessionId: 'sess_inflight_A',
          plan: { blueprintRevisionId: REV_A, recordRevision: 1, blueprintRecordRevision: 1 },
          objective: { id: OBJ_A, title: 'In-flight Session A' },
          phaseFGradedActivity: {
            enabled: true,
            format: 'numeric',
            assessmentOpportunityId: OPP_A,
            opportunityMode: 'standard',
          },
        }
        await flushHostAsync(4)
        expect(bridge.gradedActivity.value?.assessmentOpportunityId).toBe(OPP_A)
      }
      const switchLiveToSessionB = async () => {
        directResult.value = {
          status: 'ready',
          learningVoidId: VOID_B,
          sessionId: 'sess_inflight_B',
          plan: { blueprintRevisionId: REV_B, recordRevision: 2, blueprintRecordRevision: 1 },
          objective: { id: OBJ_B, title: 'In-flight Session B' },
          phaseFGradedActivity: {
            enabled: true,
            format: 'numeric',
            assessmentOpportunityId: OPP_B,
            opportunityMode: 'standard',
          },
        }
        await flushHostAsync(2)
      }

      // 5a. Delayed grantAssessmentDelivery -> switches to Session B before RPC settles -> MUST return unavailable!
      await setInlineSessionA()
      const bridgeClient = bridge.gradedActivity.value!.client as {
        grantAssessmentDelivery: (args: Record<string, unknown>) => Promise<unknown>
        getAssessment: (args: Record<string, unknown>) => Promise<unknown>
        getAssessmentDelivery: (args: Record<string, unknown>) => Promise<unknown>
        acceptResponse: (args: Record<string, unknown>) => Promise<unknown>
      }
      const grantPromise = bridgeClient.grantAssessmentDelivery({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        assessmentOpportunityId: OPP_A,
        expectedRevision: 1,
        idempotencyKey: 'grant-key-a',
      })
      await flushHostAsync(2)
      await switchLiveToSessionB()
      resolveGrantA({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        status: 'granted',
        assessmentOpportunityId: OPP_A,
        deliveryGrantId: GRANT_ID,
      })
      const staleGrantResult = await grantPromise
      await flushHostAsync(3)

      expect(staleGrantResult).toEqual(expectedUnavailable)
      expect(bridge.gradedActivity.value).toBeNull()
      expect(directPlannerMutations).toEqual([])

      // 5b. Delayed getAssessment -> switches to Session B before RPC settles -> MUST return unavailable!
      await setInlineSessionA()
      const getAssessmentPromise = bridgeClient.getAssessment({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        assessmentOpportunityId: OPP_A,
      })
      await flushHostAsync(2)
      await switchLiveToSessionB()
      resolveGetAssessmentA({
        status: 'delivered',
        version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        assessmentOpportunityId: OPP_A,
        deliveryGrantId: GRANT_ID,
      })
      const staleGetAssessmentResult = await getAssessmentPromise
      await flushHostAsync(3)

      expect(staleGetAssessmentResult).toEqual(expectedUnavailable)
      expect(directPlannerMutations).toEqual([])

      // 5c. Delayed getAssessmentDelivery -> switches to Session B before RPC settles -> MUST return unavailable!
      await setInlineSessionA()
      const getDeliveryPromise = bridgeClient.getAssessmentDelivery({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        assessmentOpportunityId: OPP_A,
        idempotencyKey: 'delivery-key-a',
      })
      await flushHostAsync(2)
      await switchLiveToSessionB()
      resolveGetDeliveryA({
        value: {
          status: 'delivered',
          assessmentOpportunityId: OPP_A,
          deliveryGrantId: GRANT_ID,
        },
      })
      const staleGetDeliveryResult = await getDeliveryPromise
      await flushHostAsync(3)

      expect(staleGetDeliveryResult).toEqual(expectedUnavailable)
      expect(directPlannerMutations).toEqual([])

      // 5d. Delayed acceptResponse -> switches to Session B before RPC settles -> MUST return rejected unavailable!
      await setInlineSessionA()
      const acceptPromise = bridgeClient.acceptResponse({
        version: 'learn-v2.responses.v1',
        idempotencyKey: 'resp-key-a',
        response: {
          target: { assessmentOpportunityId: OPP_A },
          expectedRevision: 1,
          payload: { kind: 'numeric', value: 42 },
        },
      })
      await flushHostAsync(2)
      await switchLiveToSessionB()
      resolveAcceptResponseA({
        kind: 'accepted',
        version: 'learn-v2.responses.v1',
        submissionId: 'sub_stale_rpc_a',
      })
      const staleAcceptResult = await acceptPromise
      await flushHostAsync(3)

      expect(staleAcceptResult).toEqual(expectedRejectedUnavailable)
      expect(directPlannerMutations).toEqual([])

      // 5e. grantAssessmentDelivery staleness occurring DURING awaited notifyActivityAdmitted -> MUST return unavailable!
      await setInlineSessionA()
      deferNextPlannerMutation = true
      const grantMidNotifyPromise = bridgeClient.grantAssessmentDelivery({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        assessmentOpportunityId: OPP_A,
        expectedRevision: 1,
        idempotencyKey: 'grant-mid-notify-a',
      })
      await flushHostAsync(2)
      resolveGrantA({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        status: 'granted',
        assessmentOpportunityId: OPP_A,
        deliveryGrantId: GRANT_ID,
      })
      await flushHostAsync(3)
      expect(directPlannerMutations).toHaveLength(1)
      expect(resolveDeferredPlannerMutation).not.toBeNull()
      await switchLiveToSessionB()
      resolveDeferredPlannerMutation!({ ok: true, enabled: true })
      resolveDeferredPlannerMutation = null
      const midNotifyGrantResult = await grantMidNotifyPromise
      await flushHostAsync(3)

      expect(midNotifyGrantResult).toEqual(expectedUnavailable)
      expect(directPlannerMutations).toHaveLength(1)

      // 5f. acceptResponse staleness occurring DURING awaited notifyResponseSubmitted -> MUST return rejected unavailable!
      await setInlineSessionA()
      deferNextPlannerMutation = true
      const acceptMidNotifyPromise = bridgeClient.acceptResponse({
        version: 'learn-v2.responses.v1',
        idempotencyKey: 'resp-mid-notify-a',
        response: {
          target: { assessmentOpportunityId: OPP_A },
          expectedRevision: 1,
          payload: { kind: 'numeric', value: 42 },
        },
      })
      await flushHostAsync(2)
      resolveAcceptResponseA({
        kind: 'accepted',
        version: 'learn-v2.responses.v1',
        submissionId: 'sub_mid_notify_a',
      })
      await flushHostAsync(3)
      expect(directPlannerMutations).toHaveLength(2)
      expect(resolveDeferredPlannerMutation).not.toBeNull()
      await switchLiveToSessionB()
      resolveDeferredPlannerMutation!({ ok: true, enabled: true })
      const midNotifyAcceptResult = await acceptMidNotifyPromise
      await flushHostAsync(3)

      expect(midNotifyAcceptResult).toEqual(expectedRejectedUnavailable)
      expect(directPlannerMutations).toHaveLength(2)

      bridge.dispose()
    }, 30_000)
  })

  describe('Finding #6: [learningVoidId]/index.vue M4 Void production host journey', () => {
    it('mounts and drives live Multimodal Studio (single controller), cached Micro-Lab, and approved Code Sandbox from real Void workspace and wipes on refusal/revocation', async () => {
      hoistedFlags.multimodalStudioBackend = true

      vi.resetModules()
      vi.doMock('~/lib/learn-m4-multimodal-entry', () => ({
        LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED: true,
        MultimodalStudioQuietVoidFolioEntry: markRaw(MultimodalStudioQuietVoidFolio),
        loadLearnM4MultimodalStudioLive: () => import('~/composables/useLearnM4MultimodalStudioLive'),
      }))
      vi.doMock('~/lib/learn-m4-microlab-entry', () => ({
        LEARN_M4_MICROLAB_ENTRY_ENABLED: true,
        MicroLabQuietVoidSheetEntry: markRaw(MicroLabQuietVoidSheet),
        loadLearnM4MicroLabTemplates: () => import('#shared/learn-m4-microlabs'),
      }))
      vi.doMock('~/lib/learn-m4-code-sandbox-entry', () => ({
        LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED: true,
        CodeSandboxQuietVoidSheetEntry: markRaw(CodeSandboxQuietVoidSheet),
        loadLearnM4CodeSandboxTemplates: () => import('#shared/learn-m4-wasm-sandbox'),
      }))
      vi.doMock('~/lib/learn-m4-void-host-entry', async () => {
        const { default: FreshVoidHostPanel } = await import('~/components/learn-v2/m4-host/LearnM4VoidHostPanel.vue')
        return {
          LEARN_M4_VOID_HOST_ENTRY_ENABLED: true,
          LearnM4VoidHostEntry: markRaw(FreshVoidHostPanel),
        }
      })

      const studioListeners: Array<(payload: unknown) => void> = []
      const studioMutations: Array<{ name: string, args: Record<string, unknown> }> = []
      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4MultimodalStudio:getMultimodalStudioState') {
            studioListeners.push(onNext)
            queueMicrotask(() => onNext(buildLiveStudioSnapshot()))
          }
          return vi.fn()
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          studioMutations.push({ name, args })
          return { ok: true, enabled: true, awardsMastery: false }
        }),
      }

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const VoidPage = (await import('~/pages/app/learn/[learningVoidId]/index.vue')).default
      const Host = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClient as never)
          return () => h(VoidPage)
        },
      })
      checkingAccessRef.value = true
      const wrapper = await mountSuspended(Host, { attachTo: document.body })
      await flushHostAsync(4)

      // 1. Pending access fails closed completely (G-05): zero M4 shelf/hosts and zero live Studio subscriptions
      expect(wrapper.text()).toContain('Checking learning access')
      expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(false)
      expect(studioListeners).toHaveLength(0)

      // Access resolves -> quiet M4 launcher shelf renders all three gated entry buttons & live Studio subscribes
      checkingAccessRef.value = false
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)
        expect(studioListeners).toHaveLength(1)
        expect(wrapper.get('[data-testid="learn-v2-open-multimodal-studio"]').attributes('disabled')).toBeUndefined()
        expect(wrapper.get('[data-testid="learn-v2-open-microlab"]').attributes('disabled')).toBeUndefined()
        expect(wrapper.get('[data-testid="learn-v2-open-code-sandbox"]').attributes('disabled')).toBeUndefined()
      }, { timeout: 5_000, interval: 20 })

      // 2. Open Multimodal Studio -> mounts Folio using the SINGLE live Studio controller!
      await wrapper.get('[data-testid="learn-v2-open-multimodal-studio"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('ready')
        expect(wrapper.get('[data-testid="multimodal-heading"]').text()).toContain('Prior Odds in Practice')
      }, { timeout: 5_000, interval: 20 })

      // Switch to Maintenance Drill, reveal, and rate -> hits real Convex recordMaintenanceDrillRating!
      await wrapper.get('[data-testid="multimodal-mode-drill"]').trigger('click')
      await flushHostAsync(2)
      await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(studioMutations).toHaveLength(1)
        expect(wrapper.get('[data-testid="multimodal-drill-complete"]').text()).toContain('Maintenance check finished')
      }, { timeout: 5_000, interval: 20 })

      expect(studioMutations[0]!.name).toBe('learnM4MultimodalStudio:recordMaintenanceDrillRating')
      expect(studioMutations[0]!.args).toEqual({
        learningVoidId: VOID_ID,
        blueprintRevisionId: REV_ID,
        objectiveId: OBJ_ID,
        cardId: 'drill-host-1',
        quality: 4,
      })

      // Back to overview returns calmly and restores launcher focus
      await wrapper.get('[data-testid="multimodal-back-button"]').trigger('click')
      await flushHostAsync(2)
      expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)

      // 3. Open Interactive Micro-Lab -> prefers validated server-cached concept micro-lab template!
      await wrapper.get('[data-testid="learn-v2-open-microlab"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="learn-v2-void-m4-microlab-host"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('ready')
        expect(wrapper.get('[data-testid="microlab-title"]').text()).toContain('Cached BFS Queue Explorer')
      }, { timeout: 5_000, interval: 20 })

      await wrapper.get('[data-testid="microlab-back-button"]').trigger('click')
      await flushHostAsync(2)

      // 4. Open Code Sandbox -> loads approved WASM sandbox reference templates!
      await wrapper.get('[data-testid="learn-v2-open-code-sandbox"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="learn-v2-void-m4-code-sandbox-host"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('ready')
        expect(wrapper.find('[data-testid="learn-v2-void-m4-code-sandbox-selector"]').exists()).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      // 5. Open-check pause / readFailure immediately closes active M4 surface (Learn #20 / G-01)
      journeyState.readFailure = { reason: 'test_open', retryable: false }
      await flushHostAsync(3)
      expect(wrapper.find('[data-testid="learn-v2-void-m4-code-sandbox-host"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(false)

      wrapper.unmount()
    }, 30_000)

    it('returns cleanly to Void overview without a blank host and disables Studio launcher on live { enabled: false } or source_withdrawn_suppressed refusal, and clears deep-link m4 query on close', async () => {
      hoistedFlags.multimodalStudioBackend = true

      vi.resetModules()
      vi.doMock('~/lib/learn-m4-multimodal-entry', () => ({
        LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED: true,
        MultimodalStudioQuietVoidFolioEntry: markRaw(MultimodalStudioQuietVoidFolio),
        loadLearnM4MultimodalStudioLive: () => import('~/composables/useLearnM4MultimodalStudioLive'),
      }))
      vi.doMock('~/lib/learn-m4-microlab-entry', () => ({
        LEARN_M4_MICROLAB_ENTRY_ENABLED: true,
        MicroLabQuietVoidSheetEntry: markRaw(MicroLabQuietVoidSheet),
        loadLearnM4MicroLabTemplates: () => import('#shared/learn-m4-microlabs'),
      }))
      vi.doMock('~/lib/learn-m4-code-sandbox-entry', () => ({
        LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED: true,
        CodeSandboxQuietVoidSheetEntry: markRaw(CodeSandboxQuietVoidSheet),
        loadLearnM4CodeSandboxTemplates: () => import('#shared/learn-m4-wasm-sandbox'),
      }))
      vi.doMock('~/lib/learn-m4-void-host-entry', async () => {
        const { default: FreshVoidHostPanel } = await import('~/components/learn-v2/m4-host/LearnM4VoidHostPanel.vue')
        return {
          LEARN_M4_VOID_HOST_ENTRY_ENABLED: true,
          LearnM4VoidHostEntry: markRaw(FreshVoidHostPanel),
        }
      })

      // Case A: Live { enabled: false } refusal while Studio is open via ?m4=studio deep-link
      const studioListenersA: Array<(payload: unknown) => void> = []
      const convexClientA = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4MultimodalStudio:getMultimodalStudioState') {
            studioListenersA.push(onNext)
            queueMicrotask(() => onNext(buildLiveStudioSnapshot()))
          }
          return vi.fn()
        }),
        mutation: vi.fn(async () => ({ ok: true, enabled: true, awardsMastery: false })),
      }

      routeState.query = { section: 'overview', m4: 'studio' }
      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const VoidPage = (await import('~/pages/app/learn/[learningVoidId]/index.vue')).default
      const HostA = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClientA as never)
          return () => h(VoidPage)
        },
      })
      const wrapperA = await mountSuspended(HostA, { attachTo: document.body })
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapperA.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(true)
        expect(wrapperA.get('[data-testid="multimodal-quiet-void-folio"]').attributes('data-lifecycle')).toBe('ready')
      }, { timeout: 5_000, interval: 20 })

      // Server flips live Studio query to { enabled: false } -> MUST exit Studio host cleanly (no blank container!) and disable launcher
      studioListenersA[0]!({ enabled: false })
      await flushHostAsync(4)

      expect(wrapperA.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(false)
      expect(wrapperA.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)
      const studioBtnA = wrapperA.get('[data-testid="learn-v2-open-multimodal-studio"]')
      expect(studioBtnA.attributes('disabled')).toBeDefined()
      expect(studioBtnA.attributes('aria-disabled')).toBe('true')

      // Attempting to click disabled launcher MUST NOT re-open a blank Studio host
      await studioBtnA.trigger('click')
      await flushHostAsync(2)
      expect(wrapperA.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(false)
      wrapperA.unmount()

      // Case B: Mutation returning source_withdrawn_suppressed while Studio is open -> exits cleanly to Void overview & disables launcher
      const studioListenersB: Array<(payload: unknown) => void> = []
      const convexClientB = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4MultimodalStudio:getMultimodalStudioState') {
            studioListenersB.push(onNext)
            queueMicrotask(() => onNext(buildLiveStudioSnapshot()))
          }
          return vi.fn()
        }),
        mutation: vi.fn(async () => ({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })),
      }

      routeState.query = { section: 'overview' }
      const HostB = defineComponent({
        setup() {
          provide(FreshConvexKey, convexClientB as never)
          return () => h(VoidPage)
        },
      })
      const wrapperB = await mountSuspended(HostB, { attachTo: document.body })
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapperB.get('[data-testid="learn-v2-open-multimodal-studio"]').attributes('disabled')).toBeUndefined()
      }, { timeout: 5_000, interval: 20 })

      await wrapperB.get('[data-testid="learn-v2-open-multimodal-studio"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapperB.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      await wrapperB.get('[data-testid="multimodal-mode-drill"]').trigger('click')
      await flushHostAsync(2)
      await wrapperB.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
      await wrapperB.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapperB.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(false)
        expect(wrapperB.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      const studioBtnB = wrapperB.get('[data-testid="learn-v2-open-multimodal-studio"]')
      expect(studioBtnB.attributes('disabled')).toBeDefined()
      expect(studioBtnB.attributes('aria-disabled')).toBe('true')
      expect(wrapperB.get('[data-testid="learn-v2-open-microlab"]').attributes('disabled')).toBeUndefined()
      wrapperB.unmount()

      // Case C: Closing a deep-linked surface clears route.query.m4 so a subsequent checkingAccess toggle does not re-open it
      routeState.query = { section: 'overview', m4: 'microlab' }
      const nuxtRouter = useRouter()
      const replaceSpy = vi.spyOn(nuxtRouter, 'replace').mockImplementation(async (to: unknown) => {
        if (to && typeof to === 'object' && 'query' in to && to.query && typeof to.query === 'object') {
          routeState.query = { ...(to.query as Record<string, string | undefined>) }
        }
        return undefined
      })
      const wrapperC = await mountSuspended(HostB, { attachTo: document.body })
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapperC.find('[data-testid="learn-v2-void-m4-microlab-host"]').exists()).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      await wrapperC.get('[data-testid="microlab-back-button"]').trigger('click')
      await flushHostAsync(3)
      expect(replaceSpy).toHaveBeenCalledWith({ query: { section: 'overview' } })
      expect(routeState.query.m4).toBeUndefined()
      expect(wrapperC.find('[data-testid="learn-v2-void-m4-microlab-host"]').exists()).toBe(false)

      // Toggle checkingAccess true -> false: closed deep-linked surface MUST NOT re-open!
      checkingAccessRef.value = true
      await flushHostAsync(2)
      checkingAccessRef.value = false
      await flushHostAsync(3)
      expect(wrapperC.find('[data-testid="learn-v2-void-m4-microlab-host"]').exists()).toBe(false)
      expect(wrapperC.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)
      replaceSpy.mockRestore()
      wrapperC.unmount()
    }, 30_000)
  })
})
