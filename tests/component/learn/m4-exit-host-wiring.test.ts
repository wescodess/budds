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
  computePhaseFPlannerSnapshotDigest,
  phaseFPlannerSnapshotSchema,
  serializeCanonicalPhaseFJson,
  type PhaseFPlannerSnapshot,
} from '~~/shared/learn-m4-phase-f-planner'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  M4_STUDIO_DEFINITIVE_REFUSAL_REASONS,
  buildConceptMicroLabCacheKey,
  computeMaintenanceDrillNextReview,
  evaluateAudioMilestoneQuota,
  isM4StudioDefinitiveRefusalReason,
  projectCachedConceptMicroLab,
  projectPublicActiveViewingLesson,
  projectPublicMaintenanceDrillCard,
  projectPublicMilestoneLecture,
  selectMaintenanceDrillQueue,
  type M3BillingEntitlementSnapshot,
} from '~~/shared/learn-m4-multimodal-voids'
import {
  projectSafeSlideGuide,
  resolveCitationNumbers,
} from '~/utils/learn-m4-multimodal-ui'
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
    eligibleMaintenanceDrillItems: [{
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

function buildValidPhaseFBootstrapCandidate(options: {
  readonly blueprintRevisionId: Id<'learnBlueprintRevisions'>
  readonly objectiveId: Id<'learnObjectives'>
  readonly milestoneId: Id<'learnMilestones'>
  readonly evidenceDigestHex?: string
  readonly capturedAtMs?: number
}) {
  const evidenceDigest = options.evidenceDigestHex ?? 'a'.repeat(64)
  const milestoneRevisionId = `mrev:${options.blueprintRevisionId}:${options.milestoneId}`
  const snapshot: PhaseFPlannerSnapshot = phaseFPlannerSnapshotSchema.parse({
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
    teachingEpochId: 'baseline-epoch-v1',
    opportunityId: `boot:${options.blueprintRevisionId}:${options.objectiveId}`,
    conceptId: `obj:${options.objectiveId}`,
    masteryRung: 'independent',
    evidenceAvailability: 'available',
    recentUnassistedAttempts: 3,
    recentAssistedAttempts: 0,
    daysSinceLastPractice: 2,
    hasActiveMisconception: false,
    activeInteractiveLabAvailable: false,
    evidenceDigest,
    capturedAtMs: options.capturedAtMs ?? BASE_NOW_MS,
    sourceDependencies: [{ canonicalUrl: SOURCE_URL }],
  })
  return {
    objectiveId: options.objectiveId,
    milestoneId: options.milestoneId,
    milestoneRevisionId,
    preregistrationId: `prereg:${options.blueprintRevisionId}`,
    sourceCanonicalUrls: [SOURCE_URL],
    sourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
    evidenceDigest,
    availability: 'available' as const,
    snapshot,
    snapshotJson: serializeCanonicalPhaseFJson(snapshot),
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
      let hasDecision = false
      let hasAssignment = false
      let getAssessmentCallCount = 0
      const plannerListeners: Array<(payload: unknown) => void> = []
      const plannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []
      const assessmentMutations: Array<{ name: string, args: Record<string, unknown> }> = []
      const bootstrapCandidate = buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: OBJ_ID,
        milestoneId: 'ms_1' as Id<'learnMilestones'>,
      })

      const deliveredOptions = [
        { optionId: 'opt_denatures', text: 'The enzyme loses its folded active site above 55 °C.' },
        { optionId: 'opt_freezes', text: 'The substrate turns into a solid crystal above 55 °C.' },
      ]

      const pushPlannerState = () => {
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
                reasonCode: 'independent_held_out_transfer',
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
          milestoneAssignments: hasAssignment
            ? [{
                assignmentId: 'assign_today_1',
                assignmentKey: 'mseq_today_1',
                milestoneId: 'ms_1',
                milestoneRevisionId: bootstrapCandidate.milestoneRevisionId,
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
              }]
            : [],
          deliveredExposures: [],
          bootstrapCandidates: [bootstrapCandidate],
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
            getAssessmentCallCount += 1
            if (assessmentPhase === 'ready') {
              // Realistic pre-grant state: getAssessment returns unavailable until delivery is granted!
              return {
                status: 'unavailable',
                version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
                reasonCodes: ['not_delivered'],
              }
            }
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
            if (name === 'learnM4PhaseFPlanner:assignMilestoneSequencing') {
              hasAssignment = true
              pushPlannerState()
              return { ok: true, enabled: true, assignmentKey: 'mseq_today_1', milestoneRevisionId: bootstrapCandidate.milestoneRevisionId, arm: 'adaptive' }
            }
            if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
              // Enforce real strict server schema validation against PhaseFPlannerSnapshot!
              phaseFPlannerSnapshotSchema.parse(JSON.parse(String(args.snapshotJson)))
              hasDecision = true
              pushPlannerState()
              return { ok: true, enabled: true, decisionKey: 'pfd_today_1', workState: 'unstarted' }
            }
            if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
              if (args.targetWorkState === 'admitted') plannerWorkState = 'admitted'
              if (args.targetWorkState === 'submitted') plannerWorkState = 'submitted'
              pushPlannerState()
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

      // Realistic unseeded getToday shape: NO synthetic phaseFPlanner, NO inline phaseFGradedActivity,
      // and pre-grant assessment.state ({ phase: 'ready', revision: 1 })!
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
          state: { status: 'available', assessmentOpportunityId: OPP_ID, revision: 1, phase: 'ready', submissionId: null },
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

      // 1. Fresh unseeded session automatically bootstraps assignMilestoneSequencing + freezeNextMoveDecision
      //    using real schema-valid PhaseFPlannerSnapshot from server bootstrapCandidates!
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(plannerMutations.some(
          call => call.name === 'learnM4PhaseFPlanner:assignMilestoneSequencing'
            && call.args.milestoneId === 'ms_1'
            && call.args.measurementObjectiveId === OBJ_ID,
        )).toBe(true)
        expect(plannerMutations.some(call => call.name === 'learnM4PhaseFPlanner:freezeNextMoveDecision')).toBe(true)
      }, { timeout: 5_000, interval: 20 })

      const freezeCall = plannerMutations.find(call => call.name === 'learnM4PhaseFPlanner:freezeNextMoveDecision')!
      expect(() => phaseFPlannerSnapshotSchema.parse(JSON.parse(String(freezeCall.args.snapshotJson)))).not.toThrow()

      // Pre-grant probe returned unavailable -> Phase F bench is NOT mounted yet!
      expect(getAssessmentCallCount).toBeGreaterThanOrEqual(1)
      expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)

      // 2. Grant delivery on the EXACT SAME opportunityId (phase: 'ready' -> 'test_open', revision: 1 -> 2):
      //    assessment discovery watcher MUST immediately re-trigger getAssessment and mount the Phase F bench!
      assessmentPhase = 'test_open'
      assessmentRevision = 2
      todayQueryDataRef.value = {
        ...(todayQueryDataRef.value as Record<string, unknown>),
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_ID, revision: 2, phase: 'test_open', submissionId: null },
        },
      }

      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="phase-f-choice-option-A"]').text()).toContain('loses its folded active site')
        // Planner advances frozen decision to admitted and records delivered exposure on the newly assigned milestone!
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
          bootstrapCandidates: [
            buildValidPhaseFBootstrapCandidate({
              blueprintRevisionId: REV_ID,
              objectiveId: OBJ_1,
              milestoneId: 'ms_1' as Id<'learnMilestones'>,
              evidenceDigestHex: '1'.repeat(64),
            }),
            buildValidPhaseFBootstrapCandidate({
              blueprintRevisionId: REV_ID,
              objectiveId: OBJ_2,
              milestoneId: 'ms_2' as Id<'learnMilestones'>,
              evidenceDigestHex: '2'.repeat(64),
            }),
          ],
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
                bootstrapCandidates: [
                  buildValidPhaseFBootstrapCandidate({
                    blueprintRevisionId: (args.blueprintRevisionId ?? REV_A) as Id<'learnBlueprintRevisions'>,
                    objectiveId: OBJ_B,
                    milestoneId: 'ms_b' as Id<'learnMilestones'>,
                    evidenceDigestHex: 'b'.repeat(64),
                  }),
                ],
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
          state: { status: 'available', assessmentOpportunityId: OPP_B, revision: 2, phase: 'test_open', submissionId: null },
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
                  workState: 'admitted',
                  plannedMove: 'held_out_transfer_check',
                  reasonCode: 'independent_ready',
                  availability: 'available',
                  decision: null,
                  pointOfUse: null,
                  replay: null,
                  originalActivityPinId: OPP_A,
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

    it('Fix Cycle 1 P1 regression: two Today sessions on the SAME objectiveId never reuse Session A submitted decision, withhold exposure until Session B decision pin is verified, and bind Session B exposure strictly to Session B decisionKey', async () => {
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

      const { createLearnM4PhaseFTodayBridge } = await import('~/lib/learn-m4-phase-f-today-bridge')

      const SHARED_OBJ = 'obj_two_sess_shared' as Id<'learnObjectives'>
      const SHARED_MS = 'ms_two_sess_shared' as Id<'learnMilestones'>
      const OPP_A = 'opp_two_sess_A'
      const OPP_B = 'opp_two_sess_B'
      const SUB_A = 'sub_two_sess_A'
      const SUB_B = 'sub_two_sess_B'

      const bootCandidate = buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: SHARED_OBJ,
        milestoneId: SHARED_MS,
        evidenceDigestHex: '9'.repeat(64),
      })

      type SimDecision = {
        decisionId: string
        decisionKey: string
        idempotencyKey: string
        objectiveId: Id<'learnObjectives'>
        workState: 'unstarted' | 'admitted' | 'submitted'
        originalActivityPinId: string | null
        originalSubmissionPinId: string | null
      }
      const decisionsStore: SimDecision[] = []
      const exposuresStore: Array<{ exposureKey: string, assignmentKey: string, decisionKey?: string, exposureStatus: string, deliveredMove: string | null }> = []
      let hasAssignment = false
      let freezeSeq = 0
      let deferFreezeB = false
      let releaseDeferredFreezeB: (() => void) | null = null
      const plannerListeners: Array<(payload: unknown) => void> = []
      const plannerMutations: Array<{ name: string, args: Record<string, unknown> }> = []

      const pushPlannerState = () => {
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
          decisions: [...decisionsStore].reverse().map((d, idx) => ({
            decisionId: d.decisionId,
            decisionKey: d.decisionKey,
            objectiveId: d.objectiveId,
            policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
            snapshotDigest: 'c'.repeat(64),
            workState: d.workState,
            plannedMove: 'held_out_transfer_check',
            reasonCode: 'independent_ready',
            availability: 'available',
            decision: null,
            pointOfUse: null,
            replay: null,
            originalActivityPinId: d.originalActivityPinId,
            originalSubmissionPinId: d.originalSubmissionPinId,
            awardsMastery: false,
            revision: idx + 1,
            createdAt: BASE_NOW_MS + idx * 1_000,
            updatedAt: BASE_NOW_MS + idx * 1_000,
          })),
          milestoneAssignments: hasAssignment
            ? [{
                assignmentId: 'assign_two_sess_1',
                assignmentKey: 'mseq_two_sess_1',
                milestoneId: SHARED_MS,
                milestoneRevisionId: bootCandidate.milestoneRevisionId,
                measurementObjectiveId: SHARED_OBJ,
                analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                arm: 'adaptive',
                rootAssignmentKey: 'mseq_two_sess_1',
                availability: 'available',
                assignment: null,
                awardsMastery: false,
                revision: 1,
                createdAt: BASE_NOW_MS,
                updatedAt: BASE_NOW_MS,
              }]
            : [],
          deliveredExposures: exposuresStore.map((e, idx) => ({
            exposureId: `exp_doc_${idx}`,
            exposureKey: e.exposureKey,
            assignmentKey: e.assignmentKey,
            milestoneRevisionId: bootCandidate.milestoneRevisionId,
            ...(e.decisionKey ? { decisionKey: e.decisionKey } : {}),
            exposureStatus: e.exposureStatus,
            deliveredMove: e.deliveredMove,
            availability: 'available',
            exposure: null,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS + idx * 1_000,
            updatedAt: BASE_NOW_MS + idx * 1_000,
          })),
          bootstrapCandidates: [bootCandidate],
        }
        for (const listener of plannerListeners) listener(snapshot)
      }

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState())
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          if (getFunctionName(refFn) === 'learnV2Assessments:getAssessment') {
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: args.assessmentOpportunityId,
              deliveryGrantId: GRANT_ID,
              responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name.startsWith('learnM4PhaseFPlanner:')) {
            plannerMutations.push({ name, args })
            if (name === 'learnM4PhaseFPlanner:assignMilestoneSequencing') {
              hasAssignment = true
              pushPlannerState()
              return { ok: true, enabled: true, assignmentKey: 'mseq_two_sess_1', milestoneRevisionId: bootCandidate.milestoneRevisionId, arm: 'adaptive' }
            }
            if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
              if (deferFreezeB) {
                deferFreezeB = false
                await new Promise<void>((resolve) => { releaseDeferredFreezeB = resolve })
              }
              const idemKey = String(args.idempotencyKey)
              const existing = decisionsStore.find(d => d.idempotencyKey === idemKey)
              if (existing) {
                return { ok: true, enabled: true, idempotentReplay: true, decisionKey: existing.decisionKey, workState: existing.workState }
              }
              freezeSeq += 1
              const decisionKey = `pfd_two_sess_${freezeSeq}`
              decisionsStore.push({
                decisionId: `dec_two_sess_${freezeSeq}`,
                decisionKey,
                idempotencyKey: idemKey,
                objectiveId: args.objectiveId as Id<'learnObjectives'>,
                workState: 'unstarted',
                originalActivityPinId: null,
                originalSubmissionPinId: null,
              })
              pushPlannerState()
              return { ok: true, enabled: true, idempotentReplay: false, decisionKey, workState: 'unstarted' }
            }
            if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
              const row = decisionsStore.find(d => d.decisionKey === String(args.decisionKey))
              if (!row) return { ok: false, enabled: true, reason: 'decision_not_found' }
              if (row.workState === 'submitted') {
                throw new Error('Cannot advance already-submitted decision')
              }
              if (row.workState !== 'unstarted' && args.originalActivityPinId && row.originalActivityPinId && row.originalActivityPinId !== args.originalActivityPinId) {
                throw new Error('originalActivityPinId cannot be modified after admission')
              }
              if (args.targetWorkState === 'admitted') {
                row.workState = 'admitted'
                row.originalActivityPinId = String(args.originalActivityPinId)
              }
              if (args.targetWorkState === 'submitted') {
                row.workState = 'submitted'
                row.originalActivityPinId = row.originalActivityPinId ?? String(args.originalActivityPinId)
                row.originalSubmissionPinId = String(args.originalSubmissionPinId)
              }
              pushPlannerState()
              return {
                ok: true,
                enabled: true,
                decisionKey: row.decisionKey,
                workState: row.workState,
                originalActivityPinId: row.originalActivityPinId,
                originalSubmissionPinId: row.originalSubmissionPinId,
              }
            }
            if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
              exposuresStore.push({
                exposureKey: String(args.exposureKey),
                assignmentKey: String(args.assignmentKey),
                ...(args.decisionKey ? { decisionKey: String(args.decisionKey) } : {}),
                exposureStatus: String(args.exposureStatus),
                deliveredMove: args.deliveredMove === null ? null : String(args.deliveredMove),
              })
              pushPlannerState()
              return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
            }
          }
          if (name === 'learnV2Mastery:acceptMasterySubmission') {
            const subObj = args.submission as { response?: { target?: { assessmentOpportunityId?: string } } } | undefined
            const oppId = subObj?.response?.target?.assessmentOpportunityId
            return {
              kind: 'accepted',
              version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
              submissionId: oppId === OPP_B ? SUB_B : SUB_A,
            }
          }
          return { ok: true }
        }),
        action: vi.fn(async () => null),
      }

      const todayResult = ref<Record<string, unknown>>({
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_two_A',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 1, blueprintRecordRevision: 1 },
        objective: { id: SHARED_OBJ, title: 'Shared Objective Session A' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_A, revision: 1, phase: 'test_open', submissionId: null },
        },
      })
      const todayCandidate = ref<Record<string, unknown>>({
        learningVoidId: VOID_ID,
        studySessionId: 'sess_two_A',
        assessmentOpportunityId: OPP_A,
        objectiveTitle: 'Shared Objective Session A',
        reason: 'today',
      })

      const bridge = createLearnM4PhaseFTodayBridge({
        result: todayResult as never,
        candidate: todayCandidate as never,
        allowed: true,
        checkingAccess: false,
        hasBlockingCanvasCheck: false,
        convexClient: convexClient as never,
      })

      // 1. Session A freezes pfd_two_sess_1, admits OPP_A, records exposure against pfd_two_sess_1
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(1)
        expect(decisionsStore[0]!.workState).toBe('admitted')
        expect(decisionsStore[0]!.originalActivityPinId).toBe(OPP_A)
        expect(exposuresStore).toHaveLength(1)
        expect(exposuresStore[0]!.decisionKey).toBe('pfd_two_sess_1')
        expect(exposuresStore[0]!.exposureStatus).toBe('delivered')
      }, { timeout: 5_000, interval: 20 })

      // Submit Session A -> pfd_two_sess_1 becomes submitted (originalActivityPinId: OPP_A, originalSubmissionPinId: SUB_A)
      const bridgeClient = bridge.gradedActivity.value!.client as {
        acceptResponse: (args: Record<string, unknown>) => Promise<unknown>
      }
      await bridgeClient.acceptResponse({
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'resp-two-sess-A',
        response: {
          target: { assessmentOpportunityId: OPP_A },
          expectedRevision: 1,
          payload: { kind: 'numeric', value: 12 },
        },
      })
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore[0]!.workState).toBe('submitted')
        expect(decisionsStore[0]!.originalSubmissionPinId).toBe(SUB_A)
      }, { timeout: 5_000, interval: 20 })

      // 2. Switch to Session B on the EXACT SAME SHARED_OBJ with a NEW opportunity OPP_B (defer freeze to verify exposure withholding!)
      deferFreezeB = true
      todayResult.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_two_B',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 2, blueprintRecordRevision: 1 },
        objective: { id: SHARED_OBJ, title: 'Shared Objective Session B' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_B, revision: 1, phase: 'test_open', submissionId: null },
        },
      }
      todayCandidate.value = {
        learningVoidId: VOID_ID,
        studySessionId: 'sess_two_B',
        assessmentOpportunityId: OPP_B,
        objectiveTitle: 'Shared Objective Session B',
        reason: 'today',
      }
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(releaseDeferredFreezeB).not.toBeNull()
      }, { timeout: 5_000, interval: 20 })
      await flushHostAsync(4)

      // While Session B's freeze is still pending, exposure MUST BE WITHHELD (NEVER recorded against Session A's pfd_two_sess_1 or with undefined decisionKey!)
      expect(exposuresStore).toHaveLength(1)
      expect(
        plannerMutations.filter(
          call => call.name === 'learnM4PhaseFPlanner:recordDeliveredExposure'
            && String(call.args.exposureKey).includes('sess_two_B'),
        ),
      ).toHaveLength(0)

      // 3. Release Session B's freeze -> Session B gets distinct decision pfd_two_sess_2, admits OPP_B, and records exposure strictly against pfd_two_sess_2!
      releaseDeferredFreezeB!()
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(2)
        expect(decisionsStore[1]!.decisionKey).toBe('pfd_two_sess_2')
        expect(decisionsStore[1]!.workState).toBe('admitted')
        expect(decisionsStore[1]!.originalActivityPinId).toBe(OPP_B)
        expect(exposuresStore).toHaveLength(2)
      }, { timeout: 5_000, interval: 20 })

      expect(decisionsStore[0]!.idempotencyKey).not.toBe(decisionsStore[1]!.idempotencyKey)
      expect(exposuresStore[1]!.decisionKey).toBe('pfd_two_sess_2')
      expect(exposuresStore[1]!.decisionKey).not.toBe('pfd_two_sess_1')
      expect(exposuresStore[1]!.exposureStatus).toBe('delivered')

      // 4. Submit Session B -> pfd_two_sess_2 advances cleanly to submitted with OPP_B / SUB_B while pfd_two_sess_1 remains untouched!
      await bridgeClient.acceptResponse({
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'resp-two-sess-B',
        response: {
          target: { assessmentOpportunityId: OPP_B },
          expectedRevision: 1,
          payload: { kind: 'numeric', value: 24 },
        },
      })
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore[1]!.workState).toBe('submitted')
        expect(decisionsStore[1]!.originalActivityPinId).toBe(OPP_B)
        expect(decisionsStore[1]!.originalSubmissionPinId).toBe(SUB_B)
      }, { timeout: 5_000, interval: 20 })
      expect(decisionsStore[0]).toMatchObject({
        decisionKey: 'pfd_two_sess_1',
        workState: 'submitted',
        originalActivityPinId: OPP_A,
        originalSubmissionPinId: SUB_A,
      })

      bridge.dispose()
    }, 30_000)

    it('Fix Cycle 2 + P1-B regression: switching from Session A BEFORE admission never lets Session B bind Session A unstarted decision, and returning to Session A with advancing capturedAtMs recovers pfd_unstarted_1 via authoritative idempotencyKey without re-calling freezeNextMoveDecision', async () => {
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

      const { createLearnM4PhaseFTodayBridge } = await import('~/lib/learn-m4-phase-f-today-bridge')

      const SHARED_OBJ = 'obj_unstarted_shared' as Id<'learnObjectives'>
      const MS_SHARED = 'ms_unstarted_shared' as Id<'learnMilestones'>
      const OPP_A = 'opp_unstarted_A'
      const OPP_B = 'opp_unstarted_B'
      let currentNowMs = BASE_NOW_MS
      let suppressBootstrapCandidates = false
      const makeBootCandidate = () => buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: SHARED_OBJ,
        milestoneId: MS_SHARED,
        evidenceDigestHex: '9'.repeat(64),
        capturedAtMs: currentNowMs,
      })

      interface UnstartedSimDecision {
        decisionId: string
        decisionKey: string
        idempotencyKey: string
        snapshotDigest: string
        objectiveId: Id<'learnObjectives'>
        workState: 'unstarted' | 'admitted' | 'submitted'
        originalActivityPinId: string | null
        originalSubmissionPinId: string | null
      }
      const decisionsStore: UnstartedSimDecision[] = []
      const exposuresStore: Array<{ exposureKey: string, assignmentKey: string, decisionKey?: string, exposureStatus: string }> = []
      let hasAssignment = false
      let freezeSeq = 0
      let freezeCallCount = 0
      const plannerListeners: Array<(payload: unknown) => void> = []

      const pushPlannerState = () => {
        const bootCandidate = makeBootCandidate()
        const payload = {
          enabled: true,
          capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
          policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
          analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          withdrawnSourceDetected: false,
          awardsMastery: false,
          evaluatedAtMs: currentNowMs,
          bootstrapCandidates: suppressBootstrapCandidates ? [] : [bootCandidate],
          decisions: decisionsStore.map(d => ({
            decisionId: d.decisionId,
            decisionKey: d.decisionKey,
            idempotencyKey: d.idempotencyKey,
            objectiveId: d.objectiveId,
            policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
            snapshotDigest: d.snapshotDigest,
            workState: d.workState,
            plannedMove: 'held_out_transfer_check',
            reasonCode: 'independent_ready',
            availability: 'available',
            decision: null,
            pointOfUse: null,
            replay: null,
            originalActivityPinId: d.originalActivityPinId,
            originalSubmissionPinId: d.originalSubmissionPinId,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS,
            updatedAt: currentNowMs,
          })),
          milestoneAssignments: hasAssignment
            ? [{
                assignmentId: 'assign_unstarted_1',
                assignmentKey: 'mseq_unstarted_1',
                milestoneId: MS_SHARED,
                milestoneRevisionId: bootCandidate.milestoneRevisionId,
                measurementObjectiveId: SHARED_OBJ,
                analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                arm: 'adaptive',
                rootAssignmentKey: 'mseq_unstarted_1',
                availability: 'available',
                assignment: null,
                awardsMastery: false,
                revision: 1,
                createdAt: BASE_NOW_MS,
                updatedAt: currentNowMs,
              }]
            : [],
          deliveredExposures: exposuresStore,
        }
        for (const listener of plannerListeners) listener(payload)
      }

      // Session A has NOT been granted delivery yet (so Session A freezes but does NOT admit).
      // Session B HAS been delivered so Session B immediately attempts admission!
      const deliveredOpps = new Set<string>([OPP_B])

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState())
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          if (getFunctionName(refFn) === 'learnV2Assessments:getAssessment') {
            const oppId = String(args.assessmentOpportunityId)
            if (!deliveredOpps.has(oppId)) {
              return { status: 'unavailable', version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, reasonCodes: ['delivery_not_granted'] }
            }
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: oppId,
              deliveryGrantId: GRANT_ID,
              responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:assignMilestoneSequencing') {
            hasAssignment = true
            pushPlannerState()
            return { ok: true, enabled: true, assignmentKey: 'mseq_unstarted_1', milestoneRevisionId: makeBootCandidate().milestoneRevisionId, arm: 'adaptive' }
          }
          if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
            freezeCallCount += 1
            const idemKey = String(args.idempotencyKey)
            const incomingSnapshot = phaseFPlannerSnapshotSchema.parse(JSON.parse(String(args.snapshotJson)))
            const incomingDigest = computePhaseFPlannerSnapshotDigest(incomingSnapshot)
            const existing = decisionsStore.find(d => d.idempotencyKey === idemKey)
            if (existing) {
              // Strictly mirror convex/learnM4PhaseFPlanner.ts:1249 snapshotDigest replay validation!
              if (existing.snapshotDigest !== incomingDigest) {
                throw new Error('idempotencyKey already bound to a different Phase F decision')
              }
              return { ok: true, enabled: true, idempotentReplay: true, decisionKey: existing.decisionKey, snapshotDigest: existing.snapshotDigest, workState: existing.workState }
            }
            freezeSeq += 1
            const decisionKey = `pfd_unstarted_${freezeSeq}`
            decisionsStore.push({
              decisionId: `dec_unstarted_${freezeSeq}`,
              decisionKey,
              idempotencyKey: idemKey,
              snapshotDigest: incomingDigest,
              objectiveId: args.objectiveId as Id<'learnObjectives'>,
              workState: 'unstarted',
              originalActivityPinId: null,
              originalSubmissionPinId: null,
            })
            pushPlannerState()
            return { ok: true, enabled: true, idempotentReplay: false, decisionKey, snapshotDigest: incomingDigest, workState: 'unstarted' }
          }
          if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
            const row = decisionsStore.find(d => d.decisionKey === String(args.decisionKey))
            if (!row) return { ok: false, enabled: true, reason: 'decision_not_found' }
            if (args.targetWorkState === 'admitted') {
              row.workState = 'admitted'
              row.originalActivityPinId = String(args.originalActivityPinId)
            }
            pushPlannerState()
            return {
              ok: true,
              enabled: true,
              decisionKey: row.decisionKey,
              workState: row.workState,
              originalActivityPinId: row.originalActivityPinId,
              originalSubmissionPinId: row.originalSubmissionPinId,
            }
          }
          if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
            exposuresStore.push({
              exposureKey: String(args.exposureKey),
              assignmentKey: String(args.assignmentKey),
              ...(args.decisionKey ? { decisionKey: String(args.decisionKey) } : {}),
              exposureStatus: String(args.exposureStatus),
            })
            pushPlannerState()
            return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
          }
          return { ok: true }
        }),
        action: vi.fn(async () => null),
      }

      const todayResult = ref<Record<string, unknown>>({
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_unstarted_A',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 1, blueprintRecordRevision: 1 },
        objective: { id: SHARED_OBJ, title: 'Shared Objective Unstarted A' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_A, revision: 1, phase: 'test_open', submissionId: null },
        },
      })
      const todayCandidate = ref<Record<string, unknown>>({
        learningVoidId: VOID_ID,
        studySessionId: 'sess_unstarted_A',
        assessmentOpportunityId: OPP_A,
        objectiveTitle: 'Shared Objective Unstarted A',
        reason: 'today',
      })

      const bridge = createLearnM4PhaseFTodayBridge({
        result: todayResult as never,
        candidate: todayCandidate as never,
        allowed: true,
        checkingAccess: false,
        hasBlockingCanvasCheck: false,
        convexClient: convexClient as never,
      })

      // 1. At T1: Session A freezes pfd_unstarted_1 and remains unstarted (originalActivityPinId: null, zero admission!)
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(1)
        expect(decisionsStore[0]!.decisionKey).toBe('pfd_unstarted_1')
        expect(decisionsStore[0]!.workState).toBe('unstarted')
        expect(decisionsStore[0]!.originalActivityPinId).toBeNull()
      }, { timeout: 5_000, interval: 20 })
      expect(freezeCallCount).toBe(1)
      expect(exposuresStore).toHaveLength(0)

      // 2. Advance clock to T2 > T1: leave Session A BEFORE admission and switch to Session B on the EXACT SAME SHARED_OBJ with OPP_B.
      //    First verify that if bootstrapCandidates is temporarily empty (no evidenceDigest), Session B NEVER binds Session A's unstarted row!
      currentNowMs = BASE_NOW_MS + 60_000
      suppressBootstrapCandidates = true
      pushPlannerState()
      todayResult.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_unstarted_B',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 2, blueprintRecordRevision: 1 },
        objective: { id: SHARED_OBJ, title: 'Shared Objective Unstarted B' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_B, revision: 1, phase: 'test_open', submissionId: null },
        },
      }
      todayCandidate.value = {
        learningVoidId: VOID_ID,
        studySessionId: 'sess_unstarted_B',
        assessmentOpportunityId: OPP_B,
        objectiveTitle: 'Shared Objective Unstarted B',
        reason: 'today',
      }
      await flushPromises()
      await nextTick()
      await flushPromises()
      expect(decisionsStore[0]!.workState).toBe('unstarted')
      expect(decisionsStore[0]!.originalActivityPinId).toBeNull()

      // Now deliver T2 bootstrapCandidates: Session B MUST issue its own scoped freeze (pfd_unstarted_2),
      // admit OPP_B strictly on pfd_unstarted_2, record exposure strictly on pfd_unstarted_2, and leave pfd_unstarted_1 UNTOUCHED!
      suppressBootstrapCandidates = false
      pushPlannerState()

      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(2)
        expect(decisionsStore[1]!.decisionKey).toBe('pfd_unstarted_2')
        expect(decisionsStore[1]!.workState).toBe('admitted')
        expect(decisionsStore[1]!.originalActivityPinId).toBe(OPP_B)
        expect(exposuresStore).toHaveLength(1)
      }, { timeout: 5_000, interval: 20 })

      expect(freezeCallCount).toBe(2)
      expect(decisionsStore[0]).toMatchObject({
        decisionKey: 'pfd_unstarted_1',
        workState: 'unstarted',
        originalActivityPinId: null,
      })
      expect(exposuresStore[0]!.decisionKey).toBe('pfd_unstarted_2')

      // 3. Advance clock to T3 > T2 (producing a strictly DIFFERENT bootstrap snapshotDigest than T1!)
      //    and return to Session A after OPP_A is granted delivery.
      //    Bridge MUST recover pfd_unstarted_1 from authoritative decision.idempotencyKey WITHOUT calling
      //    freezeNextMoveDecision a 3rd time (which would throw strict snapshotDigest mismatch!),
      //    and admit OPP_A strictly onto pfd_unstarted_1 while pfd_unstarted_2 stays bound to OPP_B!
      currentNowMs = BASE_NOW_MS + 120_000
      deliveredOpps.add(OPP_A)
      pushPlannerState()
      todayResult.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_unstarted_A',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 3, blueprintRecordRevision: 1 },
        objective: { id: SHARED_OBJ, title: 'Shared Objective Unstarted A' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_A, revision: 1, phase: 'test_open', submissionId: null },
        },
      }
      todayCandidate.value = {
        learningVoidId: VOID_ID,
        studySessionId: 'sess_unstarted_A',
        assessmentOpportunityId: OPP_A,
        objectiveTitle: 'Shared Objective Unstarted A',
        reason: 'today',
      }

      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(2)
        expect(decisionsStore[0]!.workState).toBe('admitted')
        expect(decisionsStore[0]!.originalActivityPinId).toBe(OPP_A)
        expect(exposuresStore).toHaveLength(2)
      }, { timeout: 5_000, interval: 20 })

      // Strictly ZERO extra freezeNextMoveDecision calls on returning to Session A across advancing capturedAtMs!
      expect(freezeCallCount).toBe(2)
      expect(decisionsStore[1]).toMatchObject({
        decisionKey: 'pfd_unstarted_2',
        workState: 'admitted',
        originalActivityPinId: OPP_B,
      })
      expect(exposuresStore[1]!.decisionKey).toBe('pfd_unstarted_1')

      bridge.dispose()
    }, 30_000)

    it('Fix Cycle 1 P2 #1 regression: scopes delivery suppression strictly to selected assignment/decision/objective so unrelated withdrawn Objective 2 never misclassifies clean Objective 1 as suppressed', async () => {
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

      const { createLearnM4PhaseFTodayBridge } = await import('~/lib/learn-m4-phase-f-today-bridge')

      const OBJ_CLEAN = 'obj_scope_clean_1' as Id<'learnObjectives'>
      const OBJ_WITHDRAWN = 'obj_scope_withdrawn_2' as Id<'learnObjectives'>
      const MS_CLEAN = 'ms_scope_clean_1' as Id<'learnMilestones'>
      const MS_WITHDRAWN = 'ms_scope_withdrawn_2' as Id<'learnMilestones'>
      const OPP_CLEAN = 'opp_scope_clean_1'
      const OPP_WITHDRAWN = 'opp_scope_withdrawn_2'

      const bootClean = buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: OBJ_CLEAN,
        milestoneId: MS_CLEAN,
        evidenceDigestHex: '3'.repeat(64),
      })
      const bootWithdrawn = {
        objectiveId: OBJ_WITHDRAWN,
        milestoneId: MS_WITHDRAWN,
        milestoneRevisionId: `mrev:${REV_ID}:${MS_WITHDRAWN}`,
        preregistrationId: `prereg:${REV_ID}`,
        sourceCanonicalUrls: [] as string[],
        sourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
        evidenceDigest: '4'.repeat(64),
        availability: 'source_withdrawn_suppressed' as const,
        snapshot: null,
        snapshotJson: null,
      }

      let cleanWorkState: 'unstarted' | 'admitted' | 'submitted' = 'unstarted'
      const exposuresRecorded: Array<{ exposureKey: string, assignmentKey: string, decisionKey?: string, exposureStatus: string, deliveredMove: string | null }> = []
      const plannerListeners: Array<(payload: unknown) => void> = []

      const pushPlannerState = () => {
        const snapshot = {
          enabled: true,
          capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
          policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
          analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          // Void-wide flag is TRUE strictly because UNRELATED OBJ_WITHDRAWN has a withdrawn source!
          withdrawnSourceDetected: true,
          awardsMastery: false,
          evaluatedAtMs: BASE_NOW_MS,
          decisions: [
            {
              decisionId: 'dec_clean_1',
              decisionKey: 'pfd_clean_1',
              objectiveId: OBJ_CLEAN,
              policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
              snapshotDigest: 'c'.repeat(64),
              workState: cleanWorkState,
              plannedMove: 'held_out_transfer_check',
              reasonCode: 'independent_ready',
              availability: 'available',
              decision: null,
              pointOfUse: null,
              replay: null,
              originalActivityPinId: cleanWorkState === 'unstarted' ? null : OPP_CLEAN,
              originalSubmissionPinId: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS,
              updatedAt: BASE_NOW_MS,
            },
            {
              decisionId: 'dec_withdrawn_2',
              decisionKey: 'pfd_off_2',
              objectiveId: OBJ_WITHDRAWN,
              policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
              snapshotDigest: 'd'.repeat(64),
              workState: 'unstarted',
              plannedMove: null,
              reasonCode: 'source_withdrawn_suppressed',
              availability: 'source_withdrawn_suppressed',
              decision: null,
              pointOfUse: null,
              replay: null,
              originalActivityPinId: null,
              originalSubmissionPinId: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS,
              updatedAt: BASE_NOW_MS,
            },
          ],
          milestoneAssignments: [
            {
              assignmentId: 'assign_clean_1',
              assignmentKey: 'mseq_clean_1',
              milestoneId: MS_CLEAN,
              milestoneRevisionId: bootClean.milestoneRevisionId,
              measurementObjectiveId: OBJ_CLEAN,
              analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
              arm: 'adaptive',
              rootAssignmentKey: 'mseq_clean_1',
              availability: 'available',
              assignment: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS,
              updatedAt: BASE_NOW_MS,
            },
            {
              assignmentId: 'assign_withdrawn_2',
              assignmentKey: 'mseq_off_2',
              milestoneId: MS_WITHDRAWN,
              milestoneRevisionId: bootWithdrawn.milestoneRevisionId,
              measurementObjectiveId: OBJ_WITHDRAWN,
              analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
              arm: 'adaptive',
              rootAssignmentKey: 'mseq_off_2',
              availability: 'source_withdrawn_suppressed',
              assignment: null,
              awardsMastery: false,
              revision: 1,
              createdAt: BASE_NOW_MS,
              updatedAt: BASE_NOW_MS,
            },
          ],
          deliveredExposures: [],
          bootstrapCandidates: [bootClean, bootWithdrawn],
        }
        for (const listener of plannerListeners) listener(snapshot)
      }

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState())
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          if (getFunctionName(refFn) === 'learnV2Assessments:getAssessment') {
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: args.assessmentOpportunityId,
              deliveryGrantId: GRANT_ID,
              responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
            return { ok: true, enabled: true, decisionKey: 'pfd_clean_1', workState: cleanWorkState }
          }
          if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
            cleanWorkState = 'admitted'
            pushPlannerState()
            return { ok: true, enabled: true, decisionKey: 'pfd_clean_1', workState: 'admitted', originalActivityPinId: OPP_CLEAN }
          }
          if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
            exposuresRecorded.push({
              exposureKey: String(args.exposureKey),
              assignmentKey: String(args.assignmentKey),
              ...(args.decisionKey ? { decisionKey: String(args.decisionKey) } : {}),
              exposureStatus: String(args.exposureStatus),
              deliveredMove: args.deliveredMove === null ? null : String(args.deliveredMove),
            })
            return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
          }
          return { ok: true, enabled: true }
        }),
        action: vi.fn(async () => null),
      }

      const todayResult = ref<Record<string, unknown>>({
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_clean_1',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 1, blueprintRecordRevision: 1 },
        objective: { id: OBJ_CLEAN, title: 'Clean Objective 1' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_CLEAN, revision: 1, phase: 'test_open', submissionId: null },
        },
      })
      const todayCandidate = ref<Record<string, unknown>>({
        learningVoidId: VOID_ID,
        studySessionId: 'sess_clean_1',
        assessmentOpportunityId: OPP_CLEAN,
        objectiveTitle: 'Clean Objective 1',
        reason: 'today',
      })

      const bridge = createLearnM4PhaseFTodayBridge({
        result: todayResult as never,
        candidate: todayCandidate as never,
        allowed: true,
        checkingAccess: false,
        hasBlockingCanvasCheck: false,
        convexClient: convexClient as never,
      })

      // 1. Clean Objective 1 MUST record 'delivered' (NOT 'withdrawn_suppressed') despite void-wide withdrawnSourceDetected === true!
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(exposuresRecorded).toHaveLength(1)
      }, { timeout: 5_000, interval: 20 })
      expect(exposuresRecorded[0]).toMatchObject({
        assignmentKey: 'mseq_clean_1',
        decisionKey: 'pfd_clean_1',
        exposureStatus: 'delivered',
        deliveredMove: 'held_out_transfer_check',
      })

      // 2. Withdrawn Objective 2 MUST still record 'withdrawn_suppressed' with deliveredMove: null!
      todayResult.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_withdrawn_2',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 2, blueprintRecordRevision: 1 },
        objective: { id: OBJ_WITHDRAWN, title: 'Withdrawn Objective 2' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_WITHDRAWN, revision: 1, phase: 'test_open', submissionId: null },
        },
      }
      todayCandidate.value = {
        learningVoidId: VOID_ID,
        studySessionId: 'sess_withdrawn_2',
        assessmentOpportunityId: OPP_WITHDRAWN,
        objectiveTitle: 'Withdrawn Objective 2',
        reason: 'today',
      }
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(exposuresRecorded).toHaveLength(2)
      }, { timeout: 5_000, interval: 20 })
      expect(exposuresRecorded[1]).toMatchObject({
        assignmentKey: 'mseq_off_2',
        exposureStatus: 'withdrawn_suppressed',
        deliveredMove: null,
      })

      bridge.dispose()
    }, 30_000)

    it('Fix Cycle 1 P2 #3 regression: second objective in an already-assigned milestone reuses the existing immutable milestone assignment by milestoneRevisionId without triggering conflicting reassignment', async () => {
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

      const { createLearnM4PhaseFTodayBridge } = await import('~/lib/learn-m4-phase-f-today-bridge')

      const SHARED_MS = 'ms_shared_two_obj' as Id<'learnMilestones'>
      const OBJ_1 = 'obj_shared_ms_1' as Id<'learnObjectives'>
      const OBJ_2 = 'obj_shared_ms_2' as Id<'learnObjectives'>
      const OPP_1 = 'opp_shared_ms_1'
      const OPP_2 = 'opp_shared_ms_2'

      const boot1 = buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: OBJ_1,
        milestoneId: SHARED_MS,
        evidenceDigestHex: '5'.repeat(64),
      })
      const boot2 = buildValidPhaseFBootstrapCandidate({
        blueprintRevisionId: REV_ID,
        objectiveId: OBJ_2,
        milestoneId: SHARED_MS,
        evidenceDigestHex: '6'.repeat(64),
      })
      expect(boot1.milestoneRevisionId).toBe(boot2.milestoneRevisionId)

      let storedAssignment: { assignmentKey: string, milestoneId: Id<'learnMilestones'>, milestoneRevisionId: string, measurementObjectiveId: Id<'learnObjectives'> } | null = null
      const decisionsStore: Array<{ decisionKey: string, objectiveId: Id<'learnObjectives'>, workState: 'unstarted' | 'admitted' | 'submitted', originalActivityPinId: string | null }> = []
      const exposuresRecorded: Array<{ assignmentKey: string, decisionKey?: string, exposureStatus: string }> = []
      const assignCalls: Array<Record<string, unknown>> = []
      const plannerListeners: Array<(payload: unknown) => void> = []

      const pushPlannerState = () => {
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
          decisions: decisionsStore.map((d, idx) => ({
            decisionId: `dec_ms_${idx}`,
            decisionKey: d.decisionKey,
            objectiveId: d.objectiveId,
            policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
            snapshotDigest: 'c'.repeat(64),
            workState: d.workState,
            plannedMove: 'held_out_transfer_check',
            reasonCode: 'independent_ready',
            availability: 'available',
            decision: null,
            pointOfUse: null,
            replay: null,
            originalActivityPinId: d.originalActivityPinId,
            originalSubmissionPinId: null,
            awardsMastery: false,
            revision: 1,
            createdAt: BASE_NOW_MS + idx * 1_000,
            updatedAt: BASE_NOW_MS + idx * 1_000,
          })),
          milestoneAssignments: storedAssignment
            ? [{
                assignmentId: 'assign_shared_ms_1',
                assignmentKey: storedAssignment.assignmentKey,
                milestoneId: storedAssignment.milestoneId,
                milestoneRevisionId: storedAssignment.milestoneRevisionId,
                measurementObjectiveId: storedAssignment.measurementObjectiveId,
                analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
                arm: 'adaptive',
                rootAssignmentKey: storedAssignment.assignmentKey,
                availability: 'available',
                assignment: null,
                awardsMastery: false,
                revision: 1,
                createdAt: BASE_NOW_MS,
                updatedAt: BASE_NOW_MS,
              }]
            : [],
          deliveredExposures: [],
          bootstrapCandidates: [boot1, boot2],
        }
        for (const listener of plannerListeners) listener(snapshot)
      }

      const convexClient = {
        onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
          if (getFunctionName(refFn) === 'learnM4PhaseFPlanner:getPhaseFPlannerState') {
            plannerListeners.push(onNext)
            queueMicrotask(() => pushPlannerState())
          }
          return vi.fn()
        }),
        query: vi.fn(async (refFn: FunctionReference<'query'>, args: Record<string, unknown>) => {
          if (getFunctionName(refFn) === 'learnV2Assessments:getAssessment') {
            return {
              status: 'delivered',
              version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
              assessmentOpportunityId: args.assessmentOpportunityId,
              deliveryGrantId: GRANT_ID,
              responseSpec: { kind: 'numeric', version: 'response.v1', unit: 'ms' },
            }
          }
          return null
        }),
        mutation: vi.fn(async (refFn: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
          const name = getFunctionName(refFn)
          if (name === 'learnM4PhaseFPlanner:assignMilestoneSequencing') {
            assignCalls.push(args)
            if (storedAssignment && storedAssignment.measurementObjectiveId !== args.measurementObjectiveId) {
              throw new Error('Milestone sequencing assignment is immutable for this (blueprintRevisionId, milestoneId, analysisVersion)')
            }
            storedAssignment = {
              assignmentKey: 'mseq_shared_ms_1',
              milestoneId: args.milestoneId as Id<'learnMilestones'>,
              milestoneRevisionId: String(args.milestoneRevisionId),
              measurementObjectiveId: args.measurementObjectiveId as Id<'learnObjectives'>,
            }
            pushPlannerState()
            return { ok: true, enabled: true, assignmentKey: 'mseq_shared_ms_1', milestoneRevisionId: storedAssignment.milestoneRevisionId, arm: 'adaptive' }
          }
          if (name === 'learnM4PhaseFPlanner:freezeNextMoveDecision') {
            const decisionKey = `pfd_ms_${decisionsStore.length + 1}`
            decisionsStore.push({
              decisionKey,
              objectiveId: args.objectiveId as Id<'learnObjectives'>,
              workState: 'unstarted',
              originalActivityPinId: null,
            })
            pushPlannerState()
            return { ok: true, enabled: true, decisionKey, workState: 'unstarted' }
          }
          if (name === 'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision') {
            const row = decisionsStore.find(d => d.decisionKey === String(args.decisionKey))!
            row.workState = 'admitted'
            row.originalActivityPinId = String(args.originalActivityPinId)
            pushPlannerState()
            return { ok: true, enabled: true, decisionKey: row.decisionKey, workState: 'admitted', originalActivityPinId: row.originalActivityPinId }
          }
          if (name === 'learnM4PhaseFPlanner:recordDeliveredExposure') {
            exposuresRecorded.push({
              assignmentKey: String(args.assignmentKey),
              ...(args.decisionKey ? { decisionKey: String(args.decisionKey) } : {}),
              exposureStatus: String(args.exposureStatus),
            })
            return { ok: true, enabled: true, exposureKey: args.exposureKey, exposureStatus: args.exposureStatus }
          }
          return { ok: true, enabled: true }
        }),
        action: vi.fn(async () => null),
      }

      const todayResult = ref<Record<string, unknown>>({
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_ms_obj_1',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 1, blueprintRecordRevision: 1 },
        objective: { id: OBJ_1, title: 'Milestone Objective 1' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_1, revision: 1, phase: 'test_open', submissionId: null },
        },
      })
      const todayCandidate = ref<Record<string, unknown>>({
        learningVoidId: VOID_ID,
        studySessionId: 'sess_ms_obj_1',
        assessmentOpportunityId: OPP_1,
        objectiveTitle: 'Milestone Objective 1',
        reason: 'today',
      })

      const bridge = createLearnM4PhaseFTodayBridge({
        result: todayResult as never,
        candidate: todayCandidate as never,
        allowed: true,
        checkingAccess: false,
        hasBlockingCanvasCheck: false,
        convexClient: convexClient as never,
      })

      // 1. Objective 1 assigns SHARED_MS (nominating OBJ_1) and delivers cleanly
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(assignCalls).toHaveLength(1)
        expect(exposuresRecorded).toHaveLength(1)
      }, { timeout: 5_000, interval: 20 })
      expect(storedAssignment?.measurementObjectiveId).toBe(OBJ_1)

      // 2. Switch Today to Objective 2 in the EXACT SAME milestone (SHARED_MS)!
      todayResult.value = {
        status: 'ready',
        learningVoidId: VOID_ID,
        sessionId: 'sess_ms_obj_2',
        sessionRevision: 1,
        plan: { blueprintRevisionId: REV_ID, recordRevision: 2, blueprintRecordRevision: 1 },
        objective: { id: OBJ_2, title: 'Milestone Objective 2' },
        assessment: {
          kind: 'check',
          state: { status: 'available', assessmentOpportunityId: OPP_2, revision: 1, phase: 'test_open', submissionId: null },
        },
      }
      todayCandidate.value = {
        learningVoidId: VOID_ID,
        studySessionId: 'sess_ms_obj_2',
        assessmentOpportunityId: OPP_2,
        objectiveTitle: 'Milestone Objective 2',
        reason: 'today',
      }

      // Objective 2 MUST reuse existing milestone assignment (ZERO conflicting assignMilestoneSequencing calls!),
      // preserve nominated measurementObjectiveId === OBJ_1, freeze pfd_ms_2, and record exposure against mseq_shared_ms_1!
      await vi.waitFor(async () => {
        await flushPromises()
        await nextTick()
        expect(decisionsStore).toHaveLength(2)
        expect(exposuresRecorded).toHaveLength(2)
      }, { timeout: 5_000, interval: 20 })

      expect(assignCalls).toHaveLength(1)
      expect(storedAssignment?.measurementObjectiveId).toBe(OBJ_1)
      expect(exposuresRecorded[1]).toEqual({
        assignmentKey: 'mseq_shared_ms_1',
        decisionKey: 'pfd_ms_2',
        exposureStatus: 'delivered',
      })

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

    it('P1-C paired regression: wipes hydrated Studio/drill card and disables retry immediately on BOTH source_withdrawn_suppressed AND standard20_isolation_suppressed even with unchanged subscription', async () => {
      hoistedFlags.multimodalStudioBackend = true
      expect(M4_STUDIO_DEFINITIVE_REFUSAL_REASONS).toContain('source_withdrawn_suppressed')
      expect(M4_STUDIO_DEFINITIVE_REFUSAL_REASONS).toContain('standard20_isolation_suppressed')
      expect(isM4StudioDefinitiveRefusalReason('source_withdrawn_suppressed')).toBe(true)
      expect(isM4StudioDefinitiveRefusalReason('standard20_isolation_suppressed')).toBe(true)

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

      const { CONVEX_INJECTION_KEY: FreshConvexKey } = await import('@convex-vue/core')
      const VoidPage = (await import('~/pages/app/learn/[learningVoidId]/index.vue')).default
      const { useLearnM4MultimodalStudioLive } = await import('~/composables/useLearnM4MultimodalStudioLive')

      for (const refusalReason of ['source_withdrawn_suppressed', 'standard20_isolation_suppressed'] as const) {
        // 1. Direct live composable proof with UNCHANGED subscription snapshot
        const listeners: Array<(payload: unknown) => void> = []
        const live = useLearnM4MultimodalStudioLive({
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          allowed: true,
          checkingAccess: false,
          initialMode: 'drill',
          convexClient: {
            onUpdate: (_refFn, _args, onNext) => {
              listeners.push(onNext as (payload: unknown) => void)
              return () => {}
            },
            mutation: async () => ({ ok: false, enabled: true, reason: refusalReason }),
          },
        })
        // Push initial clean snapshot ONCE and NEVER push another subscription update!
        listeners[0]!(buildLiveStudioSnapshot())
        await nextTick()
        expect(live.studio.lifecycle.value).toBe('ready')
        live.studio.revealDrillCard()
        expect(live.studio.cardRevealed.value).toBe(true)
        expect(live.studio.activeDrillItem.value?.explanation).toContain('Multiply prior odds')

        await live.studio.rateDrillCard('good')
        await flushHostAsync(2)

        // Hydrated Studio/drill content & revealed explanation MUST be wiped IMMEDIATELY with retry disabled!
        expect(live.studio.lifecycle.value).toBe('disabled')
        expect(live.studio.projectedDrillDeck.value).toBeNull()
        expect(live.studio.activeDrillItem.value).toBeNull()
        expect(live.studio.cardRevealed.value).toBe(false)
        expect(live.studio.drillRatingRetryable.value).toBe(false)
        expect(live.studio.drillRatingError.value).toBeNull()
        expect(live.lastMutationReason.value).toBe(refusalReason)
        expect(live.liveState.value).toBeNull()

        // 2. Real Void page host proof with UNCHANGED subscription snapshot
        routeState.query = { section: 'overview' }
        const convexClient = {
          onUpdate: vi.fn((refFn: FunctionReference<'query'>, _args: Record<string, unknown>, onNext: (val: unknown) => void) => {
            if (getFunctionName(refFn) === 'learnM4MultimodalStudio:getMultimodalStudioState') {
              queueMicrotask(() => onNext(buildLiveStudioSnapshot()))
            }
            return vi.fn()
          }),
          mutation: vi.fn(async () => ({ ok: false, enabled: true, reason: refusalReason })),
        }
        const Host = defineComponent({
          setup() {
            provide(FreshConvexKey, convexClient as never)
            return () => h(VoidPage)
          },
        })
        const wrapper = await mountSuspended(Host, { attachTo: document.body })
        await vi.waitFor(async () => {
          await flushPromises()
          await nextTick()
          expect(wrapper.get('[data-testid="learn-v2-open-multimodal-studio"]').attributes('disabled')).toBeUndefined()
        }, { timeout: 5_000, interval: 20 })

        await wrapper.get('[data-testid="learn-v2-open-multimodal-studio"]').trigger('click')
        await vi.waitFor(async () => {
          await flushPromises()
          await nextTick()
          expect(wrapper.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(true)
        }, { timeout: 5_000, interval: 20 })

        await wrapper.get('[data-testid="multimodal-mode-drill"]').trigger('click')
        await flushHostAsync(2)
        await wrapper.get('[data-testid="multimodal-drill-reveal"]').trigger('click')
        expect(wrapper.text()).toContain('Multiply prior odds')
        await wrapper.get('[data-testid="multimodal-drill-rate-good"]').trigger('click')
        await vi.waitFor(async () => {
          await flushPromises()
          await nextTick()
          expect(wrapper.find('[data-testid="learn-v2-void-m4-studio-host"]').exists()).toBe(false)
          expect(wrapper.find('[data-testid="learn-v2-m4-void-shelf"]').exists()).toBe(true)
        }, { timeout: 5_000, interval: 20 })

        expect(wrapper.text()).not.toContain('Multiply prior odds')
        const studioBtn = wrapper.get('[data-testid="learn-v2-open-multimodal-studio"]')
        expect(studioBtn.attributes('disabled')).toBeDefined()
        expect(studioBtn.attributes('aria-disabled')).toBe('true')
        wrapper.unmount()
      }
    }, 30_000)

    it('P1-D capacity-limited drill session regression: preserves [A, B] membership across 300s SM-2 queue rotation [A, B] -> [B, C] under BOTH subscription-before-resolve and resolve-before-subscription orderings, adopts [B, C] on restart, and drops withdrawn B fail-closed', async () => {
      hoistedFlags.multimodalStudioBackend = true
      vi.resetModules()
      const { useLearnM4MultimodalStudioLive } = await import('~/composables/useLearnM4MultimodalStudioLive')

      type DrillSpec = {
        readonly cardId: string
        readonly conceptId: string
        readonly conceptLabel: string
        readonly prompt: string
        readonly explanation: string
        readonly dueAtMs: number
        readonly stabilityDays: number
        readonly easeFactor: number
        readonly repetitions: number
        readonly intervalDays: number
      }

      const baseSpecs = (): { cardA: DrillSpec, cardB: DrillSpec, cardC: DrillSpec } => ({
        cardA: {
          cardId: 'drill-cap-a',
          conceptId: 'cap-concept-a',
          conceptLabel: 'Capacity Concept A',
          prompt: 'Explain conservation of probability mass across partitions.',
          explanation: 'Disjoint exhaustive events sum to unity.',
          dueAtMs: BASE_NOW_MS - 30_000,
          stabilityDays: 1,
          easeFactor: 2.5,
          repetitions: 1,
          intervalDays: 1,
        },
        cardB: {
          cardId: 'drill-cap-b',
          conceptId: 'cap-concept-b',
          conceptLabel: 'Capacity Concept B',
          prompt: 'Explain conditional independence under a shared parent.',
          explanation: 'Conditioning on the common cause factorizes joint likelihoods.',
          dueAtMs: BASE_NOW_MS - 20_000,
          stabilityDays: 1,
          easeFactor: 2.5,
          repetitions: 1,
          intervalDays: 1,
        },
        cardC: {
          cardId: 'drill-cap-c',
          conceptId: 'cap-concept-c',
          conceptLabel: 'Capacity Concept C',
          prompt: 'Explain why posterior odds scale linearly with likelihood ratios.',
          explanation: 'Multiplying prior odds by the likelihood ratio yields posterior odds.',
          dueAtMs: BASE_NOW_MS - 10_000,
          stabilityDays: 1,
          easeFactor: 2.5,
          repetitions: 1,
          intervalDays: 1,
        },
      })

      const applyGoodSm2 = (spec: DrillSpec, nowMs: number): DrillSpec => {
        const res = computeMaintenanceDrillNextReview({
          quality: 4,
          repetitions: spec.repetitions,
          intervalDays: spec.intervalDays,
          easeFactor: spec.easeFactor,
          reviewedAtMs: nowMs,
          masteryRung: 'retained',
        })
        return {
          ...spec,
          dueAtMs: res.nextDueAtMs,
          stabilityDays: res.stabilityDays,
          easeFactor: res.easeFactor,
          repetitions: res.repetitions,
          intervalDays: res.intervalDays,
        }
      }

      const buildCapacitySnapshot = (specs: readonly DrillSpec[], nowMs: number, withdrawnCardIds: ReadonlySet<string> = new Set()) => {
        const base = buildLiveStudioSnapshot()
        const rawCards = specs.map(spec => ({
          contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
          mode: 'maintenance_drill' as const,
          cardId: spec.cardId,
          conceptId: spec.conceptId,
          masteryRung: 'retained',
          evidenceAvailability: withdrawnCardIds.has(spec.cardId) ? ('source_withdrawn_suppressed' as const) : ('available' as const),
          ...(withdrawnCardIds.has(spec.cardId) ? { isWithdrawn: true } : {}),
          prompt: spec.prompt,
          estimatedSeconds: 120,
          dueAtMs: spec.dueAtMs,
          stabilityDays: spec.stabilityDays,
          easeFactor: spec.easeFactor,
          repetitions: spec.repetitions,
          intervalDays: spec.intervalDays,
          provenanceTier: 'T0' as const,
          rightsDependent: true,
          sourceDependencies: [{ canonicalUrl: SOURCE_URL, license: 'CC-BY-4.0', attribution: 'OpenStax Intro Stats 2e' }],
          awardsMastery: false as const,
        }))
        const specById = new Map(specs.map(s => [s.cardId, s]))
        const queue = selectMaintenanceDrillQueue(rawCards, { nowMs, withdrawnCanonicalUrls: [] })
        const selectedItems = queue.selectedCards.map(card => ({
          card,
          objectiveId: OBJ_ID,
          conceptLabel: specById.get(card.cardId)!.conceptLabel,
          explanation: specById.get(card.cardId)!.explanation,
        }))
        const eligibleItems = rawCards
          .filter(c => !withdrawnCardIds.has(c.cardId))
          .map(raw => ({
            card: projectPublicMaintenanceDrillCard(raw, { nowMs, withdrawnCanonicalUrls: [] }),
            objectiveId: OBJ_ID,
            conceptLabel: specById.get(raw.cardId)!.conceptLabel,
            explanation: specById.get(raw.cardId)!.explanation,
          }))
          .filter(item => item.card.availability === 'available' && item.card.prompt !== null)
        return {
          ...base,
          evaluatedAtMs: nowMs,
          withdrawnSourceDetected: withdrawnCardIds.size > 0,
          maintenanceDrillQueue: queue,
          maintenanceDrillItems: selectedItems,
          eligibleMaintenanceDrillItems: eligibleItems,
        }
      }

      // ---- Ordering 1: subscription refresh [B, C] arrives BEFORE rating mutation resolves ----
      {
        const { cardA, cardB, cardC } = baseSpecs()
        const cardARated = applyGoodSm2(cardA, BASE_NOW_MS + 1_000)
        const cardBRated = applyGoodSm2(cardB, BASE_NOW_MS + 2_000)
        const listeners: Array<(payload: unknown) => void> = []
        const resolvers: Array<(val: unknown) => void> = []

        const live = useLearnM4MultimodalStudioLive({
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          allowed: true,
          checkingAccess: false,
          initialMode: 'drill',
          convexClient: {
            onUpdate: (_refFn, _args, onNext) => {
              listeners.push(onNext as (payload: unknown) => void)
              return () => {}
            },
            mutation: () => new Promise(resolve => resolvers.push(resolve)),
          },
        })

        const initialSnap = buildCapacitySnapshot([cardA, cardB, cardC], BASE_NOW_MS)
        expect(initialSnap.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b'])
        expect(initialSnap.eligibleMaintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b', 'drill-cap-c'])
        listeners[0]!(initialSnap)
        await nextTick()
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b'])

        // Rate A; push server queue rotation [B, C] BEFORE mutation promise resolves!
        live.studio.revealDrillCard()
        const rateAPromise = live.studio.rateDrillCard('good')
        expect(live.studio.drillSubmitting.value).toBe(true)

        const rotatedAfterASnap = buildCapacitySnapshot([cardARated, cardB, cardC], BASE_NOW_MS + 1_000)
        expect(rotatedAfterASnap.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-cap-b', 'drill-cap-c'])
        listeners[0]!(rotatedAfterASnap)
        await nextTick()

        // Active membership [A, B] AND pending confirmation MUST remain intact!
        expect(live.studio.drillSubmitting.value).toBe(true)
        expect(live.studio.cardIndex.value).toBe(0)
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b'])

        // Resolve rating A -> advances cleanly to B with A confirmed in ratedCards!
        resolvers[0]!({ ok: true, enabled: true, awardsMastery: false })
        await rateAPromise
        await nextTick()
        expect(live.studio.cardIndex.value).toBe(1)
        expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-cap-b')
        expect(live.studio.ratedCards.value['drill-cap-a']?.rating).toBe('good')

        // Rate B -> completes [A, B] cleanly!
        live.studio.revealDrillCard()
        const rateBPromise = live.studio.rateDrillCard('good')
        listeners[0]!(buildCapacitySnapshot([cardARated, cardBRated, cardC], BASE_NOW_MS + 2_000))
        await nextTick()
        resolvers[1]!({ ok: true, enabled: true, awardsMastery: false })
        await rateBPromise
        await nextTick()
        expect(live.studio.drillComplete.value).toBe(true)
        expect(Object.keys(live.studio.ratedCards.value).sort()).toEqual(['drill-cap-a', 'drill-cap-b'])

        // Explicit restart adopts fresh server-selected queue cleanly (now featuring C!)
        live.studio.restartDrill()
        await nextTick()
        expect(live.studio.drillComplete.value).toBe(false)
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toContain('drill-cap-c')
      }

      // ---- Ordering 2: rating mutation resolves BEFORE subscription refresh [B, C] arrives + withdrawal negative control ----
      {
        const { cardA, cardB, cardC } = baseSpecs()
        const cardARated = applyGoodSm2(cardA, BASE_NOW_MS + 1_000)
        const cardBRated = applyGoodSm2(cardB, BASE_NOW_MS + 2_000)
        const listeners: Array<(payload: unknown) => void> = []

        const live = useLearnM4MultimodalStudioLive({
          learningVoidId: VOID_ID,
          blueprintRevisionId: REV_ID,
          allowed: true,
          checkingAccess: false,
          initialMode: 'drill',
          convexClient: {
            onUpdate: (_refFn, _args, onNext) => {
              listeners.push(onNext as (payload: unknown) => void)
              return () => {}
            },
            mutation: async () => ({ ok: true, enabled: true, awardsMastery: false }),
          },
        })

        listeners[0]!(buildCapacitySnapshot([cardA, cardB, cardC], BASE_NOW_MS))
        await nextTick()

        // Rate A -> resolves FIRST -> advances to cardIndex = 1 (B)
        live.studio.revealDrillCard()
        await live.studio.rateDrillCard('good')
        await nextTick()
        expect(live.studio.cardIndex.value).toBe(1)
        expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-cap-b')
        expect(live.studio.ratedCards.value['drill-cap-a']?.rating).toBe('good')

        // Subscription refresh [B, C] arrives AFTER mutation resolved -> MUST preserve [A, B], cardIndex=1, ratedCards[A]!
        const rotatedAfterASnap = buildCapacitySnapshot([cardARated, cardB, cardC], BASE_NOW_MS + 1_000)
        expect(rotatedAfterASnap.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['drill-cap-b', 'drill-cap-c'])
        listeners[0]!(rotatedAfterASnap)
        await nextTick()
        expect(live.studio.cardIndex.value).toBe(1)
        expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-cap-b')
        expect(live.studio.ratedCards.value['drill-cap-a']?.rating).toBe('good')
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b'])

        // Rate B -> completes cleanly!
        live.studio.revealDrillCard()
        await live.studio.rateDrillCard('good')
        await nextTick()
        expect(live.studio.drillComplete.value).toBe(true)
        expect(Object.keys(live.studio.ratedCards.value).sort()).toEqual(['drill-cap-a', 'drill-cap-b'])

        // Restart -> adopts fresh queue [C, A] (since C is overdue and A/B are rescheduled)
        listeners[0]!(buildCapacitySnapshot([cardARated, cardBRated, cardC], BASE_NOW_MS + 2_000))
        live.studio.restartDrill()
        await nextTick()
        expect(live.studio.projectedDrillDeck.value?.cards[0]?.card.cardId).toBe('drill-cap-c')

        // Negative control: start fresh [A, B] session, rate A, then genuinely WITHDRAW B -> B MUST be dropped immediately!
        listeners[0]!(buildCapacitySnapshot([cardA, cardB, cardC], BASE_NOW_MS + 3_000))
        live.studio.restartDrill()
        await nextTick()
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).toEqual(['drill-cap-a', 'drill-cap-b'])
        live.studio.revealDrillCard()
        await live.studio.rateDrillCard('good')
        await nextTick()
        expect(live.studio.activeDrillItem.value?.card.cardId).toBe('drill-cap-b')
        live.studio.revealDrillCard()
        expect(live.studio.cardRevealed.value).toBe(true)

        // Server withdraws B -> B MUST be dropped/wiped immediately fail-closed!
        listeners[0]!(buildCapacitySnapshot([cardARated, cardB, cardC], BASE_NOW_MS + 4_000, new Set(['drill-cap-b'])))
        await nextTick()
        expect(live.studio.projectedDrillDeck.value?.cards.map(c => c.card.cardId)).not.toContain('drill-cap-b')
        expect(live.studio.cardRevealed.value).toBe(false)
        expect(live.studio.activeDrillItem.value?.card.cardId).not.toBe('drill-cap-b')
      }
    }, 30_000)

    it('P2-Low RFC 3986 citation URL case preservation: lowercases scheme + host while preserving pathname (/Intro vs /intro) and search (?x=R vs ?x=r) case', () => {
      const deps = [
        { canonicalUrl: 'https://openstax.org/Intro?x=R', license: 'CC-BY-4.0', attribution: 'OpenStax Intro' },
      ] as const

      // Scheme + host case-insensitive match succeeds
      expect(resolveCitationNumbers(['HTTPS://OPENSTAX.ORG/Intro?x=R'], deps)).toEqual([1])
      // Pathname case mismatch MUST NOT match
      expect(resolveCitationNumbers(['https://openstax.org/intro?x=R'], deps)).toEqual([])
      // Search query case mismatch MUST NOT match
      expect(resolveCitationNumbers(['https://openstax.org/Intro?x=r'], deps)).toEqual([])

      // Slide guide citation validation also preserves pathname and query case
      const baseSlideGuide = {
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        guideId: 'guide-case-1',
        title: 'Case Preservation Guide',
        summary: 'Demonstrates RFC 3986 host lowercasing with path and query case preservation.',
        provenanceTier: 'T0' as const,
        rightsDependent: true,
        sourceDependencies: [...deps],
        awardsMastery: false as const,
        slides: [{
          slideId: 'slide-1',
          shortTitle: 'RFC 3986 Case',
          title: 'Preserving Path and Query Case',
          focalHeading: 'Canonical URL comparison',
          diagramItems: [{ id: 'item-1', label: 'Host', value: 'Case-insensitive' }],
          takeaways: ['Scheme and host lowercase while path and query remain exact.'],
          speakerNotes: 'Keep pathname and search query case intact during citation lookup.',
          fallbackText: 'Text fallback explaining RFC 3986 canonical URL case preservation.',
          citedSourceUrls: ['https://OPENSTAX.ORG/Intro?x=R'],
        }],
      }
      expect(projectSafeSlideGuide(baseSlideGuide, []).status).toBe('ready')
      expect(projectSafeSlideGuide({
        ...baseSlideGuide,
        slides: [{ ...baseSlideGuide.slides[0]!, citedSourceUrls: ['https://openstax.org/intro?x=R'] }],
      }, []).status).toBe('rejected')
      expect(projectSafeSlideGuide({
        ...baseSlideGuide,
        slides: [{ ...baseSlideGuide.slides[0]!, citedSourceUrls: ['https://openstax.org/Intro?x=r'] }],
      }, []).status).toBe('rejected')
    })
  })
})
