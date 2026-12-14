import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { flushPromises, mount } from '@vue/test-utils'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { nextTick, reactive, ref } from 'vue'
import EmptyKbProvenanceWorkspace from '~/components/learn/empty-kb-provenance/EmptyKbProvenanceWorkspace.vue'
import EmptyKbCreateEntry from '~/components/learn/empty-kb-provenance/EmptyKbCreateEntry.vue'
import { EMPTY_KB_ACCESS_WITHDRAWN_NOTICE } from '~/composables/useEmptyKbLiveWorkspace'
import {
  canAwardMasteryForWorkspace,
  canPromoteSourceToT0,
  isEmptyKbProvenanceEnabled,
  sanitizeExternalSourceUrl,
  validateRenderableT2Block,
  type T2TeachingBlock,
} from '~/utils/learn-empty-kb-provenance'
import {
  ensureOpaqueCandidateId,
  resolveCanonicalEmptyKbUploadMimeType,
  validateEmptyKbUploadFile,
} from '~/utils/learn-empty-kb-live-adapter'
import { HAS_PHASE_G_CAPABILITIES, LEARN_PHASE_G_CAPABILITIES } from '~~/shared/learn-phase-g-capabilities'
import { buildT2OrientationBlock } from '~~/shared/learn-phase-g-discovery'
import {
  EmptyKbCreateEntry as GatedEmptyKbCreateEntry,
  PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED,
} from '~/lib/learn-empty-kb-create-entry'
import { buildEmptyKbProvenanceDataset } from '../../fixtures/learn-empty-kb-provenance'

const FORBIDDEN_TEXT_PATTERNS = [
  /\b\d+\s*%/,
  /\brubric\b/i,
  /\banswer key\b/i,
  /\bgrading weight\b/i,
  /\bmastery score\b/i,
  /\breferenceSolution\b/,
  /\bscoringSpecPayload\b/,
]

const allowedCreate = ref(true)
const checkingCreate = ref(false)
const createFolders = ref<Array<{ _id: string, name: string }>>([{ _id: 'folder_1', name: 'Biology' }])
const createRoute = reactive({ path: '/app/learn/create', query: {} as Record<string, string | undefined> })

const convexCallLog: Array<{ kind: 'query' | 'mutation' | 'action', name: string, args: unknown }> = []
const workspaceQueryData = ref<unknown>(null)
const workspaceQueryError = ref<Error | null>(null)
const convexHandlers: Record<string, ReturnType<typeof vi.fn>> = {
  'learnPhaseGEmptyKb:createOrResumeFolderlessVoid': vi.fn(),
  'learnPhaseGEmptyKb:updateFolderlessVoidIntent': vi.fn(),
  'learnPhaseGEmptyKb:promoteDiscoveredSourceToT0': vi.fn(),
  'learnPhaseGEmptyKb:undoDiscoveredSourcePromotion': vi.fn(),
  'learnPhaseGEmptyKb:saveFolderlessReflection': vi.fn(),
  'learnPhaseGDiscoveryAction:discoverSources': vi.fn(),
  'folders:createFolder': vi.fn(),
  'documents:generateUploadUrl': vi.fn(),
  'documents:createDocument': vi.fn(),
}

function safeFnName(refObj: unknown): string {
  try {
    return getFunctionName(refObj as FunctionReference<'query' | 'mutation' | 'action'>)
  }
  catch {
    return String(refObj)
  }
}

mockNuxtImport('useFolders', () => () => ({ allFolders: createFolders }))
mockNuxtImport('useRoute', () => () => createRoute)
mockNuxtImport('useConvexQuery', () => (queryRef: unknown, args: unknown) => {
  const name = safeFnName(queryRef)
  convexCallLog.push({ kind: 'query', name, args })
  if (name === 'learnPhaseGEmptyKb:getFolderlessVoidWorkspace') {
    return { data: workspaceQueryData, pending: ref(false), error: workspaceQueryError }
  }
  return { data: ref(null), pending: ref(false), error: ref(null) }
})
mockNuxtImport('useConvexMutation', () => (mutationRef: unknown) => {
  const name = safeFnName(mutationRef)
  const error = ref<Error | null>(null)
  const isLoading = ref(false)
  return {
    error,
    isLoading,
    mutate: async (args: unknown) => {
      convexCallLog.push({ kind: 'mutation', name, args })
      const handler = convexHandlers[name]
      if (!handler) return undefined
      return await handler(args)
    },
  }
})
mockNuxtImport('useConvexAction', () => (actionRef: unknown) => {
  const name = safeFnName(actionRef)
  const error = ref<Error | null>(null)
  const isLoading = ref(false)
  return {
    error,
    isLoading,
    mutate: async (args: unknown) => {
      convexCallLog.push({ kind: 'action', name, args })
      const handler = convexHandlers[name]
      if (!handler) return undefined
      return await handler(args)
    },
  }
})
mockNuxtImport('useLearnV2Journey', () => () => ({
  allowed: allowedCreate,
  checkingAccess: checkingCreate,
  createMission: vi.fn(),
  saveOutcomeDraft: vi.fn(),
  mission: ref(null),
  busy: ref(false),
  error: ref(null),
  readFailure: ref(null),
  retryRead: vi.fn(),
}))

function mountWorkspace(
  state: Parameters<typeof buildEmptyKbProvenanceDataset>[0] = 'lesson',
  overrides: Record<string, unknown> = {},
) {
  const dataset = buildEmptyKbProvenanceDataset(state)
  return mount(EmptyKbProvenanceWorkspace, {
    props: {
      initialStage: dataset.initialStage,
      initialEntryMode: dataset.initialEntryMode,
      initialIntent: dataset.initialIntent,
      initialDiscoveryPhase: dataset.initialDiscoveryPhase,
      initialAutoOpenPaused: dataset.initialAutoOpenPaused,
      discoveryLanes: dataset.discoveryLanes,
      exploratoryBridge: dataset.exploratoryBridge,
      sources: dataset.sources,
      blocks: dataset.blocks,
      initialPromotedSourceIds: dataset.initialPromotedSourceIds,
      initialSourceTrayOpen: dataset.initialSourceTrayOpen,
      initialIntentEditorOpen: dataset.initialIntentEditorOpen,
      practice: dataset.practice,
      recovery: dataset.recovery,
      initialRecoveryScenario: dataset.initialRecoveryScenario,
      showDiscoveryPhaseToggle: dataset.showDiscoveryPhaseToggle,
      showRecoveryScenarioToggle: dataset.showRecoveryScenarioToggle,
      reducedMotion: false,
      ...overrides,
    },
  })
}

beforeEach(() => {
  convexCallLog.length = 0
  workspaceQueryData.value = null
  workspaceQueryError.value = null
  createFolders.value = [{ _id: 'folder_1', name: 'Biology' }]
  createRoute.query = {}
  for (const spy of Object.values(convexHandlers)) {
    spy.mockReset()
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Empty-KB Cold-Start & T0/T1/T2 Provenance Evidence Strip UI', () => {
  it('locks PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED to HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall', () => {
    const expected = HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall
    expect(PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED).toBe(expected)
    if (!expected) {
      expect(GatedEmptyKbCreateEntry).toBeNull()
    }
    else {
      expect(GatedEmptyKbCreateEntry).not.toBeNull()
    }
  })

  it('enables M1 Closed-Beta Phase G empty-KB entry on /app/learn/create when no folderId is selected and preserves folder-mode switching', async () => {
    expect(HAS_PHASE_G_CAPABILITIES).toBe(true)
    expect(isEmptyKbProvenanceEnabled()).toBe(true)
    createRoute.query = {}

    const CreatePage = await import('~/pages/app/learn/create.vue')
    const wrapper = await mountSuspended(CreatePage.default, {
      global: {
        stubs: {
          LearnV2OutcomeCanvas: { template: '<div data-testid="legacy-outcome-canvas" />' },
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="empty-kb-provenance-workspace"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="legacy-outcome-canvas"]').exists()).toBe(false)
    wrapper.unmount()

    createRoute.query = { folderId: 'folder_1' }
    const folderWrapper = await mountSuspended(CreatePage.default, {
      global: {
        stubs: {
          LearnV2OutcomeCanvas: { template: '<div data-testid="legacy-outcome-canvas" />' },
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })
    await flushPromises()
    expect(folderWrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(false)
    expect(folderWrapper.find('[data-testid="learn-v2-create-folder"]').exists()).toBe(true)
    expect(folderWrapper.find('[data-testid="legacy-outcome-canvas"]').exists()).toBe(true)
    folderWrapper.unmount()
  })

  it('supports State 1 folderless cold-start scoping and persists Void Intent into Discovery and Lesson', async () => {
    const wrapper = mountWorkspace('empty', { reducedMotion: true })

    expect(wrapper.get('[data-testid="empty-kb-stage-empty"]').text()).toContain('0 study sources')
    expect(wrapper.get('[data-testid="empty-kb-stage-empty"]').text()).toContain('Folder optional')

    // Toggle optional Add file drawer
    await wrapper.get('[data-testid="empty-kb-add-file-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="empty-kb-upload-drawer"]').exists()).toBe(true)

    // Switch entry path to direct and back to scope
    await wrapper.get('[data-testid="empty-kb-entry-direct"]').trigger('click')
    expect(wrapper.find('[data-testid="empty-kb-scope-panel"]').exists()).toBe(false)
    await wrapper.get('[data-testid="empty-kb-entry-scope"]').trigger('click')
    expect(wrapper.find('[data-testid="empty-kb-scope-panel"]').exists()).toBe(true)

    // Update topic, familiarity, and focus
    await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Oxidative phosphorylation and ATP synthase')
    await wrapper.get('[data-testid="empty-kb-fam-applying-in-class"]').trigger('click')
    await wrapper.get('[data-testid="empty-kb-focus-input"]').setValue('How the proton gradient drives rotary catalysis')

    // Start discovery
    await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="empty-kb-void-title"]').text()).toBe('Oxidative phosphorylation and ATP synthase')
    expect(wrapper.get('[data-testid="void-intent-familiarity"]').text()).toBe('Applying in class')
    expect(wrapper.get('[data-testid="void-intent-focus"]').text()).toBe('Focus: How the proton gradient drives rotary catalysis')

    // Edit Void Intent inline during Discovery and confirm it carries into Lesson
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-fam-first-time-seeing-this"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Chemiosmotic coupling basics')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="void-intent-saved"]').text()).toBe('Saved')
    expect(wrapper.get('[data-testid="void-intent-familiarity"]').text()).toBe('First time seeing this')
    expect(wrapper.get('[data-testid="void-intent-focus"]').text()).toBe('Focus: Chemiosmotic coupling basics')

    await wrapper.get('[data-testid="discovery-continue-lesson-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="void-intent-familiarity"]').text()).toBe('First time seeing this')
    expect(wrapper.get('[data-testid="void-intent-focus"]').text()).toBe('Focus: Chemiosmotic coupling basics')
    wrapper.unmount()
  })

  it('auto-opens exploratory T2 overview during State 2 discovery, supports pause/resume, and respects prefers-reduced-motion', async () => {
    vi.useFakeTimers()

    const wrapper = mountWorkspace('empty', { autoOpenDelayMs: 3_000, reducedMotion: false })
    await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()

    // Searching phase initially with 4 ordered lanes visible
    expect(wrapper.find('[data-testid="discovery-lane-shared_packs"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="discovery-lane-open_oer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="discovery-lane-citations"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="discovery-lane-web_search"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(false)

    // Pause before timer fires -> T2 must NOT auto-open
    await wrapper.get('[data-testid="discovery-pause-toggle-btn"]').trigger('click')
    vi.advanceTimersByTime(5_000)
    await nextTick()
    expect(wrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="discovery-substatus"]').text()).toContain('Auto-open paused')

    // Resume auto-open -> fires after 3,000ms and shows clearly labelled T2 overview
    await wrapper.get('[data-testid="discovery-pause-toggle-btn"]').trigger('click')
    vi.advanceTimersByTime(3_000)
    await nextTick()
    expect(wrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="discovery-t2-overview"]').text()).toContain('Not source-checked · model bridge')
    expect(wrapper.get('[data-testid="discovery-t2-overview"]').text()).toContain('never awards mastery')
    wrapper.unmount()

    // With prefers-reduced-motion, auto-open timer never fires automatically and copy/controls stay honest
    const reducedWrapper = mountWorkspace('empty', { autoOpenDelayMs: 3_000, reducedMotion: true })
    await reducedWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    expect(reducedWrapper.get('[data-testid="discovery-substatus"]').text()).toContain('Auto-open off (reduced motion)')
    expect(reducedWrapper.find('[data-testid="discovery-pause-toggle-btn"]').exists()).toBe(false)
    vi.advanceTimersByTime(6_000)
    await nextTick()
    expect(reducedWrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(false)
    // Manual "Open overview now" still works
    await reducedWrapper.get('[data-testid="discovery-open-overview-now-btn"]').trigger('click')
    expect(reducedWrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(true)
    reducedWrapper.unmount()
  })

  it('synchronizes T1 -> T0 promotion live across inline block, Inspect sources tray, and top Provenance Strip', async () => {
    const promoteSourceHandler = vi.fn()
    const wrapper = mountWorkspace('lesson-tray-open', { promoteSourceHandler })

    // Before promotion: 1 accepted source, 1 web candidate, 1 model bridge
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('1 accepted source')
    expect(wrapper.get('[data-testid="provenance-strip-candidate-count"]').text()).toContain('1 web candidate')
    expect(wrapper.get('[data-testid="provenance-strip-bridge-count"]').text()).toContain('1 model bridge (not source-checked)')
    expect(wrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tray-accept-source-src-nih-crispr"]').exists()).toBe(true)

    // Promote from inline button -> updates inline, tray, and top strip simultaneously
    await wrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    await flushPromises()

    expect(promoteSourceHandler).toHaveBeenCalledWith('src-nih-crispr')
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('2 accepted sources')
    expect(wrapper.find('[data-testid="provenance-strip-candidate-count"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tray-accept-source-src-nih-crispr"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="tray-source-row-src-nih-crispr"]').text()).toContain('Accepted')

    // Undo from inside the tray -> reverts both inline and tray cleanly
    await wrapper.get('[data-testid="tray-undo-source-src-nih-crispr"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('1 accepted source')
    expect(wrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tray-accept-source-src-nih-crispr"]').exists()).toBe(true)

    // Promote from inside the tray -> updates inline block & top strip
    await wrapper.get('[data-testid="tray-accept-source-src-nih-crispr"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('2 accepted sources')
    wrapper.unmount()
  })

  it('drops stale async promotion responses using monotonic generation tokens and blocks busy VoidIntentRow submit', async () => {
    let resolveFirst!: () => void
    const promoteSourceHandler = vi.fn((sourceId: string) => {
      if (sourceId === 'src-nih-crispr') {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve()
    })
    const saveIntentHandler = vi.fn()
    const dataset = buildEmptyKbProvenanceDataset('lesson-tray-open')
    const secondCandidate = {
      ...dataset.sources[1]!,
      id: 'src-web-2',
      citationLabel: '[Web 2]',
      promotedCitationLabel: '[3]',
      title: 'Addgene CRISPR Guide',
    }

    const wrapper = mountWorkspace('lesson-tray-open', {
      sources: [...dataset.sources, secondCandidate],
      promoteSourceHandler,
      saveIntentHandler,
    })

    // Trigger first promotion (in-flight -> sets actionBusy = true)
    await wrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(false)

    // VoidIntentRow submit is ignored while busy (prevents Enter-key double-submit)
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Blocked while busy')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    expect(saveIntentHandler).not.toHaveBeenCalled()

    // Trigger a superseding promotion on the second candidate -> bumps actionEpoch
    await (wrapper.vm as unknown as { promoteSourceToT0: (id: string) => Promise<boolean> }).promoteSourceToT0('src-web-2')
    await flushPromises()
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('2 accepted sources')

    // Now resolve the stale first promotion -> must be ignored!
    resolveFirst()
    await flushPromises()

    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('2 accepted sources')
    wrapper.unmount()
  })

  it('renders State 4 Not yet measurable with zero mastery awarded until a T1 candidate is accepted', async () => {
    const wrapper = mountWorkspace('not-measurable')

    expect(wrapper.get('[data-testid="not-measurable-status-text"]').text()).toContain('Not yet measurable · 0 accepted sources')
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)

    // Save ungraded reflection -> labelled not source-checked without mastery pass/fail
    await wrapper.get('[data-testid="not-measurable-reflection-input"]').setValue('NHEJ introduces indels whereas HDR uses a donor template.')
    await wrapper.get('[data-testid="not-measurable-save-reflection-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="not-measurable-reflection-saved"]').text()).toContain('Not source-checked · saved as exploratory note')

    // Promote candidate -> updates accepted source count, while ADR-0009 keeps mastery
    // honestly unmeasurable until an entailment-verified T0 teaching block backs it.
    await wrapper.get('[data-testid="not-measurable-accept-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source · not yet measurable until verified evidence loads')
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)
    // Editing reflection after saving immediately clears the obsolete saved confirmation.
    await wrapper.get('[data-testid="not-measurable-reflection-input"]').setValue('Edited draft reflection')
    await nextTick()
    expect(wrapper.find('[data-testid="not-measurable-reflection-saved"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders State 5 recovery scenarios for budget cap, search timeout, and source rights revocation', async () => {
    const budgetWrapper = mountWorkspace('recovery-budget')
    expect(budgetWrapper.get('[data-testid="recovery-panel-budget"]').text()).toContain('Discovery paused · web search budget reached')
    expect(budgetWrapper.find('[data-testid="recovery-scenario-budget-btn"]').exists()).toBe(false)
    budgetWrapper.unmount()

    const timeoutWrapper = mountWorkspace('recovery-timeout')
    expect(timeoutWrapper.get('[data-testid="recovery-panel-timeout"]').text()).toContain('Search timed out · connection interrupted')
    timeoutWrapper.unmount()

    const rightsWrapper = mountWorkspace('recovery-rights')
    expect(rightsWrapper.get('[data-testid="recovery-panel-rights"]').text()).toContain('1 accepted source removed · checks excluded')

    // Continuing exploratory study routes to Not yet measurable (never fake mastery)
    await rightsWrapper.get('[data-testid="recovery-rights-exploratory-btn"]').trigger('click')
    expect(rightsWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    // recovery-rights still has 1 remaining accepted T0 source, so NotMeasurableView reflects the true count
    expect(rightsWrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source · ready for grounded checks')
    rightsWrapper.unmount()
  })

  it('tracks reactive sources/blocks updates, enforces real T0 evidence blocks for mastery, and updates NotMeasurableView from acceptedSourceCount', async () => {
    const dataset = buildEmptyKbProvenanceDataset('lesson')
    const t0Source = dataset.sources[0]!
    const t1Source = dataset.sources[1]!
    const t2OnlyBlock = dataset.blocks.find(block => block.tier === 'T2')!
    const t0Block = dataset.blocks.find(block => block.tier === 'T0')!

    // Start with empty sources (like create.vue before discovery returns) on not-measurable
    const wrapper = mountWorkspace('not-measurable', {
      sources: [],
      blocks: [t2OnlyBlock],
    })
    expect(wrapper.get('[data-testid="not-measurable-status-text"]').text()).toContain('Not yet measurable · 0 accepted sources')
    expect((wrapper.vm as unknown as { acceptedSourceCount: number }).acceptedSourceCount).toBe(0)
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)

    // Reactively update sources with an uploaded T0 file while blocks remain T2-only:
    // NotMeasurableView reflects 1 accepted source AND stays honestly unmeasurable until verified T0 evidence loads (ADR-0009).
    await wrapper.setProps({ sources: [t0Source] })
    await nextTick()
    expect((wrapper.vm as unknown as { acceptedSourceCount: number }).acceptedSourceCount).toBe(1)
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source · not yet measurable until verified evidence loads')
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).not.toContain('ready for grounded checks')
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)

    // Once a T0 evidence block referencing the accepted source exists, mastery measurement is allowed and copy updates
    await wrapper.setProps({ blocks: [t0Block, t2OnlyBlock] })
    await nextTick()
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(true)
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source · ready for grounded checks')

    // Adding a T1 candidate and promoting it updates count to 2 accepted sources, and removing it prunes promoted state
    await wrapper.setProps({ sources: [t0Source, t1Source] })
    await nextTick()
    await (wrapper.vm as unknown as { promoteSourceToT0: (id: string) => Promise<boolean> }).promoteSourceToT0(t1Source.id)
    await flushPromises()
    expect((wrapper.vm as unknown as { acceptedSourceCount: number }).acceptedSourceCount).toBe(2)
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('2 accepted sources · ready for grounded checks')

    await wrapper.setProps({ sources: [t0Source] })
    await nextTick()
    expect((wrapper.vm as unknown as { acceptedSourceCount: number }).acceptedSourceCount).toBe(1)
    wrapper.unmount()

    // Reactive backend T1 -> T0 persistence keeps inline block promoted and hides dead Undo,
    // while masteryMeasurementAllowed remains false until a server-verified T0 block backs the accepted source.
    const t1Block = dataset.blocks.find(block => block.tier === 'T1')!
    const persistedWrapper = mountWorkspace('lesson-tray-open', {
      sources: [t1Source],
      blocks: [t1Block, t2OnlyBlock],
    })
    expect((persistedWrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)
    expect(persistedWrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(true)
    await persistedWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    await flushPromises()
    expect(persistedWrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(true)
    expect(persistedWrapper.find('[data-testid="inline-undo-source-src-nih-crispr"]').exists()).toBe(true)
    expect((persistedWrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)

    // Backend persists source as T0 (without canUndo) -> promotedSourceIds is pruned, and mastery stays false until block is verified T0
    await persistedWrapper.setProps({
      sources: [{ ...t1Source, tier: 'T0', citationLabel: '[1]', canUndo: false }],
    })
    await nextTick()
    expect(persistedWrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(true)
    expect(persistedWrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(false)
    expect(persistedWrapper.find('[data-testid="inline-undo-source-src-nih-crispr"]').exists()).toBe(false)
    expect((persistedWrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)

    // Once backend delivers a verified T0 block referencing the accepted source, masteryMeasurementAllowed becomes true
    await persistedWrapper.setProps({
      blocks: [{ ...t0Block, sourceId: t1Source.id }, t2OnlyBlock],
    })
    await nextTick()
    expect((persistedWrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(true)
    expect(persistedWrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(false)
    persistedWrapper.unmount()
  })

  it('hands focus deterministically on drawer/tray close and T1 promote/undo, guards cold-start submit, and matches reduced-motion copy', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)

    // 1. EmptyColdStartView upload drawer close restores focus + empty title submit is blocked
    const startDiscoveryHandler = vi.fn()
    const coldWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('empty'),
        initialIntent: { title: '   ', familiarity: 'Heard the terms', focus: '' },
        reducedMotion: false,
        startDiscoveryHandler,
      },
    })
    await coldWrapper.get('[data-testid="empty-kb-stage-empty"] form').trigger('submit')
    await flushPromises()
    expect(startDiscoveryHandler).not.toHaveBeenCalled()

    await coldWrapper.get('[data-testid="empty-kb-add-file-toggle"]').trigger('click')
    await nextTick()
    const closeUploadBtn = coldWrapper.get('[data-testid="empty-kb-upload-drawer-close"]')
    ;(closeUploadBtn.element as HTMLElement).focus()
    await closeUploadBtn.trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(coldWrapper.get('[data-testid="empty-kb-add-file-toggle"]').element)
    coldWrapper.unmount()

    // 2. ProvenanceLessonView tray close + inline promote/undo focus handoff
    const lessonWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('lesson-tray-open'),
        reducedMotion: false,
      },
    })
    const closeTrayBtn = lessonWrapper.get('[data-testid="provenance-source-tray-close"]')
    ;(closeTrayBtn.element as HTMLElement).focus()
    await closeTrayBtn.trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(lessonWrapper.get('[data-testid="provenance-inspect-sources-btn"]').element)

    const inlineAcceptBtn = lessonWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]')
    ;(inlineAcceptBtn.element as HTMLElement).focus()
    await inlineAcceptBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(lessonWrapper.get('[data-testid="inline-undo-source-src-nih-crispr"]').element)

    await lessonWrapper.get('[data-testid="inline-undo-source-src-nih-crispr"]').trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(lessonWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').element)
    lessonWrapper.unmount()

    // 3. NotMeasurableView tray close + strip promote focus handoff
    const notMeasurableWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('not-measurable'),
        initialSourceTrayOpen: true,
        reducedMotion: false,
      },
    })
    const nmCloseBtn = notMeasurableWrapper.get('[data-testid="not-measurable-tray-close"]')
    ;(nmCloseBtn.element as HTMLElement).focus()
    await nmCloseBtn.trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(notMeasurableWrapper.get('[data-testid="not-measurable-inspect-sources-btn"]').element)

    const nmAcceptBtn = notMeasurableWrapper.get('[data-testid="not-measurable-accept-btn"]')
    ;(nmAcceptBtn.element as HTMLElement).focus()
    await nmAcceptBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(notMeasurableWrapper.get('[data-testid="not-measurable-undo-btn"]').element)
    notMeasurableWrapper.unmount()

    // 4. Reduced-motion auto-opened footer uses honest hide-overview wording
    const reducedAutoWrapper = mountWorkspace('discovery-auto-opened', { reducedMotion: true })
    expect(reducedAutoWrapper.get('[data-testid="discovery-auto-opened-footer"]').text()).toContain('hide this overview anytime')
    reducedAutoWrapper.unmount()

    // 5. DiscoveryWaterfallView hands focus across searching <-> auto-opened footer transitions
    const discoveryFocusWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('discovery-searching'),
        reducedMotion: false,
      },
    })
    const openNowBtn = discoveryFocusWrapper.get('[data-testid="discovery-open-overview-now-btn"]')
    ;(openNowBtn.element as HTMLElement).focus()
    await openNowBtn.trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(discoveryFocusWrapper.get('[data-testid="discovery-pause-and-hide-btn"]').element)

    await discoveryFocusWrapper.get('[data-testid="discovery-pause-and-hide-btn"]').trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(discoveryFocusWrapper.get('[data-testid="discovery-pause-toggle-btn"]').element)
    discoveryFocusWrapper.unmount()

    // 6. NotMeasurableView backend T1 -> T0 persistence (candidateSource becomes null) hands focus to status strip
    const nmBase = buildEmptyKbProvenanceDataset('not-measurable')
    const nmT1 = nmBase.sources[0]!
    const nmPersistedWrapper: ReturnType<typeof mount> = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...nmBase,
        reducedMotion: false,
        promoteSourceHandler: async () => {
          await nmPersistedWrapper.setProps({
            sources: [{ ...nmT1, tier: 'T0', citationLabel: '[1]', canUndo: false }],
          })
        },
      },
    })
    const nmPersistAcceptBtn = nmPersistedWrapper.get('[data-testid="not-measurable-accept-btn"]')
    ;(nmPersistAcceptBtn.element as HTMLElement).focus()
    await nmPersistAcceptBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(nmPersistedWrapper.get('[data-testid="provenance-primary-surface"]').element)
    expect(nmPersistedWrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source')
    nmPersistedWrapper.unmount()

    // 7. Mid-flight source removal during promoteSourceToT0 never writes stale promoted ID; T0 canUndo:true never renders dead Undo
    const lessonBase = buildEmptyKbProvenanceDataset('lesson-tray-open')
    const staleT1 = lessonBase.sources[1]!
    const t0WithCanUndo = { ...lessonBase.sources[0]!, canUndo: true }
    const removedMidFlightWrapper: ReturnType<typeof mount> = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...lessonBase,
        sources: [t0WithCanUndo, staleT1],
        reducedMotion: false,
        promoteSourceHandler: async () => {
          await removedMidFlightWrapper.setProps({ sources: [t0WithCanUndo] })
        },
      },
    })
    // T0 source with canUndo:true is normalized to canUndo:false so no dead Undo button renders
    expect(removedMidFlightWrapper.find('[data-testid="tray-undo-source-src-openstax-bio"]').exists()).toBe(false)
    await removedMidFlightWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    await flushPromises()
    // While src-nih-crispr is missing from sources, ADR-0007/ADR-0009 suppresses its protected passage
    // behind an evidence_unavailable tombstone and hides its inline accept footer.
    expect(removedMidFlightWrapper.find('[data-testid="inline-accept-source-src-nih-crispr"]').exists()).toBe(false)
    expect(removedMidFlightWrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(false)
    expect(removedMidFlightWrapper.get('[data-testid="lesson-block-unavailable-block-t1-repair"]').text()).toContain('Evidence unavailable')
    // Re-adding staleT1 as T1 later must NOT auto-promote it without user consent
    await removedMidFlightWrapper.setProps({ sources: [t0WithCanUndo, staleT1] })
    await nextTick()
    expect(removedMidFlightWrapper.find('[data-testid="lesson-block-t1-block-t1-repair"]').exists()).toBe(true)
    expect(removedMidFlightWrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(false)
    expect(removedMidFlightWrapper.find('[data-testid="inline-accept-source-src-nih-crispr"]').exists()).toBe(true)
    removedMidFlightWrapper.unmount()

    // 8. Multi-T1 inline promote with allowUndoPreview:false hands focus to the specific block's citation pill
    const secondT1Source = {
      ...lessonBase.sources[1]!,
      id: 'src-web-second',
      citationLabel: '[Web 2]',
      promotedCitationLabel: '[3]',
      title: 'Addgene Guide',
    }
    const secondT1Block = {
      ...(lessonBase.blocks[1]! as Extract<typeof lessonBase.blocks[number], { tier: 'T1' }>),
      id: 'block-t1-second',
      sourceId: 'src-web-second',
      heading: 'Second candidate heading',
    }
    const multiT1Wrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...lessonBase,
        sources: [lessonBase.sources[0]!, { ...lessonBase.sources[1]!, tier: 'T0' }, secondT1Source],
        blocks: [lessonBase.blocks[0]!, lessonBase.blocks[1]!, secondT1Block, lessonBase.blocks[2]!],
        allowUndoPreview: false,
        reducedMotion: false,
      },
    })
    const secondAcceptBtn = multiT1Wrapper.get('[data-testid="inline-accept-source-src-web-second"]')
    ;(secondAcceptBtn.element as HTMLElement).focus()
    await secondAcceptBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(multiT1Wrapper.get('[data-testid="cite-pill-promoted-block-t1-second"]').element)
    multiT1Wrapper.unmount()

    host.remove()
  })

  it('invalidates in-flight retryDiscovery on stage switch, emits stage-change on retry, and restores VoidIntentRow focus after async save', async () => {
    let resolveRetry!: () => void
    const retryDiscoveryHandler = vi.fn(() => new Promise<void>((resolve) => {
      resolveRetry = resolve
    }))

    const recoveryWrapper = mountWorkspace('recovery-timeout', { retryDiscoveryHandler })
    await recoveryWrapper.get('[data-testid="recovery-timeout-retry-btn"]').trigger('click')
    // While retryDiscovery is pending, switch stage via "Continue exploratory study"
    await recoveryWrapper.get('[data-testid="recovery-timeout-exploratory-btn"]').trigger('click')
    expect(recoveryWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    // Controls in the new stage are not stuck disabled by the superseded action
    expect(recoveryWrapper.get('[data-testid="not-measurable-save-reflection-btn"]').attributes('disabled')).toBeUndefined()

    // Late resolution of abandoned retryDiscovery must NOT hijack navigation back to discovery
    resolveRetry()
    await flushPromises()
    expect(recoveryWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    recoveryWrapper.unmount()

    // Non-superseded retryDiscovery emits stage-change('discovery')
    const cleanRetryWrapper = mountWorkspace('recovery-timeout', { retryDiscoveryHandler: vi.fn() })
    await cleanRetryWrapper.get('[data-testid="recovery-timeout-retry-btn"]').trigger('click')
    await flushPromises()
    expect(cleanRetryWrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(cleanRetryWrapper.emitted('stage-change')).toContainEqual(['discovery'])
    cleanRetryWrapper.unmount()

    // Async saveIntent returns focus to void-intent-edit-btn only after editor closes
    let resolveSave!: () => void
    const saveIntentHandler = vi.fn(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const intentWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('lesson'),
        reducedMotion: false,
        saveIntentHandler,
      },
    })
    await intentWrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(intentWrapper.get('[data-testid="void-intent-focus-input"]').element)

    await intentWrapper.get('[data-testid="void-intent-focus-input"]').setValue('Async saved focus')
    await intentWrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await nextTick()
    // Still saving -> editor still mounted
    expect(intentWrapper.find('[data-testid="void-intent-editor"]').exists()).toBe(true)

    resolveSave()
    await flushPromises()
    await nextTick()
    expect(intentWrapper.find('[data-testid="void-intent-editor"]').exists()).toBe(false)
    expect(document.activeElement).toBe(intentWrapper.get('[data-testid="void-intent-edit-btn"]').element)
    intentWrapper.unmount()
    host.remove()
  })

  it('preserves external links, fallback attribution, unique T2 IDs, single primary CTA with 2+ T1 blocks, and error/exhausted lane icons', async () => {
    const dataset = buildEmptyKbProvenanceDataset('lesson-tray-open')
    const localT0 = {
      ...dataset.sources[0]!,
      id: 'src-local-pdf',
      url: '',
      title: 'Lecture_04_Uploaded_Notes.pdf',
      shortTitle: 'Lecture 04 Notes',
    }
    const secondT1 = {
      ...dataset.sources[1]!,
      id: 'src-web-2',
      citationLabel: '[Web 2]',
      promotedCitationLabel: '[3]',
      title: 'Addgene CRISPR Guide',
      shortTitle: 'Addgene CRISPR Guide',
      displayHost: 'addgene.org/guides/crispr',
      url: 'https://www.addgene.org/guides/crispr/',
    }
    const secondT1Block = {
      ...(dataset.blocks[1]! as Extract<typeof dataset.blocks[number], { tier: 'T1' }>),
      id: 'block-t1-addgene',
      sourceId: 'src-web-2',
      heading: 'Guide RNA design constraints',
    }
    const secondT2Block: T2TeachingBlock = {
      id: 'block-t2-bridge-2',
      tier: 'T2',
      useKind: 'prerequisite_bridge',
      label: 'Not source-checked · model bridge',
      boundaryNote: 'Prerequisite bridge · never awards mastery',
      paragraphs: ['Secondary unverified bridge paragraph.'],
    }

    const wrapper = mountWorkspace('lesson-tray-open', {
      sources: [localT0, dataset.sources[1]!, secondT1],
      blocks: [
        { ...(dataset.blocks[0]! as Extract<typeof dataset.blocks[number], { tier: 'T0' }>), sourceId: 'src-local-pdf' },
        dataset.blocks[1]!,
        secondT1Block,
        dataset.blocks[2]!,
        secondT2Block,
      ],
    })

    // Local T0 source without URL preserves attribution text instead of dropping it
    expect(wrapper.get('[data-testid="source-attribution-block-t0-pam"]').text()).toContain('Lecture_04_Uploaded_Notes.pdf')

    // Valid external T1 source link does NOT preventDefault() and tray also renders external link
    const t1Link = wrapper.get('[data-testid="source-link-block-t1-repair"]')
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    t1Link.element.dispatchEvent(clickEvent)
    expect(clickEvent.defaultPrevented).toBe(false)
    expect(wrapper.get('[data-testid="tray-source-link-src-nih-crispr"]').attributes('href')).toBe('https://www.genome.gov/genetics-glossary/CRISPR')

    // Two unaccepted T1 blocks keep only ONE filled amber primary CTA (first uses bg-primary, second uses outline)
    const firstAcceptClasses = wrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').classes()
    const secondAcceptClasses = wrapper.get('[data-testid="inline-accept-source-src-web-2"]').classes()
    expect(firstAcceptClasses).toContain('bg-primary')
    expect(secondAcceptClasses).not.toContain('bg-primary')

    // Two T2 blocks have unique DOM IDs
    const t2Id1 = wrapper.get('[data-testid="lesson-block-t2-block-t2-analogy"]').attributes('id')
    const t2Id2 = wrapper.get('[data-testid="lesson-block-t2-block-t2-bridge-2"]').attributes('id')
    expect(t2Id1).toBe('c3-lesson-t2-block-t2-analogy')
    expect(t2Id2).toBe('c3-lesson-t2-block-t2-bridge-2')
    expect(t2Id1).not.toBe(t2Id2)
    wrapper.unmount()

    // Discovery lanes with error and exhausted statuses render explicit functional icons
    const discoveryWrapper = mountWorkspace('discovery-searching', {
      discoveryLanes: [
        { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: '0 matches' },
        { id: 'open_oer', label: '2. Open OER', status: 'error', detail: 'Request failed' },
        { id: 'citations', label: '3. Citations', status: 'exhausted', detail: 'Monthly cap reached' },
        { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
      ],
    })
    expect(discoveryWrapper.find('[data-testid="discovery-lane-icon-error"]').exists()).toBe(true)
    expect(discoveryWrapper.find('[data-testid="discovery-lane-icon-exhausted"]').exists()).toBe(true)
    discoveryWrapper.unmount()
  })

  it('enforces ADR-0009 and Learn Standard #20 guards (no T2 promotion, no unlabelled T2, no unsafe URLs, no rubric/percentage leaks)', () => {
    // Only T1 can be promoted to T0; T2 and T0 are rejected
    expect(canPromoteSourceToT0('T1')).toBe(true)
    expect(canPromoteSourceToT0('T2')).toBe(false)
    expect(canPromoteSourceToT0('T0')).toBe(false)

    // Mastery measurement strictly requires >= 1 accepted T0 source and T0 evidence
    expect(canAwardMasteryForWorkspace({ acceptedT0Count: 0, hasT0EvidenceBlock: false })).toBe(false)
    expect(canAwardMasteryForWorkspace({ acceptedT0Count: 0, hasT0EvidenceBlock: true })).toBe(false)
    expect(canAwardMasteryForWorkspace({ acceptedT0Count: 1, hasT0EvidenceBlock: false })).toBe(false)
    expect(canAwardMasteryForWorkspace({ acceptedT0Count: 1, hasT0EvidenceBlock: true })).toBe(true)

    // T2 block validation rejects missing "not source-checked" label or disallowed mastery/rubric use
    const invalidLabelBlock: T2TeachingBlock = {
      id: 'bad-t2-label',
      tier: 'T2',
      useKind: 'analogy',
      label: 'Helpful AI note',
      boundaryNote: 'Analogy only',
      paragraphs: ['Unlabelled model claim'],
    }
    expect(validateRenderableT2Block(invalidLabelBlock).ok).toBe(false)

    const invalidUseBlock: T2TeachingBlock = {
      id: 'bad-t2-use',
      tier: 'T2',
      useKind: 'mastery_decision' as unknown as T2TeachingBlock['useKind'],
      label: 'Not source-checked · model bridge',
      boundaryNote: 'Never awards mastery',
      paragraphs: ['Disallowed mastery decision'],
    }
    expect(validateRenderableT2Block(invalidUseBlock).ok).toBe(false)

    // ProvenanceLessonView refuses to render an invalid T2 block
    const dataset = buildEmptyKbProvenanceDataset('lesson')
    const wrapper = mountWorkspace('lesson', {
      blocks: [...dataset.blocks, invalidLabelBlock],
    })
    expect(wrapper.find('[data-testid="lesson-block-t2-bad-t2-label"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-analogy"]').exists()).toBe(true)
    wrapper.unmount()

    // External URL sanitization blocks javascript: and loopback/private hosts
    expect(sanitizeExternalSourceUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeExternalSourceUrl('http://127.0.0.1:8080/internal')).toBeNull()
    expect(sanitizeExternalSourceUrl('https://www.genome.gov/genetics-glossary/CRISPR')).toBe(
      'https://www.genome.gov/genetics-glossary/CRISPR',
    )

    // Zero mastery percentages, rubrics, weights, or answer keys across all 5 states
    for (const state of ['empty', 'discovery-auto-opened', 'lesson-tray-open', 'not-measurable', 'recovery-budget', 'recovery-rights'] as const) {
      const stageWrapper = mountWorkspace(state)
      const text = stageWrapper.text()
      for (const pattern of FORBIDDEN_TEXT_PATTERNS) {
        expect(text, `Forbidden pattern ${pattern} found in state ${state}`).not.toMatch(pattern)
      }
      stageWrapper.unmount()
    }
  })

  it('suppresses withdrawn T0 passages, strips raw error metadata, respects omitted reducedMotion, and handles DOI IDs and contradictory T2 labels', async () => {
    const dataset = buildEmptyKbProvenanceDataset('lesson')
    // 1. Withdrawing or downgrading a T0 source suppresses its protected passage behind an evidence_unavailable tombstone (ADR-0007/ADR-0009),
    // and local-only T1->T0 acceptance feedback must NOT restore the withdrawn T0 passage or mastery until authoritative T0 returns.
    const withdrawalWrapper = mountWorkspace('lesson', { allowUndoPreview: false })
    expect(withdrawalWrapper.find('[data-testid="lesson-block-t0-block-t0-pam"]').exists()).toBe(true)
    const downgradedSources = dataset.sources.map(source =>
      source.id === 'src-openstax-bio' ? { ...source, tier: 'T1' as const } : source,
    )
    await withdrawalWrapper.setProps({ sources: downgradedSources, initialSourceTrayOpen: true })
    await nextTick()
    expect(withdrawalWrapper.find('[data-testid="lesson-block-t0-block-t0-pam"]').exists()).toBe(false)
    expect(withdrawalWrapper.get('[data-testid="lesson-block-unavailable-block-t0-pam"]').text()).toContain('Evidence unavailable')
    expect(withdrawalWrapper.get('[data-testid="provenance-strip-not-measurable"]').text()).toContain('Not yet measurable')
    await withdrawalWrapper.get('[data-testid="provenance-inspect-sources-btn"]').trigger('click')
    await withdrawalWrapper.get('[data-testid="tray-accept-source-src-openstax-bio"]').trigger('click')
    await flushPromises()
    expect(withdrawalWrapper.find('[data-testid="lesson-block-t0-block-t0-pam"]').exists()).toBe(false)
    expect(withdrawalWrapper.get('[data-testid="lesson-block-unavailable-block-t0-pam"]').text()).toContain('Evidence unavailable')
    expect((withdrawalWrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(false)
    await withdrawalWrapper.setProps({ sources: [] })
    await nextTick()
    expect(withdrawalWrapper.find('[data-testid="lesson-block-t0-block-t0-pam"]').exists()).toBe(false)
    withdrawalWrapper.unmount()

    // 1b. NotMeasurableView open tray copy stays consistent with masteryMeasurementAllowed=false
    const nmTrayWrapper = mountWorkspace('not-measurable', { initialSourceTrayOpen: true })
    await nmTrayWrapper.get('[data-testid="not-measurable-tray-accept-btn"]').trigger('click')
    await flushPromises()
    expect(nmTrayWrapper.get('[data-testid="not-measurable-tray-accepted-row"]').text()).toContain('not yet measurable until verified evidence loads')
    expect(nmTrayWrapper.get('[data-testid="not-measurable-tray-accepted-row"]').text()).not.toContain('grounded checks enabled')
    nmTrayWrapper.unmount()

    // 1c. In-flight promotion settling while learner edits Void Intent preserves focus inside void-intent-editor
    let releaseIntentPromo!: () => void
    const intentFocusWrapper = mountWorkspace('lesson', {
      promoteSourceHandler: () => new Promise<void>((resolve) => {
        releaseIntentPromo = resolve
      }),
    })
    document.body.appendChild(intentFocusWrapper.element)
    await intentFocusWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    await intentFocusWrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await nextTick()
    const focusInput = intentFocusWrapper.get('[data-testid="void-intent-focus-input"]').element as HTMLInputElement
    focusInput.focus()
    expect(document.activeElement).toBe(focusInput)
    releaseIntentPromo()
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(focusInput)
    intentFocusWrapper.unmount()

    // 1d. T0 source link with empty citationLabel/title retains non-empty accessible fallback name
    const fallbackT0Sources = dataset.sources.map(source =>
      source.id === 'src-openstax-bio'
        ? { ...source, citationLabel: '', title: '', url: 'https://openstax.org/books/biology-2e/pages/1-1', displayHost: 'openstax.org' }
        : source,
    )
    const fallbackLinkWrapper = mountWorkspace('lesson', { sources: fallbackT0Sources })
    expect(fallbackLinkWrapper.get('[data-testid="source-link-block-t0-pam"]').text().trim()).toContain('openstax.org')
    fallbackLinkWrapper.unmount()

    // 2. Rejected action handlers never leak provider names, request IDs, or dollar costs into learner alerts
    const errorWrapper = mountWorkspace('empty', {
      startDiscoveryHandler: async () => {
        throw new Error('Provider web_exa_lite failed request_id=req_secret_99 cost=$0.004')
      },
    })
    await errorWrapper.get('form').trigger('submit')
    await flushPromises()
    const alertText = errorWrapper.get('[data-testid="empty-kb-action-error"]').text()
    expect(alertText).toBe('Could not start source discovery.')
    expect(alertText).not.toContain('web_exa_lite')
    expect(alertText).not.toContain('req_secret_99')
    expect(alertText).not.toContain('0.004')
    errorWrapper.unmount()

    // 3. Contradictory T2 label prefix, missing label, and missing useKind fail closed without throwing
    expect(validateRenderableT2Block({
      id: 'contradictory-t2',
      tier: 'T2',
      useKind: 'analogy',
      label: 'Verified by Budds (previously not source-checked)',
      boundaryNote: 'Analogy only',
      paragraphs: ['Contradictory label'],
    }).ok).toBe(false)
    expect(validateRenderableT2Block({
      id: 'missing-t2',
      tier: 'T2',
      useKind: 'analogy',
      label: undefined as unknown as string,
      boundaryNote: 'Analogy only',
      paragraphs: ['Missing label'],
    }).ok).toBe(false)
    expect(validateRenderableT2Block({
      id: 'missing-use-t2',
      tier: 'T2',
      useKind: undefined as unknown as 'analogy',
      label: 'Not source-checked · model bridge',
      boundaryNote: 'Analogy only',
      paragraphs: ['Missing useKind'],
    }).ok).toBe(false)

    // 4. Omitting reducedMotion prop honors window.matchMedia('(prefers-reduced-motion: reduce)') on live startDiscovery()
    vi.useFakeTimers()
    const originalMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    try {
      const rmWrapper = mount(EmptyKbProvenanceWorkspace, {
        props: {
          ...buildEmptyKbProvenanceDataset('empty'),
        },
      })
      await rmWrapper.get('form').trigger('submit')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5_000)
      expect((rmWrapper.vm as unknown as { discoveryPhase: string }).discoveryPhase).toBe('searching')
      expect(rmWrapper.get('[data-testid="discovery-substatus"]').text()).toContain('Auto-open off (reduced motion)')
      rmWrapper.unmount()
    }
    finally {
      window.matchMedia = originalMatchMedia
      vi.useRealTimers()
    }

    // 5. ISO 26324 DOI containing quotes/backslashes in sourceId does not throw CSS selector SyntaxError on promotion
    const doiId = 'crossref:10.1000/"quote"\\slash'
    const doiSource = { ...dataset.sources[1]!, id: doiId, promotedCitationLabel: undefined }
    const doiBlock = { ...(dataset.blocks[1]! as Extract<typeof dataset.blocks[number], { tier: 'T1' }>), sourceId: doiId }
    const doiWrapper = mountWorkspace('lesson', {
      sources: [dataset.sources[0]!, doiSource],
      blocks: [dataset.blocks[0]!, doiBlock, dataset.blocks[2]!],
    })
    const doiAcceptBtn = doiWrapper.findAll('button').find(
      button => button.attributes('data-testid') === `inline-accept-source-${doiId}`,
    )
    expect(doiAcceptBtn).toBeDefined()
    await doiAcceptBtn!.trigger('click')
    await flushPromises()
    expect((doiWrapper.vm as unknown as { acceptedSourceCount: number }).acceptedSourceCount).toBe(2)
    doiWrapper.unmount()
  })

  it('uses "toggle fetched excerpt" on promoted T1 blocks until authoritative verified T0 returns (#831 ProvenanceLessonView:616)', async () => {
    const dataset = buildEmptyKbProvenanceDataset('lesson')
    const wrapper = mountWorkspace('lesson')

    // Authoritative T0 block uses "toggle verified passage"
    expect(wrapper.get('[data-testid="cite-pill-block-t0-pam"]').attributes('aria-label')).toBe('[1] toggle verified passage')

    // Locally promoted T1 block MUST say "toggle fetched excerpt", never "toggle verified passage"
    await wrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="cite-pill-promoted-block-t1-repair"]').attributes('aria-label')).toBe(
      '[2] toggle fetched excerpt',
    )

    // Server-promoted T0 source WITHOUT entailment-verified T0 block MUST STILL say "toggle fetched excerpt"
    await wrapper.setProps({
      sources: [
        dataset.sources[0]!,
        { ...dataset.sources[1]!, tier: 'T0', citationLabel: '[2]', hasEntailmentVerifiedT0Block: false },
      ],
    })
    await nextTick()
    expect(wrapper.get('[data-testid="cite-pill-promoted-block-t1-repair"]').attributes('aria-label')).toBe(
      '[2] toggle fetched excerpt',
    )

    // Once server confirms authoritative entailment-verified T0 block, label upgrades to "toggle verified passage"
    await wrapper.setProps({
      sources: [
        dataset.sources[0]!,
        { ...dataset.sources[1]!, tier: 'T0', citationLabel: '[2]', hasEntailmentVerifiedT0Block: true },
      ],
    })
    await nextTick()
    expect(wrapper.get('[data-testid="cite-pill-promoted-block-t1-repair"]').attributes('aria-label')).toBe(
      '[2] toggle verified passage',
    )
    wrapper.unmount()
  })

  it('preserves focus on reflection textarea during pending promotion and restores focus only when replacement drops focus (#831 NotMeasurableView:142)', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)

    // 1. Learner intentionally moves focus to reflection textarea while promotion is pending -> focus MUST stay on textarea
    let releasePromote!: () => void
    const preserveWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('not-measurable'),
        reducedMotion: false,
        promoteSourceHandler: () => new Promise<void>((resolve) => {
          releasePromote = resolve
        }),
      },
    })
    const acceptBtn = preserveWrapper.get('[data-testid="not-measurable-accept-btn"]')
    ;(acceptBtn.element as HTMLElement).focus()
    await acceptBtn.trigger('click')

    const reflectionTextarea = preserveWrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement
    reflectionTextarea.focus()
    expect(document.activeElement).toBe(reflectionTextarea)

    releasePromote()
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(reflectionTextarea)
    preserveWrapper.unmount()

    // 2. Focus lost to document.body when replaced button disappears -> focus IS restored to Undo button
    const restoreWrapper = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...buildEmptyKbProvenanceDataset('not-measurable'),
        reducedMotion: false,
      },
    })
    const acceptBtn2 = restoreWrapper.get('[data-testid="not-measurable-accept-btn"]')
    ;(acceptBtn2.element as HTMLElement).focus()
    await acceptBtn2.trigger('click')
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(restoreWrapper.get('[data-testid="not-measurable-undo-btn"]').element)
    restoreWrapper.unmount()

    // 3. Live-mode promote/undo mutates `sources` BEFORE `actionBusy` clears (so replacement button initially renders disabled):
    // focus MUST land on the enabled replacement button once `busy` clears, in both NotMeasurableView and ProvenanceLessonView,
    // while still preserving focus on `not-measurable-reflection-input` if the learner moved focus there!
    const nmLiveBase = buildEmptyKbProvenanceDataset('not-measurable')
    const nmLiveT1 = nmLiveBase.sources[0]!
    let finishLiveNmPromote!: () => void
    let finishLiveNmUndo!: () => void
    const nmLiveWrapper: ReturnType<typeof mount> = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...nmLiveBase,
        reducedMotion: false,
        promoteSourceHandler: async () => {
          await nmLiveWrapper.setProps({
            sources: [{ ...nmLiveT1, tier: 'T0', citationLabel: '[1]', canUndo: true }],
          })
          await new Promise<void>((resolve) => {
            finishLiveNmPromote = resolve
          })
        },
        undoPromoteSourceHandler: async () => {
          await nmLiveWrapper.setProps({
            sources: [{ ...nmLiveT1, tier: 'T1', citationLabel: '[Web 1]', canUndo: false }],
          })
          await new Promise<void>((resolve) => {
            finishLiveNmUndo = resolve
          })
        },
      },
    })
    const liveNmAcceptBtn = nmLiveWrapper.get('[data-testid="not-measurable-accept-btn"]')
    ;(liveNmAcceptBtn.element as HTMLElement).focus()
    await liveNmAcceptBtn.trigger('click')
    await nextTick()
    // Replacement undo button is mounted while busy=true (disabled)
    const liveNmUndoEl = nmLiveWrapper.get('[data-testid="not-measurable-undo-btn"]').element as HTMLButtonElement
    expect(liveNmUndoEl.disabled).toBe(true)
    finishLiveNmPromote()
    await flushPromises()
    await nextTick()
    expect(liveNmUndoEl.disabled).toBe(false)
    expect(document.activeElement).toBe(liveNmUndoEl)

    // Undo in live mode -> replacement accept button receives focus only once enabled
    await nmLiveWrapper.get('[data-testid="not-measurable-undo-btn"]').trigger('click')
    await nextTick()
    const liveNmAcceptAfterUndo = nmLiveWrapper.get('[data-testid="not-measurable-accept-btn"]').element as HTMLButtonElement
    expect(liveNmAcceptAfterUndo.disabled).toBe(true)
    finishLiveNmUndo()
    await flushPromises()
    await nextTick()
    expect(liveNmAcceptAfterUndo.disabled).toBe(false)
    expect(document.activeElement).toBe(liveNmAcceptAfterUndo)

    // If learner moves focus to reflection textarea while live promote is in flight, focus stays on textarea after busy clears
    ;(liveNmAcceptAfterUndo as HTMLElement).focus()
    await nmLiveWrapper.get('[data-testid="not-measurable-accept-btn"]').trigger('click')
    await nextTick()
    const liveReflectionEl = nmLiveWrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement
    liveReflectionEl.focus()
    expect(document.activeElement).toBe(liveReflectionEl)
    finishLiveNmPromote()
    await flushPromises()
    await nextTick()
    expect(document.activeElement).toBe(liveReflectionEl)
    nmLiveWrapper.unmount()

    // Same live-mode busy check on ProvenanceLessonView (inline promote & undo)
    const lessonLiveBase = buildEmptyKbProvenanceDataset('lesson')
    const lessonT0 = lessonLiveBase.sources[0]!
    const lessonT1 = lessonLiveBase.sources[1]!
    let finishLessonPromote!: () => void
    let finishLessonUndo!: () => void
    const lessonLiveWrapper: ReturnType<typeof mount> = mount(EmptyKbProvenanceWorkspace, {
      attachTo: host,
      props: {
        ...lessonLiveBase,
        reducedMotion: false,
        promoteSourceHandler: async () => {
          await lessonLiveWrapper.setProps({
            sources: [lessonT0, { ...lessonT1, tier: 'T0', citationLabel: '[2]', canUndo: true }],
          })
          await new Promise<void>((resolve) => {
            finishLessonPromote = resolve
          })
        },
        undoPromoteSourceHandler: async () => {
          await lessonLiveWrapper.setProps({
            sources: [lessonT0, { ...lessonT1, tier: 'T1', citationLabel: '[Web 1]', canUndo: false }],
          })
          await new Promise<void>((resolve) => {
            finishLessonUndo = resolve
          })
        },
      },
    })
    const liveLessonAcceptBtn = lessonLiveWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]')
    ;(liveLessonAcceptBtn.element as HTMLElement).focus()
    await liveLessonAcceptBtn.trigger('click')
    await nextTick()
    const liveLessonUndoEl = lessonLiveWrapper.get('[data-testid="inline-undo-source-src-nih-crispr"]').element as HTMLButtonElement
    expect(liveLessonUndoEl.disabled).toBe(true)
    finishLessonPromote()
    await flushPromises()
    await nextTick()
    expect(liveLessonUndoEl.disabled).toBe(false)
    expect(document.activeElement).toBe(liveLessonUndoEl)

    await lessonLiveWrapper.get('[data-testid="inline-undo-source-src-nih-crispr"]').trigger('click')
    await nextTick()
    const liveLessonAcceptAgain = lessonLiveWrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').element as HTMLButtonElement
    expect(liveLessonAcceptAgain.disabled).toBe(true)
    finishLessonUndo()
    await flushPromises()
    await nextTick()
    expect(liveLessonAcceptAgain.disabled).toBe(false)
    expect(document.activeElement).toBe(liveLessonAcceptAgain)
    lessonLiveWrapper.unmount()

    host.remove()
  })

  it('wires EmptyKbCreateEntry end-to-end to #830 Convex contracts: create Void, live discovery, opaque cand IDs, intent update, T1->T0 promote/undo, and ADR-0009 T0 verification gating', async () => {
    const opaqueId = 'cand:0123456789abcdef'
    const baseWorkspace = (overrides: Record<string, unknown> = {}) => ({
      voidId: 'void_live_1',
      revision: 1,
      intentRevision: 1,
      lastDiscoveryIntentRevision: null,
      stage: 'empty',
      status: 'active',
      intent: {
        title: 'How CRISPR-Cas9 targets DNA',
        familiarity: 'Applying in class',
        focus: 'Compare NHEJ and HDR templates',
      },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources: [],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 0,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      ...overrides,
    })

    const makeSource = (overrides: Record<string, unknown> = {}) => ({
      id: 'fsrc_1',
      publicSourceId: opaqueId,
      tier: 'T1',
      originalTier: 'T1',
      canUndo: false,
      title: 'OpenStax Biology 2e, Ch. 17.2',
      displayHost: 'openstax.org',
      publicLocator: 'https://openstax.org/details/books/biology-2e',
      attribution: 'OpenStax Biology 2e (CC BY 4.0)',
      license: 'CC BY 4.0',
      rightsStatus: 'permitted',
      verifiedContentType: 'text/html',
      verifiedExcerpt: 'SpCas9 scans DNA for a 5\'-NGG-3\' PAM before unwinding the protospacer.',
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      intentRevision: 1,
      revision: 1,
      ...overrides,
    })

    let resolveDiscovery!: (value: unknown) => void
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_live_1',
      created: true,
      revision: 1,
      workspace: baseWorkspace(),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveDiscovery = resolve
      }),
    )

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    const replaceSpy = vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    // Fill cold-start scope and submit
    await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('How CRISPR-Cas9 targets DNA')
    await wrapper.get('[data-testid="empty-kb-fam-applying-in-class"]').trigger('click')
    await wrapper.get('[data-testid="empty-kb-focus-input"]').setValue('Compare NHEJ and HDR templates')
    await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()

    // Persisted Void + URL query ?folderlessVoidId=
    expect(convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']).toHaveBeenCalledWith(
      expect.objectContaining({
        clientDraftKey: expect.stringMatching(/^folderless-draft:/),
        title: 'How CRISPR-Cas9 targets DNA',
        familiarity: 'Applying in class',
        focus: 'Compare NHEJ and HDR templates',
      }),
    )
    expect(replaceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ folderlessVoidId: 'void_live_1' }),
      }),
    )
    expect(createRoute.query.folderlessVoidId).toBe('void_live_1')

    // Active discovery stage while discoverSources is in flight
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_live_1',
          expectedVoidRevision: 1,
        },
        idempotencyKey: expect.stringMatching(/^folderless-discovery:/),
      }),
    )

    // Settle discovery with opaque candidate ID
    resolveDiscovery({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: opaqueId,
          title: 'OpenStax Biology 2e, Ch. 17.2',
          url: 'https://openstax.org/details/books/biology-2e',
          snippet: 'SpCas9 scans DNA for a 5\'-NGG-3\' PAM before unwinding the protospacer.',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          license: 'CC BY 4.0',
          attribution: 'OpenStax Biology 2e (CC BY 4.0)',
          publisherFetchVerified: true,
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'SpCas9 scans DNA for a 5\'-NGG-3\' PAM before unwinding the protospacer.',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    await nextTick()

    // Lesson opens with opaque cand:... handle and Not yet measurable (0 T0)
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.find(`[data-testid="inline-accept-source-${opaqueId}"]`).exists()).toBe(true)
    expect(wrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(true)

    // Verify client-side opaque projection never leaks raw provider reference IDs
    const sanitizedId = ensureOpaqueCandidateId('exa:req_secret_42', 'https://example.org/a', 'Example')
    expect(sanitizedId).toMatch(/^cand:[a-f0-9]{16}$/)
    expect(sanitizedId).not.toContain('exa')
    expect(sanitizedId).not.toContain('req_secret_42')

    // Reactive workspace query delivers revision 2 with persisted source ID
    workspaceQueryData.value = {
      enabled: true,
      workspace: baseWorkspace({
        revision: 2,
        stage: 'lesson',
        sources: [makeSource()],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 0,
          candidateT1Count: 1,
          authoritativeT0SourceIds: [],
          authoritativeT0PublicSourceIds: [],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
          canAwardMastery: false,
          t2Label: 'not source-checked',
        },
      }),
    }
    await flushPromises()

    // Edit Void Intent focus during lesson -> calls updateFolderlessVoidIntent with expectedRevision=2.
    // Mirror real Convex A13 deletion: server deletes unpromoted T1 rows (sources: []) and resets stage: 'empty'.
    // Live workspace must transition cleanly to 'discovery', launch discovery pinned to revision 3, and settle back into 'lesson'!
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_live_1',
      revision: 3,
      intentRevision: 2,
      workspace: baseWorkspace({
        revision: 3,
        intentRevision: 2,
        stage: 'empty',
        intent: {
          title: 'How CRISPR-Cas9 targets DNA',
          familiarity: 'Heard the terms',
          focus: 'Why Cas9 needs a PAM sequence',
        },
        sources: [],
      }),
    })
    let resolveFocusRediscovery!: (value: unknown) => void
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFocusRediscovery = resolve
      }),
    )
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-fam-heard-the-terms"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Why Cas9 needs a PAM sequence')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']).toHaveBeenCalledWith({
      folderlessVoidId: 'void_live_1',
      expectedRevision: 2,
      title: 'How CRISPR-Cas9 targets DNA',
      familiarity: 'Heard the terms',
      focus: 'Why Cas9 needs a PAM sequence',
    })
    // Learner is NOT stranded on a 0-source lesson; discovery runs cleanly for revision 3
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_live_1',
          expectedVoidRevision: 3,
        },
      }),
    )

    resolveFocusRediscovery({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: opaqueId,
          title: 'OpenStax Biology 2e, Ch. 17.2',
          url: 'https://openstax.org/details/books/biology-2e',
          snippet: 'SpCas9 scans DNA for a 5\'-NGG-3\' PAM before unwinding the protospacer.',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          license: 'CC BY 4.0',
          attribution: 'OpenStax Biology 2e (CC BY 4.0)',
          publisherFetchVerified: true,
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'SpCas9 scans DNA for a 5\'-NGG-3\' PAM before unwinding the protospacer.',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)

    // Reactive workspace delivers persisted source at intentRevision 2
    workspaceQueryData.value = {
      enabled: true,
      workspace: baseWorkspace({
        revision: 3,
        intentRevision: 2,
        stage: 'lesson',
        intent: {
          title: 'How CRISPR-Cas9 targets DNA',
          familiarity: 'Heard the terms',
          focus: 'Why Cas9 needs a PAM sequence',
        },
        sources: [makeSource({ intentRevision: 2 })],
      }),
    }
    await flushPromises()

    // Promote T1 -> T0 (server sets tier='T0', canUndo=true, hasEntailmentVerifiedT0Block=false)
    // ADR-0009: mastery MUST remain false and aria-label MUST remain "toggle fetched excerpt" until server T0 verification!
    convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']!.mockResolvedValueOnce({
      enabled: true,
      promoted: true,
      sourceId: 'fsrc_1',
      publicSourceId: opaqueId,
      sourceRevision: 2,
      voidRevision: 4,
      workspace: baseWorkspace({
        revision: 4,
        intentRevision: 2,
        stage: 'lesson',
        intent: {
          title: 'How CRISPR-Cas9 targets DNA',
          familiarity: 'Heard the terms',
          focus: 'Why Cas9 needs a PAM sequence',
        },
        sources: [makeSource({ tier: 'T0', canUndo: true, hasEntailmentVerifiedT0Block: false, revision: 2 })],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 1,
          candidateT1Count: 0,
          authoritativeT0SourceIds: ['fsrc_1'],
          authoritativeT0PublicSourceIds: [opaqueId],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
          canAwardMastery: false,
          t2Label: 'not source-checked',
        },
      }),
    })

    await wrapper.get(`[data-testid="inline-accept-source-${opaqueId}"]`).trigger('click')
    await flushPromises()

    expect(convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']).toHaveBeenCalledWith({
      folderlessVoidId: 'void_live_1',
      publicSourceId: opaqueId,
      sourceId: 'fsrc_1',
      expectedSourceRevision: 1,
      declaredTier: 'T1',
    })
    expect(wrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(true)
    expect(wrapper.get(`[data-testid="cite-pill-promoted-block-t1-${opaqueId}"]`).attributes('aria-label')).toBe(
      '[1] toggle fetched excerpt',
    )

    // Server later delivers entailment-verified T0 block -> mastery unlocks and verified T0 block renders!
    workspaceQueryData.value = {
      enabled: true,
      workspace: baseWorkspace({
        revision: 5,
        intentRevision: 2,
        stage: 'lesson',
        intent: {
          title: 'How CRISPR-Cas9 targets DNA',
          familiarity: 'Heard the terms',
          focus: 'Why Cas9 needs a PAM sequence',
        },
        sources: [makeSource({ tier: 'T0', canUndo: true, hasEntailmentVerifiedT0Block: true, revision: 3 })],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 1,
          candidateT1Count: 0,
          authoritativeT0SourceIds: ['fsrc_1'],
          authoritativeT0PublicSourceIds: [opaqueId],
          hasEntailmentVerifiedT0Block: true,
          masteryMeasurementAllowed: true,
          canAwardMastery: true,
          t2Label: 'not source-checked',
        },
      }),
    }
    await flushPromises()

    expect(wrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(false)
    expect(wrapper.find(`[data-testid="lesson-block-t0-block-t0-${opaqueId}"]`).exists()).toBe(true)
    expect(wrapper.get(`[data-testid="cite-pill-block-t0-${opaqueId}"]`).attributes('aria-label')).toBe(
      '[1] toggle verified passage',
    )

    // Open sources tray and Undo promotion -> calls undoDiscoveredSourcePromotion with expectedSourceRevision=3
    convexHandlers['learnPhaseGEmptyKb:undoDiscoveredSourcePromotion']!.mockResolvedValueOnce({
      enabled: true,
      undone: true,
      sourceId: 'fsrc_1',
      publicSourceId: opaqueId,
      sourceRevision: 4,
      voidRevision: 6,
      workspace: baseWorkspace({
        revision: 6,
        intentRevision: 2,
        stage: 'lesson',
        intent: {
          title: 'How CRISPR-Cas9 targets DNA',
          familiarity: 'Heard the terms',
          focus: 'Why Cas9 needs a PAM sequence',
        },
        sources: [makeSource({ tier: 'T1', canUndo: false, hasEntailmentVerifiedT0Block: false, revision: 4 })],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 0,
          candidateT1Count: 1,
          authoritativeT0SourceIds: [],
          authoritativeT0PublicSourceIds: [],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
          canAwardMastery: false,
          t2Label: 'not source-checked',
        },
      }),
    })

    await wrapper.get('[data-testid="provenance-inspect-sources-btn"]').trigger('click')
    await wrapper.get(`[data-testid="tray-undo-source-${opaqueId}"]`).trigger('click')
    await flushPromises()

    expect(convexHandlers['learnPhaseGEmptyKb:undoDiscoveredSourcePromotion']).toHaveBeenCalledWith({
      folderlessVoidId: 'void_live_1',
      publicSourceId: opaqueId,
      sourceId: 'fsrc_1',
      expectedSourceRevision: 3,
    })
    expect(wrapper.find('[data-testid="provenance-strip-not-measurable"]').exists()).toBe(true)
    expect(wrapper.find(`[data-testid="inline-accept-source-${opaqueId}"]`).exists()).toBe(true)
    wrapper.unmount()
  })

  it('resumes persisted Void via ?folderlessVoidId=, saves reflection, and truthfully handles open-assessment redaction', async () => {
    const opaqueId = 'cand:fedcba9876543210'
    createRoute.query.folderlessVoidId = 'void_reload_1'
    workspaceQueryData.value = {
      enabled: true,
      workspace: {
        voidId: 'void_reload_1',
        revision: 4,
        intentRevision: 1,
        lastDiscoveryIntentRevision: 1,
        stage: 'not-measurable',
        status: 'active',
        intent: {
          title: 'Cellular respiration',
          familiarity: 'Heard the terms',
          focus: 'ATP yield per glucose',
        },
        exploratoryReflection: 'Persisted reflection note from previous visit.',
        reflectionUpdatedAt: 1_700_000_005_000,
        sources: [
          {
            id: 'fsrc_reload_1',
            publicSourceId: opaqueId,
            tier: 'T1',
            originalTier: 'T1',
            canUndo: false,
            title: 'OpenStax Biology Ch. 7',
            displayHost: 'openstax.org',
            publicLocator: 'https://openstax.org/books/biology-2e/pages/7-1',
            attribution: 'OpenStax',
            rightsStatus: 'permitted',
            verifiedContentType: 'text/html',
            verifiedExcerpt: 'Glycolysis converts glucose into two pyruvate molecules.',
            hasEntailmentVerifiedT0Block: false,
            promotedAt: null,
            intentRevision: 1,
            revision: 1,
          },
        ],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 0,
          candidateT1Count: 1,
          authoritativeT0SourceIds: [],
          authoritativeT0PublicSourceIds: [],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
          canAwardMastery: false,
          t2Label: 'not source-checked',
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_005_000,
      },
    }

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    await nextTick()

    // Resumed stage, intent, and saved reflection from getFolderlessVoidWorkspace
    expect(wrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="empty-kb-void-title"]').text()).toBe('Cellular respiration')
    expect((wrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement).value).toBe(
      'Persisted reflection note from previous visit.',
    )
    expect(wrapper.find('[data-testid="not-measurable-reflection-saved"]').exists()).toBe(true)

    // Unsaved reflection typing MUST survive background reactive workspace pushes while draft is dirty!
    await wrapper.get('[data-testid="not-measurable-reflection-input"]').setValue('Unsaved in-progress typing...')
    await nextTick()
    expect(wrapper.find('[data-testid="not-measurable-reflection-saved"]').exists()).toBe(false)

    workspaceQueryData.value = {
      enabled: true,
      workspace: {
        ...(workspaceQueryData.value as { workspace: Record<string, unknown> }).workspace,
        revision: 5,
        exploratoryReflection: 'Persisted reflection note from previous visit.',
        reflectionUpdatedAt: 1_700_000_005_000,
      },
    }
    await flushPromises()
    await nextTick()
    expect((wrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement).value).toBe(
      'Unsaved in-progress typing...',
    )
    expect(wrapper.find('[data-testid="not-measurable-reflection-saved"]').exists()).toBe(false)

    // Save updated reflection -> calls saveFolderlessReflection with expectedRevision=5
    convexHandlers['learnPhaseGEmptyKb:saveFolderlessReflection']!.mockResolvedValueOnce({
      enabled: true,
      saved: true,
      voidId: 'void_reload_1',
      revision: 6,
      reflection: 'Updated reflection after review.',
      reflectionUpdatedAt: 1_700_000_010_000,
      workspace: {
        ...(workspaceQueryData.value as { workspace: Record<string, unknown> }).workspace,
        revision: 6,
        exploratoryReflection: 'Updated reflection after review.',
        reflectionUpdatedAt: 1_700_000_010_000,
      },
    })
    await wrapper.get('[data-testid="not-measurable-reflection-input"]').setValue('Updated reflection after review.')
    await wrapper.get('[data-testid="not-measurable-save-reflection-btn"]').trigger('click')
    await flushPromises()

    expect(convexHandlers['learnPhaseGEmptyKb:saveFolderlessReflection']).toHaveBeenCalledWith({
      folderlessVoidId: 'void_reload_1',
      expectedRevision: 5,
      reflection: 'Updated reflection after review.',
    })
    expect(wrapper.find('[data-testid="not-measurable-reflection-saved"]').exists()).toBe(true)

    // Even when dirty typing is present, open-assessment redaction MUST unconditionally clear and disable reflection
    await wrapper.get('[data-testid="not-measurable-reflection-input"]').setValue('Dirty note right before assessment opens')
    await nextTick()

    // Open-assessment redaction hides reflection & disables editing truthfully
    workspaceQueryData.value = {
      enabled: true,
      workspace: {
        ...(workspaceQueryData.value as { workspace: Record<string, unknown> }).workspace,
        revision: 7,
        exploratoryReflection: '',
        reflectionRedactedForAssessment: true,
        sources: [
          {
            id: 'fsrc_reload_1',
            publicSourceId: opaqueId,
            tier: 'T1',
            originalTier: 'T1',
            canUndo: false,
            title: 'OpenStax Biology Ch. 7',
            displayHost: 'openstax.org',
            publicLocator: 'https://openstax.org/books/biology-2e/pages/7-1',
            attribution: 'OpenStax',
            rightsStatus: 'permitted',
            verifiedContentType: 'text/html',
            verifiedExcerpt: '',
            excerptRedactedForAssessment: true,
            hasEntailmentVerifiedT0Block: false,
            promotedAt: null,
            intentRevision: 1,
            revision: 1,
          },
        ],
      },
    }
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="not-measurable-reflection-redacted"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement).value).toBe('')
    expect(wrapper.get('[data-testid="not-measurable-reflection-input"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="not-measurable-save-reflection-btn"]').attributes('disabled')).toBeDefined()

    // Excerpt redaction in lesson stage hides quote body truthfully
    const lessonWorkspace = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    workspaceQueryData.value = {
      enabled: true,
      workspace: {
        ...(workspaceQueryData.value as { workspace: Record<string, unknown> }).workspace,
        revision: 8,
        stage: 'lesson',
      },
    }
    await flushPromises()
    await nextTick()
    // Explicitly test ProvenanceLessonView redaction banner when excerptsRedacted=true
    const redactedLesson = mountWorkspace('lesson', { excerptsRedacted: true })
    expect(redactedLesson.find('[data-testid="provenance-assessment-redacted-notice"]').exists()).toBe(true)
    expect(redactedLesson.get('[data-testid="redacted-quote-block-t0-pam"]').text()).toContain('Excerpt hidden while an assessment is open')
    expect(redactedLesson.text()).not.toContain('HNH cleaves the complementary strand')

    redactedLesson.unmount()
    lessonWorkspace.unmount()
    wrapper.unmount()
  })

  it('handles discovery recovery states (budget/exhausted, timeout, rights), stale discovery cancellation, and live @upload-file', async () => {
    const emptyWorkspace = (revision = 1, overrides: Record<string, unknown> = {}) => ({
      voidId: 'void_rec_1',
      revision,
      intentRevision: 1,
      lastDiscoveryIntentRevision: null,
      stage: 'empty',
      status: 'active',
      intent: {
        title: 'Quantum tunneling basics',
        familiarity: 'First time seeing this',
        focus: 'Barrier width effect',
      },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources: [],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 0,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      ...overrides,
    })

    // 1. Exhausted / budget recovery
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValue({
      enabled: true,
      voidId: 'void_rec_1',
      created: true,
      revision: 1,
      workspace: emptyWorkspace(1),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 3,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'budget_exhausted' },
      reason: 'budget_exhausted',
    })

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Quantum tunneling basics')
    await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="recovery-panel-budget"]').exists()).toBe(true)

    // 2. Retry -> focus edit & familiarity-only edit during active discovery (cancel pre-await + relaunch pinned to updated.revision)
    let resolveStaleRun1!: (value: unknown) => void
    let resolveFocusRun2!: (value: unknown) => void
    let resolveFamiliarityRun3!: (value: unknown) => void
    let resolveUpdateIntent1!: (value: unknown) => void

    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveStaleRun1 = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFocusRun2 = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFamiliarityRun3 = resolve
      }))

    await wrapper.get('[data-testid="recovery-budget-retry-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

    // Branch A: Edit intent focus while discovery is pending -> cancels prior run BEFORE awaiting updateIntentMutation
    // so mid-save resolution of stale discovery cannot hijack stage or wipe out the editor / "Saved" notice!
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveUpdateIntent1 = resolve
      }),
    )
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('WKB approximation')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await nextTick()

    // Settle stale run 1 MID-SAVE (while updateFolderlessVoidIntent is still pending) -> MUST be ignored!
    resolveStaleRun1({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: 'cand:1111222233334444',
          title: 'Stale candidate that must be dropped',
          url: 'https://openstax.org/stale',
          snippet: 'Stale excerpt',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          attribution: 'OpenStax',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="void-intent-editor"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Stale candidate that must be dropped')

    // Now commit the focus edit (rev 2, A13 sources: []) -> immediately launches rev-2 discovery & shows "Saved"
    resolveUpdateIntent1({
      enabled: true,
      voidId: 'void_rec_1',
      revision: 2,
      intentRevision: 2,
      workspace: emptyWorkspace(2, {
        intentRevision: 2,
        intent: {
          title: 'Quantum tunneling basics',
          familiarity: 'First time seeing this',
          focus: 'WKB approximation',
        },
        sources: [],
      }),
    })
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="void-intent-saved"]').text()).toBe('Saved')
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_rec_1',
          expectedVoidRevision: 2,
        },
      }),
    )

    // Branch B: Edit ONLY familiarity during active rev-2 discovery -> cancels rev-2 BEFORE commit (preventing false
    // scope_changed_before_delivery timeout) and immediately relaunches rev-3 discovery which settles cleanly to 'lesson'!
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_rec_1',
      revision: 3,
      intentRevision: 2,
      workspace: emptyWorkspace(3, {
        intentRevision: 2,
        intent: {
          title: 'Quantum tunneling basics',
          familiarity: 'Applying in class',
          focus: 'WKB approximation',
        },
        sources: [],
      }),
    })
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-fam-applying-in-class"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(wrapper.get('[data-testid="void-intent-saved"]').text()).toBe('Saved')
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_rec_1',
          expectedVoidRevision: 3,
        },
      }),
    )

    // Superseded rev-2 discovery returning discovery_unavailable (scope_changed_before_delivery) MUST NOT show false timeout!
    resolveFocusRun2({
      ok: false,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'discovery_unavailable' },
      reason: 'discovery_unavailable',
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(false)

    // Fresh rev-3 discovery settles cleanly into 'lesson'!
    resolveFamiliarityRun3({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: 'cand:2222333344445555',
          title: 'WKB Tunneling Notes',
          url: 'https://openstax.org/wkb',
          snippet: 'WKB estimates transmission probability through smooth barriers.',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          attribution: 'OpenStax',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('WKB Tunneling Notes')

    // 2b. Timeout / thrown error from discoverSources -> recovery-panel-timeout without leaking raw error metadata
    delete createRoute.query.folderlessVoidId
    const timeoutWrapper = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(timeoutWrapper.vm.$router, 'replace').mockResolvedValue(undefined)
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_timeout_1',
      created: true,
      revision: 1,
      workspace: emptyWorkspace(1, { voidId: 'void_timeout_1' }),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockRejectedValueOnce(
      new Error('Provider timeout req_internal_777'),
    )
    await timeoutWrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Quantum tunneling basics')
    await timeoutWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(timeoutWrapper.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(true)
    expect(timeoutWrapper.text()).not.toContain('req_internal_777')
    timeoutWrapper.unmount()
    createRoute.query.folderlessVoidId = 'void_rec_1'

    // 3. Rights-withdrawn source routes to recovery-panel-rights
    workspaceQueryData.value = {
      enabled: true,
      workspace: emptyWorkspace(4, {
        stage: 'lesson',
        sources: [
          {
            id: 'fsrc_withdrawn',
            publicSourceId: 'cand:aaaa1111bbbb2222',
            tier: 'T1',
            originalTier: 'T1',
            canUndo: false,
            title: 'Withdrawn Publisher Note',
            displayHost: 'example.org',
            publicLocator: 'https://example.org/withdrawn',
            attribution: 'Example Publisher',
            rightsStatus: 'prohibited',
            rightsWithdrawn: true,
            verifiedContentType: 'text/html',
            verifiedExcerpt: '',
            hasEntailmentVerifiedT0Block: false,
            promotedAt: null,
            intentRevision: 2,
            revision: 2,
          },
        ],
      }),
    }
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="recovery-panel-rights"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="recovery-panel-rights"]').text()).toContain('Withdrawn Publisher Note')

    // 4. Live @upload-file creates a folder when empty-KB has 0 folders, resolves canonical MIME for .md / empty file.type,
    // and drops stale/unmounted uploads before calling createDocument!
    expect(resolveCanonicalEmptyKbUploadMimeType({ name: 'notes.md', type: '' })).toBe('text/markdown')
    expect(resolveCanonicalEmptyKbUploadMimeType({ name: 'notes.md', type: 'text/x-markdown' })).toBe('text/markdown')
    expect(resolveCanonicalEmptyKbUploadMimeType({ name: 'notes.md', type: 'application/octet-stream' })).toBe('text/markdown')
    expect(resolveCanonicalEmptyKbUploadMimeType({ name: 'photo.jpg', type: '' })).toBe('image/jpeg')
    expect(resolveCanonicalEmptyKbUploadMimeType({ name: 'README.txt', type: '' })).toBe('text/plain')
    expect(validateEmptyKbUploadFile(new File(['bin'], 'payload.exe', { type: 'application/octet-stream' })).ok).toBe(false)

    createFolders.value = []
    convexHandlers['folders:createFolder']!.mockResolvedValueOnce('folder_auto_1')
    convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-1')
    convexHandlers['documents:createDocument']!.mockResolvedValueOnce('doc_uploaded_1')
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ storageId: 'storage_abc_123' }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const fileInput = wrapper.get('[data-testid="empty-kb-file-upload-input"]').element as HTMLInputElement
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {})
    await wrapper.get('[data-testid="recovery-rights-upload-btn"]').trigger('click')
    expect(clickSpy).toHaveBeenCalledTimes(1)

    const studyMd = new File(['# Quantum Tunneling'], 'quantum-notes.md', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [studyMd], configurable: true })
    await wrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await flushPromises()
    await nextTick()

    expect(convexHandlers['folders:createFolder']).toHaveBeenCalledWith({
      name: 'Quantum tunneling basics',
      description: 'Created from folderless study workspace',
    })
    expect(convexHandlers['documents:generateUploadUrl']).toHaveBeenCalledWith({})
    expect(fetchMock).toHaveBeenCalledWith(
      'https://storage.convex.local/upload-1',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'text/markdown' },
        body: studyMd,
      }),
    )
    expect(convexHandlers['documents:createDocument']).toHaveBeenCalledWith({
      folderId: 'folder_auto_1',
      filename: 'quantum-notes.md',
      fileId: 'storage_abc_123',
      fileSize: studyMd.size,
    })
    expect(wrapper.get('[data-testid="empty-kb-upload-status"]').text()).toContain('Uploaded quantum-notes.md')

    // 4b. Unmounted/superseded upload MUST NOT call documents:createDocument when response.json() resolves late!
    let resolveLateUploadJson!: (value: { storageId: string }) => void
    convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-stale')
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => new Promise((resolve) => {
        resolveLateUploadJson = resolve
      }),
    })
    const staleDoc = new File(['stale'], 'stale.txt', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [staleDoc], configurable: true })
    await wrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await flushPromises()
    wrapper.unmount()

    resolveLateUploadJson({ storageId: 'storage_orphaned_999' })
    await flushPromises()
    expect(convexHandlers['documents:createDocument']).toHaveBeenCalledTimes(1)
  })

  it('recovers cleanly from dead/invalid ?folderlessVoidId= and completes full SPA route-change reset', async () => {
    const makeLiveWorkspace = (voidId: string, overrides: Record<string, unknown> = {}) => ({
      voidId,
      revision: 1,
      intentRevision: 1,
      lastDiscoveryIntentRevision: null,
      stage: 'empty',
      status: 'active',
      intent: {
        title: 'Linear algebra eigenvalues',
        familiarity: 'Heard the terms',
        focus: 'Characteristic polynomial',
      },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources: [],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 0,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      ...overrides,
    })

    // 1. Dead ?folderlessVoidId= where workspaceQuery returns { enabled: true, workspace: null }
    createRoute.query.folderlessVoidId = 'void_deleted_null'
    workspaceQueryData.value = null

    const nullWrapper = await mountSuspended(EmptyKbCreateEntry)
    const nullReplaceSpy = vi.spyOn(nullWrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    workspaceQueryData.value = { enabled: true, workspace: null }
    await flushPromises()
    await nextTick()

    expect(nullReplaceSpy).toHaveBeenCalled()
    expect(createRoute.query.folderlessVoidId).toBeUndefined()

    // Clear stale mock query payload before subscribing to the newly created Void
    workspaceQueryData.value = null

    // Submitting now creates a fresh Void without passing the dead folderlessVoidId
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_fresh_after_null',
      created: true,
      revision: 1,
      workspace: makeLiveWorkspace('void_fresh_after_null'),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await nullWrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Linear algebra eigenvalues')
    await nullWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()

    const firstCreateCall = convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mock.calls[0]?.[0] as Record<string, unknown>
    expect(firstCreateCall.folderlessVoidId).toBeUndefined()
    expect(createRoute.query.folderlessVoidId).toBe('void_fresh_after_null')
    nullWrapper.unmount()

    // 2. Invalid ?folderlessVoidId= catching Convex v.id validation error in ensureVoidForIntent -> strips URL, rotates draft key, creates fresh Void!
    workspaceQueryData.value = null
    createRoute.query.folderlessVoidId = 'malformed_void_id'

    const invalidWrapper = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(invalidWrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockRejectedValueOnce(
      new Error('ArgumentValidationError: Value does not match validator. Path: .folderlessVoidId Validator: v.id("phaseGFolderlessVoids")'),
    )
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_fresh_after_invalid',
      created: true,
      revision: 1,
      workspace: makeLiveWorkspace('void_fresh_after_invalid'),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })

    await invalidWrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Linear algebra eigenvalues')
    await invalidWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(createRoute.query.folderlessVoidId).toBe('void_fresh_after_invalid')
    expect(invalidWrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)
    expect(invalidWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)

    // 3. SPA route-change reset when ?folderlessVoidId is removed (e.g. navigating back to clean /app/learn/create):
    // bumps mutationEpoch (cancelling in-flight mutations), resets stage to 'empty', clears reflection & intent, rotates clientDraftKey!
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeLiveWorkspace('void_fresh_after_invalid', {
        revision: 4,
        stage: 'not-measurable',
        exploratoryReflection: 'Old Void reflection that must clear on route reset.',
        reflectionUpdatedAt: 1_700_000_020_000,
      }),
    }
    await flushPromises()
    await nextTick()
    expect((invalidWrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement).value).toBe(
      'Old Void reflection that must clear on route reset.',
    )

    // Start an in-flight reflection save before clearing route.query.folderlessVoidId
    let resolveStaleReflectionSave!: (value: unknown) => void
    convexHandlers['learnPhaseGEmptyKb:saveFolderlessReflection']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStaleReflectionSave = resolve
      }),
    )
    await invalidWrapper.get('[data-testid="not-measurable-save-reflection-btn"]').trigger('click')
    await nextTick()

    // Navigate SPA route back to clean /app/learn/create (remove folderlessVoidId)
    workspaceQueryData.value = null
    delete createRoute.query.folderlessVoidId
    await flushPromises()
    await nextTick()

    expect(invalidWrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect((invalidWrapper.get('[data-testid="empty-kb-topic-input"]').element as HTMLInputElement).value).toBe('')

    // Late resolution of pre-reset reflection mutation MUST be dropped (mutationEpoch was bumped)!
    resolveStaleReflectionSave({
      enabled: true,
      saved: true,
      voidId: 'void_fresh_after_invalid',
      revision: 5,
      workspace: makeLiveWorkspace('void_fresh_after_invalid', {
        revision: 5,
        stage: 'not-measurable',
        exploratoryReflection: 'Stale reflection after route reset',
        reflectionUpdatedAt: 1_700_000_030_000,
      }),
    })
    await flushPromises()
    await nextTick()
    expect(invalidWrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)

    // Starting a new Void after SPA reset uses a rotated clientDraftKey (different from before!)
    const prevDraftKey = (convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mock.calls.at(-1)?.[0] as Record<string, unknown>).clientDraftKey
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_brand_new_after_reset',
      created: true,
      revision: 1,
      workspace: makeLiveWorkspace('void_brand_new_after_reset', {
        intent: { title: 'Fresh topic after SPA reset', familiarity: 'Heard the terms', focus: '' },
      }),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await invalidWrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Fresh topic after SPA reset')
    await invalidWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()

    const nextCreateCall = convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(nextCreateCall.clientDraftKey).not.toBe(prevDraftKey)
    expect(nextCreateCall.folderlessVoidId).toBeUndefined()
    invalidWrapper.unmount()
  })

  it('recovers from workspaceQuery.error on malformed ?folderlessVoidId= via useLearnDeepLinkQuery without unhandled rejection', async () => {
    const unhandledRejections: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    const unsubscribeSpy = vi.fn()
    let emitQueryError!: (cause: unknown) => void
    const onUpdateSpy = vi.fn((
      _query: unknown,
      _args: unknown,
      _onSuccess: (value: unknown) => void,
      onError?: (cause: unknown) => void,
    ) => {
      emitQueryError = (cause: unknown) => onError?.(cause)
      return unsubscribeSpy
    })

    createRoute.query.folderlessVoidId = 'bad_table_id'
    const wrapper = await mountSuspended(EmptyKbCreateEntry, {
      global: {
        provide: {
          [CONVEX_INJECTION_KEY as symbol]: {
            onUpdate: onUpdateSpy,
          },
        },
      },
    })
    const replaceSpy = vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    try {
      emitQueryError(new Error('Unable to decode ID "bad_table_id" from table "courses"'))
      await flushPromises()
      await nextTick()

      // Subscription attached explicit onError callback, caught invalid ID without unhandledRejection,
      // unsubscribed immediately when folderlessVoidId cleared, and stripped ?folderlessVoidId= from URL
      expect(onUpdateSpy).toHaveBeenCalledTimes(1)
      expect(unsubscribeSpy).toHaveBeenCalledTimes(1)
      expect(replaceSpy).toHaveBeenCalled()
      expect(createRoute.query.folderlessVoidId).toBeUndefined()
      expect(unhandledRejections).toHaveLength(0)
      expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)

      // Submitting after error recovery creates a clean Void without passing the malformed ID
      convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
        enabled: true,
        voidId: 'void_after_query_error',
        created: true,
        revision: 1,
        workspace: {
          voidId: 'void_after_query_error',
          revision: 1,
          intentRevision: 1,
          lastDiscoveryIntentRevision: null,
          stage: 'empty',
          status: 'active',
          intent: { title: 'Enzyme kinetics', familiarity: 'Heard the terms', focus: '' },
          exploratoryReflection: '',
          reflectionUpdatedAt: null,
          sources: [],
          provenance: {
            policyVersion: 'learn-v2.phase-g-provenance.v1',
            acceptedT0Count: 0,
            candidateT1Count: 0,
            authoritativeT0SourceIds: [],
            authoritativeT0PublicSourceIds: [],
            hasEntailmentVerifiedT0Block: false,
            masteryMeasurementAllowed: false,
            canAwardMastery: false,
            t2Label: 'not source-checked',
          },
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
        },
      })
      convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
        ok: true,
        enabled: true,
        policyVersion: 'learn-v2.phase-g-waterfall.v1',
        coverageMet: false,
        coverageThreshold: 1,
        verifiedCoverageCount: 0,
        candidates: [],
        allowLabelledT2Teaching: true,
        t2FallbackNotice: null,
      })

      await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Enzyme kinetics')
      await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
      await flushPromises()
      await nextTick()

      const createCall = convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mock.calls[0]?.[0] as Record<string, unknown>
      expect(createCall.folderlessVoidId).toBeUndefined()
      expect(createRoute.query.folderlessVoidId).toBe('void_after_query_error')
    }
    finally {
      wrapper.unmount()
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('resets actionEpoch, actionBusy, UI, and drops stale resolved/rejected mutations across void_A -> void_B and void_A -> clean SPA switches', async () => {
    const sourceAId = 'cand:aaaa000011112222'
    const sourceBId = 'cand:bbbb000033334444'
    const makeWorkspace = (
      voidId: string,
      title: string,
      sourceId: string,
      sourceTitle: string,
      reflection: string,
      stage: 'lesson' | 'not-measurable' = 'lesson',
    ) => ({
      voidId,
      revision: 2,
      intentRevision: 1,
      lastDiscoveryIntentRevision: 1,
      stage,
      status: 'active',
      intent: { title, familiarity: 'Heard the terms', focus: `${title} focus` },
      exploratoryReflection: reflection,
      reflectionUpdatedAt: reflection ? 1_700_000_001_000 : null,
      sources: [
        {
          id: `fsrc_${voidId}`,
          publicSourceId: sourceId,
          tier: 'T1',
          originalTier: 'T1',
          canUndo: false,
          title: sourceTitle,
          displayHost: 'openstax.org',
          publicLocator: `https://openstax.org/${voidId}`,
          attribution: 'OpenStax',
          rightsStatus: 'permitted',
          verifiedContentType: 'text/html',
          verifiedExcerpt: `Verified excerpt for ${title}.`,
          hasEntailmentVerifiedT0Block: false,
          promotedAt: null,
          intentRevision: 1,
          revision: 1,
        },
      ],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 1,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    })

    createRoute.query.folderlessVoidId = 'void_A'
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace('void_A', 'Void A Genetics', sourceAId, 'OpenStax Genetics A', 'Reflection A'),
    }

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="empty-kb-void-title"]').text()).toBe('Void A Genetics')
    expect(wrapper.find(`[data-testid="inline-accept-source-${sourceAId}"]`).exists()).toBe(true)

    // 1. Start an in-flight promote mutation on void_A, then switch SPA route to void_B BEFORE it settles
    let rejectStalePromote!: (err: Error) => void
    convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']!.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectStalePromote = reject
      }),
    )
    await wrapper.get(`[data-testid="inline-accept-source-${sourceAId}"]`).trigger('click')
    await nextTick()

    // Switch SPA route from void_A -> void_B while promote is still in flight
    workspaceQueryData.value = null
    createRoute.query.folderlessVoidId = 'void_B'
    await flushPromises()
    await nextTick()

    // Immediately resets out of void_A lesson so void_A UI/sources never stay mounted under void_B!
    expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Void A Genetics')
    expect(wrapper.text()).not.toContain('OpenStax Genetics A')
    // actionBusy was cleared on reset (typing a topic enables start discovery instead of staying stuck busy)
    await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Check unlocked after reset')
    await nextTick()
    expect(wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').attributes('disabled')).toBeUndefined()

    // Late REJECTION of void_A promote MUST NOT stamp a bogus role="alert" on void_B!
    rejectStalePromote(new Error('Stale promote failure from void_A'))
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)

    // Hydrate void_B workspace
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace('void_B', 'Void B Thermodynamics', sourceBId, 'OpenStax Thermo B', 'Reflection B'),
    }
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="empty-kb-void-title"]').text()).toBe('Void B Thermodynamics')
    expect(wrapper.find(`[data-testid="inline-accept-source-${sourceBId}"]`).exists()).toBe(true)

    // 2. Start an in-flight saveIntent mutation on void_B, then reset SPA route void_B -> clean BEFORE it resolves!
    let resolveStaleIntent!: (value: unknown) => void
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStaleIntent = resolve
      }),
    )
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Stale Void B Edited Focus')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await nextTick()

    workspaceQueryData.value = null
    delete createRoute.query.folderlessVoidId
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="empty-kb-topic-input"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('[data-testid="empty-kb-focus-input"]').element as HTMLInputElement).value).toBe('')

    // Late RESOLUTION of void_B saveIntent MUST NOT overwrite local voidIntent on the clean route!
    resolveStaleIntent({
      enabled: true,
      voidId: 'void_B',
      revision: 3,
      intentRevision: 2,
      workspace: makeWorkspace('void_B', 'Void B Thermodynamics', sourceBId, 'OpenStax Thermo B', 'Reflection B'),
    })
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="empty-kb-topic-input"]').element as HTMLInputElement).value).toBe('')
    expect((wrapper.get('[data-testid="empty-kb-focus-input"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)

    // 3. Verify late REJECTION of saveReflection on void_B -> clean also produces zero bogus alert
    createRoute.query.folderlessVoidId = 'void_B'
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace('void_B', 'Void B Thermodynamics', sourceBId, 'OpenStax Thermo B', 'Reflection B', 'not-measurable'),
    }
    await flushPromises()
    await nextTick()

    let rejectStaleReflection!: (err: Error) => void
    convexHandlers['learnPhaseGEmptyKb:saveFolderlessReflection']!.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectStaleReflection = reject
      }),
    )
    await wrapper.get('[data-testid="not-measurable-save-reflection-btn"]').trigger('click')
    await nextTick()

    workspaceQueryData.value = null
    delete createRoute.query.folderlessVoidId
    await flushPromises()
    await nextTick()

    rejectStaleReflection(new Error('Stale reflection network error'))
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('never strands stage=discovery when saveIntent fails during active discovery (hydrates rev-2 lesson or relaunches discovery)', async () => {
    const opaqueId = 'cand:cccc000055556666'
    const makeWorkspace = (revision: number, stage: 'empty' | 'lesson', sources: unknown[] = []) => ({
      voidId: 'void_conflict_1',
      revision,
      intentRevision: 1,
      lastDiscoveryIntentRevision: stage === 'lesson' ? 1 : null,
      stage,
      status: 'active',
      intent: { title: 'Fourier transforms', familiarity: 'Heard the terms', focus: 'Frequency domain' },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources,
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: sources.length,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    })

    const lessonSource = {
      id: 'fsrc_conflict_1',
      publicSourceId: opaqueId,
      tier: 'T1',
      originalTier: 'T1',
      canUndo: false,
      title: 'OpenStax Signal Analysis',
      displayHost: 'openstax.org',
      publicLocator: 'https://openstax.org/signals',
      attribution: 'OpenStax',
      rightsStatus: 'permitted',
      verifiedContentType: 'text/html',
      verifiedExcerpt: 'The Fourier transform decomposes a signal into constituent frequencies.',
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      intentRevision: 1,
      revision: 1,
    }

    // Subcase A: updateIntentMutation rejects with revision conflict AFTER workspaceQuery already delivered rev-2 lesson
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_conflict_1',
      created: true,
      revision: 1,
      workspace: makeWorkspace(1, 'empty'),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockImplementationOnce(
      () => new Promise(() => {}),
    )

    const wrapperA = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(wrapperA.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    await wrapperA.get('[data-testid="empty-kb-topic-input"]').setValue('Fourier transforms')
    await wrapperA.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(wrapperA.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

    let rejectConflict!: (err: Error) => void
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectConflict = reject
      }),
    )

    await wrapperA.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapperA.get('[data-testid="void-intent-focus-input"]').setValue('Discrete FFT')
    await wrapperA.get('[data-testid="void-intent-editor"]').trigger('submit')
    await nextTick()

    // Reactive workspace delivers rev-2 lesson while intent save is pending
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace(2, 'lesson', [lessonSource]),
    }
    await flushPromises()

    // Intent mutation rejects with revision conflict -> MUST hydrate into rev-2 lesson (not strand on discovery!)
    rejectConflict(new Error('Folderless Void revision conflict'))
    await flushPromises()
    await nextTick()

    expect(wrapperA.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapperA.text()).toContain('OpenStax Signal Analysis')
    expect(wrapperA.get('[data-testid="empty-kb-action-error"]').text()).toBe('Could not save your Void intent.')
    wrapperA.unmount()

    // Subcase B: updateIntentMutation rejects with validation error while server is still rev-1 empty -> relaunches discovery
    workspaceQueryData.value = null
    delete createRoute.query.folderlessVoidId
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_conflict_2',
      created: true,
      revision: 1,
      workspace: { ...makeWorkspace(1, 'empty'), voidId: 'void_conflict_2' },
    })
    let resolveRelaunchedDiscovery!: (value: unknown) => void
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRelaunchedDiscovery = resolve
      }))
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockRejectedValueOnce(
      new Error('Validation error: focus too long'),
    )

    const wrapperB = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(wrapperB.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    await wrapperB.get('[data-testid="empty-kb-topic-input"]').setValue('Fourier transforms')
    await wrapperB.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()
    expect(wrapperB.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

    await wrapperB.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapperB.get('[data-testid="void-intent-focus-input"]').setValue('Too long focus')
    await wrapperB.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()

    // Discovery was relaunched on rev 1 so stage can settle cleanly to lesson!
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_conflict_2',
          expectedVoidRevision: 1,
        },
      }),
    )
    resolveRelaunchedDiscovery({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: opaqueId,
          title: 'OpenStax Signal Analysis',
          url: 'https://openstax.org/signals',
          snippet: 'The Fourier transform decomposes a signal into constituent frequencies.',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          attribution: 'OpenStax',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    await nextTick()

    expect(wrapperB.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapperB.text()).toContain('OpenStax Signal Analysis')
    wrapperB.unmount()
  })

  it('resets upload state and bumps uploadEpoch across SPA route reset / Void switch so uploads never cross-contaminate folders', async () => {
    const makeVoid = (voidId: string, title: string) => ({
      voidId,
      revision: 2,
      intentRevision: 1,
      lastDiscoveryIntentRevision: 1,
      stage: 'not-measurable',
      status: 'active',
      intent: { title, familiarity: 'Heard the terms', focus: '' },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources: [],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 0,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    })

    createFolders.value = []
    createRoute.query.folderlessVoidId = 'void_upload_A'
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeVoid('void_upload_A', 'Void A Organic Chemistry'),
    }

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    await nextTick()

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ storageId: 'storage_a_1' }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    // 1. Upload file on Void A -> auto-creates folder_a
    convexHandlers['folders:createFolder']!.mockResolvedValueOnce('folder_a')
    convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-a')
    convexHandlers['documents:createDocument']!.mockResolvedValueOnce('doc_a_1')

    const fileInput = wrapper.get('[data-testid="empty-kb-file-upload-input"]').element as HTMLInputElement
    const fileA = new File(['organic notes'], 'organic-a.md', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [fileA], configurable: true })
    await wrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await flushPromises()
    await nextTick()

    expect(convexHandlers['folders:createFolder']).toHaveBeenCalledWith({
      name: 'Void A Organic Chemistry',
      description: 'Created from folderless study workspace',
    })
    expect(convexHandlers['documents:createDocument']).toHaveBeenCalledWith(
      expect.objectContaining({ folderId: 'folder_a', filename: 'organic-a.md' }),
    )
    expect(wrapper.get('[data-testid="empty-kb-upload-status"]').text()).toContain('Uploaded organic-a.md')

    // 2. Start a second upload on Void A that stalls mid-upload, then SPA-switch to Void B -> must abort & clear banner!
    let resolveAbandonedUploadUrl!: (url: string) => void
    convexHandlers['documents:generateUploadUrl']!.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveAbandonedUploadUrl = resolve
      }),
    )
    const abandonedFile = new File(['abandoned'], 'abandoned-a.md', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [abandonedFile], configurable: true })
    await wrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await nextTick()
    expect(wrapper.find('[data-testid="empty-kb-upload-busy"]').exists()).toBe(true)

    // SPA switch void_upload_A -> void_upload_B
    workspaceQueryData.value = null
    createRoute.query.folderlessVoidId = 'void_upload_B'
    await flushPromises()
    await nextTick()

    // Old upload banner & busy indicator cleared immediately
    expect(wrapper.find('[data-testid="empty-kb-upload-busy"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="empty-kb-upload-status"]').exists()).toBe(false)

    // Abandoned upload resolves late -> MUST NOT fetch or call createDocument!
    resolveAbandonedUploadUrl('https://storage.convex.local/upload-abandoned')
    await flushPromises()
    expect(convexHandlers['documents:createDocument']).toHaveBeenCalledTimes(1)

    // 3. Hydrate Void B and upload a file -> MUST create folder_b for Void B instead of reusing folder_a!
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeVoid('void_upload_B', 'Void B Macroeconomics'),
    }
    await flushPromises()
    await nextTick()

    convexHandlers['folders:createFolder']!.mockResolvedValueOnce('folder_b')
    convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-b')
    convexHandlers['documents:createDocument']!.mockResolvedValueOnce('doc_b_1')
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ storageId: 'storage_b_1' }),
    })

    const fileB = new File(['macro notes'], 'macro-b.md', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [fileB], configurable: true })
    await wrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await flushPromises()
    await nextTick()

    expect(convexHandlers['folders:createFolder']).toHaveBeenLastCalledWith({
      name: 'Void B Macroeconomics',
      description: 'Created from folderless study workspace',
    })
    expect(convexHandlers['documents:createDocument']).toHaveBeenLastCalledWith(
      expect.objectContaining({ folderId: 'folder_b', filename: 'macro-b.md' }),
    )
    expect(wrapper.get('[data-testid="empty-kb-upload-status"]').text()).toContain('Uploaded macro-b.md to Void B Macroeconomics')
    wrapper.unmount()
  })

  it('keeps actionEpoch synchronized when workspaceQuery.error or workspace:null resets an unhydrated cold-start submit', async () => {
    const makeFreshWorkspace = (voidId: string, title: string, focus: string) => ({
      voidId,
      revision: 1,
      intentRevision: 1,
      lastDiscoveryIntentRevision: null,
      stage: 'empty',
      status: 'active',
      intent: { title, familiarity: 'Heard the terms', focus },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources: [],
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: 0,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    })

    // Probe 1A: malformed ?folderlessVoidId= triggers workspaceQuery.error while submit is pending
    let emitQueryError!: (cause: unknown) => void
    const onUpdateSpy = vi.fn((
      _query: unknown,
      _args: unknown,
      _onSuccess: (value: unknown) => void,
      onError?: (cause: unknown) => void,
    ) => {
      emitQueryError = (cause: unknown) => onError?.(cause)
      return vi.fn()
    })

    createRoute.query.folderlessVoidId = 'bad_cold_start_id'
    const wrapperError = await mountSuspended(EmptyKbCreateEntry, {
      global: {
        provide: {
          [CONVEX_INJECTION_KEY as symbol]: {
            onUpdate: onUpdateSpy,
          },
        },
      },
    })
    vi.spyOn(wrapperError.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    let rejectPendingUpdateA!: (err: Error) => void
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectPendingUpdateA = reject
      }),
    )

    await wrapperError.get('[data-testid="empty-kb-topic-input"]').setValue('Photosynthesis pathways')
    await wrapperError.get('[data-testid="empty-kb-focus-input"]').setValue('Calvin cycle')
    await wrapperError.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await nextTick()

    // While submit mutation is still in flight, workspaceQuery.error resets the dead cold-start ID
    emitQueryError(new Error('Unable to decode ID "bad_cold_start_id" from table "phaseGFolderlessVoids"'))
    await flushPromises()
    await nextTick()

    expect(createRoute.query.folderlessVoidId).toBeUndefined()
    expect(wrapperError.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect((wrapperError.get('[data-testid="empty-kb-topic-input"]').element as HTMLInputElement).value).toBe('Photosynthesis pathways')
    expect((wrapperError.get('[data-testid="empty-kb-focus-input"]').element as HTMLInputElement).value).toBe('Calvin cycle')
    expect(wrapperError.get('[data-testid="empty-kb-start-discovery-btn"]').attributes('disabled')).toBeUndefined()

    // Now the stale in-flight mutation rejects -> MUST NOT strand stage='discovery' with 0 discovery calls!
    rejectPendingUpdateA(new Error('ArgumentValidationError: Invalid folderlessVoidId'))
    await flushPromises()
    await nextTick()

    expect(wrapperError.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(wrapperError.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(false)
    expect(wrapperError.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)
    expect(convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']).not.toHaveBeenCalled()
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).not.toHaveBeenCalled()

    // Learner can immediately resubmit their preserved draft to create a clean Void
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_fresh_probe_1a',
      created: true,
      revision: 1,
      workspace: makeFreshWorkspace('void_fresh_probe_1a', 'Photosynthesis pathways', 'Calvin cycle'),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: false,
      coverageThreshold: 1,
      verifiedCoverageCount: 0,
      candidates: [],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })

    await wrapperError.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']).toHaveBeenCalledTimes(1)
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenCalledTimes(1)
    expect(createRoute.query.folderlessVoidId).toBe('void_fresh_probe_1a')
    expect(wrapperError.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    wrapperError.unmount()

    // Probe 1B: deleted ?folderlessVoidId= returns { enabled: true, workspace: null } while submit is pending
    workspaceQueryData.value = null
    createRoute.query.folderlessVoidId = 'void_deleted_cold_start'
    const wrapperNull = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(wrapperNull.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    let rejectPendingUpdateB!: (err: Error) => void
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectPendingUpdateB = reject
      }),
    )

    await wrapperNull.get('[data-testid="empty-kb-topic-input"]').setValue('Thermodynamics entropy')
    await wrapperNull.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await nextTick()

    workspaceQueryData.value = { enabled: true, workspace: null }
    await flushPromises()
    await nextTick()

    expect(createRoute.query.folderlessVoidId).toBeUndefined()
    expect(wrapperNull.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect((wrapperNull.get('[data-testid="empty-kb-topic-input"]').element as HTMLInputElement).value).toBe('Thermodynamics entropy')
    expect(wrapperNull.get('[data-testid="empty-kb-start-discovery-btn"]').attributes('disabled')).toBeUndefined()

    rejectPendingUpdateB(new Error('Folderless Void not found'))
    await flushPromises()
    await nextTick()

    expect(wrapperNull.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(wrapperNull.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(false)
    expect(wrapperNull.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)
    expect(convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']).toHaveBeenCalledTimes(1)
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenCalledTimes(1)
    wrapperNull.unmount()
  })

  it('prevents reconcileInterruptedDiscovery from regressing voidRevision or resurrecting A13-purged sources from stale cached workspaceQuery.data', async () => {
    const staleSourceId = 'cand:dddd000011112222'
    const freshSourceId = 'cand:eeee000033334444'
    const staleRev2Source = {
      id: 'fsrc_stale_rev2',
      publicSourceId: staleSourceId,
      tier: 'T1',
      originalTier: 'T1',
      canUndo: false,
      title: 'OpenStax Stale Rev2 Source',
      displayHost: 'openstax.org',
      publicLocator: 'https://openstax.org/stale-rev2',
      attribution: 'OpenStax',
      rightsStatus: 'permitted',
      verifiedContentType: 'text/html',
      verifiedExcerpt: 'Old topic excerpt purged by A13 focus edit.',
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      intentRevision: 1,
      revision: 1,
    }

    const makeWorkspace = (
      revision: number,
      intentRevision: number,
      stage: 'empty' | 'lesson',
      focus: string,
      sources: unknown[] = [],
    ) => ({
      voidId: 'void_a13_probe2',
      revision,
      intentRevision,
      lastDiscoveryIntentRevision: stage === 'lesson' ? intentRevision : null,
      stage,
      status: 'active',
      intent: { title: 'Electromagnetism', familiarity: 'Heard the terms', focus },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources,
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: sources.length,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_002_000,
    })

    // Start hydrated on rev-2 lesson with T1 source cached in workspaceQuery.data
    createRoute.query.folderlessVoidId = 'void_a13_probe2'
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace(2, 1, 'lesson', 'Gauss law', [staleRev2Source]),
    }

    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('OpenStax Stale Rev2 Source')

    // Step 1: A13 focus edit succeeds -> server advances to rev 3 (stage='empty', sources: [])
    // while workspaceQuery.data still holds stale cached rev 2 (stage='lesson', [staleRev2Source])!
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_a13_probe2',
      revision: 3,
      intentRevision: 2,
      workspace: makeWorkspace(3, 2, 'empty', 'Maxwell displacement current', []),
    })
    let resolveRelaunchedRev3!: (value: unknown) => void
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRelaunchedRev3 = resolve
      }))

    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Maxwell displacement current')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('OpenStax Stale Rev2 Source')
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_a13_probe2',
          expectedVoidRevision: 3,
        },
      }),
    )

    // Step 2: Subsequent edit during rev-3 discovery FAILS while workspaceQuery.data STILL holds cached rev-2 lesson
    convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockRejectedValueOnce(
      new Error('Validation error: transient failure'),
    )
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Failing focus edit')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()
    await nextTick()

    // Must NOT regress voidRevision 3 -> 2, revert intent, or resurrect stale rev-2 source!
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('OpenStax Stale Rev2 Source')
    expect(wrapper.text()).not.toContain('Gauss law')
    expect(wrapper.get('[data-testid="empty-kb-action-error"]').text()).toBe('Could not save your Void intent.')
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenCalledTimes(2)
    expect(convexHandlers['learnPhaseGDiscoveryAction:discoverSources']).toHaveBeenLastCalledWith(
      expect.objectContaining({
        teachingScope: {
          kind: 'folderless_first_lesson',
          folderlessVoidId: 'void_a13_probe2',
          expectedVoidRevision: 3,
        },
      }),
    )

    // Relaunched rev-3 discovery settles cleanly into lesson with fresh rev-3 source and rev-3 intent intact
    resolveRelaunchedRev3({
      ok: true,
      enabled: true,
      policyVersion: 'learn-v2.phase-g-waterfall.v1',
      coverageMet: true,
      coverageThreshold: 1,
      verifiedCoverageCount: 1,
      candidates: [
        {
          id: freshSourceId,
          title: 'OpenStax Fresh Rev3 Source',
          url: 'https://openstax.org/fresh-rev3',
          snippet: 'Displacement current completes Ampere-Maxwell law.',
          provenanceTier: 'T1',
          sourceRevision: 1,
          rightsStatus: 'permitted',
          attribution: 'OpenStax',
        },
      ],
      allowLabelledT2Teaching: true,
      t2FallbackNotice: null,
    })
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Maxwell displacement current')
    expect(wrapper.text()).not.toContain('Gauss law')
    expect(wrapper.text()).toContain('OpenStax Fresh Rev3 Source')
    expect(wrapper.text()).not.toContain('OpenStax Stale Rev2 Source')
    wrapper.unmount()
  })

  it('does not self-cancel live discoverSources on its own commit-before-return workspace push, preserves allowLabelledT2Teaching=false and focus handoff, and still hydrates on external supersession', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const sourceId = 'cand:1234567890abcdef'

    const makeWorkspace = (
      revision: number,
      stage: 'empty' | 'lesson' | 'not-measurable',
      sources: unknown[] = [],
    ) => ({
      voidId: 'void_commit_before_return',
      revision,
      intentRevision: 1,
      lastDiscoveryIntentRevision: stage === 'empty' ? null : 1,
      stage,
      status: 'active',
      intent: { title: 'Enzyme inhibition', familiarity: 'Heard the terms', focus: 'Competitive vs noncompetitive' },
      exploratoryReflection: '',
      reflectionUpdatedAt: null,
      sources,
      provenance: {
        policyVersion: 'learn-v2.phase-g-provenance.v1',
        acceptedT0Count: 0,
        candidateT1Count: sources.length,
        authoritativeT0SourceIds: [],
        authoritativeT0PublicSourceIds: [],
        hasEntailmentVerifiedT0Block: false,
        masteryMeasurementAllowed: false,
        canAwardMastery: false,
        t2Label: 'not source-checked',
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
    })

    const persistedT1 = {
      id: 'fsrc_commit_1',
      publicSourceId: sourceId,
      tier: 'T1',
      originalTier: 'T1',
      canUndo: false,
      title: 'OpenStax Enzyme Kinetics',
      displayHost: 'openstax.org',
      publicLocator: 'https://openstax.org/enzyme-kinetics',
      attribution: 'OpenStax',
      rightsStatus: 'permitted',
      verifiedContentType: 'text/html',
      verifiedExcerpt: 'Competitive inhibitors bind the active site and increase apparent Km.',
      hasEntailmentVerifiedT0Block: false,
      promotedAt: null,
      intentRevision: 1,
      revision: 1,
    }

    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: 'void_commit_before_return',
      created: true,
      revision: 1,
      workspace: makeWorkspace(1, 'empty'),
    })

    let resolveRun1!: (value: unknown) => void
    let resolveRun2!: (value: unknown) => void
    let resolveRun3!: (value: unknown) => void
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRun1 = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRun2 = resolve
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveRun3 = resolve
      }))

    const wrapper = await mountSuspended(EmptyKbCreateEntry, { attachTo: host })
    vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    try {
      // Subcase 1: Convex commits rev 2 (stage='not-measurable') BEFORE discoverSources returns
      // { ok: true, candidates: [], t2FallbackNotice: { reason: 'discovery_unavailable' } }.
      await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue('Enzyme inhibition')
      await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

      // Move focus inside discovery view so stage transition orphans it unless focus handoff runs
      ;(wrapper.get('[data-testid="discovery-continue-lesson-btn"]').element as HTMLElement).focus()

      // Reactive push arrives BEFORE action RPC resolves!
      workspaceQueryData.value = {
        enabled: true,
        workspace: makeWorkspace(2, 'not-measurable', []),
      }
      await flushPromises()
      await nextTick()

      // Must remain in discovery while action is still returning (no self-cancellation!)
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

      // Action now resolves with ok: true + t2FallbackNotice.reason='discovery_unavailable'
      resolveRun1({
        ok: true,
        enabled: true,
        policyVersion: 'learn-v2.phase-g-waterfall.v1',
        coverageMet: false,
        coverageThreshold: 1,
        verifiedCoverageCount: 0,
        candidates: [],
        allowLabelledT2Teaching: true,
        t2FallbackNotice: {
          tier: 'T2',
          label: 'not source-checked',
          reason: 'discovery_unavailable',
        },
      })
      await flushPromises()
      await nextTick()

      // Routes cleanly to State 5 DiscoveryRecoveryView (timeout) with Retry button + heading focus!
      expect(wrapper.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="recovery-timeout-retry-btn"]').exists()).toBe(true)
      expect(document.activeElement).toBe(wrapper.get('[data-testid="empty-kb-void-title"]').element)

      // Subcase 2: Retry discovery -> Convex commits rev 3 (stage='lesson') BEFORE discoverSources returns
      // { ok: true, coverageMet: true, allowLabelledT2Teaching: false }.
      convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
        enabled: true,
        voidId: 'void_commit_before_return',
        created: false,
        revision: 2,
        workspace: makeWorkspace(2, 'not-measurable', []),
      })
      await wrapper.get('[data-testid="recovery-timeout-retry-btn"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

      ;(wrapper.get('[data-testid="discovery-continue-lesson-btn"]').element as HTMLElement).focus()

      // Reactive push arrives BEFORE action RPC resolves
      workspaceQueryData.value = {
        enabled: true,
        workspace: makeWorkspace(3, 'lesson', [persistedT1]),
      }
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

      resolveRun2({
        ok: true,
        enabled: true,
        policyVersion: 'learn-v2.phase-g-waterfall.v1',
        coverageMet: true,
        coverageThreshold: 1,
        verifiedCoverageCount: 1,
        candidates: [
          {
            id: sourceId,
            title: 'OpenStax Enzyme Kinetics',
            url: 'https://openstax.org/enzyme-kinetics',
            snippet: 'Competitive inhibitors bind the active site and increase apparent Km.',
            provenanceTier: 'T1',
            sourceRevision: 1,
            rightsStatus: 'permitted',
            attribution: 'OpenStax',
          },
        ],
        allowLabelledT2Teaching: false,
        t2FallbackNotice: null,
      })
      await flushPromises()
      await nextTick()

      // Lesson renders with persisted source, allowLabelledT2Teaching=false hides T2 bridge, and focus lands on heading!
      expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('OpenStax Enzyme Kinetics')
      expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="provenance-strip-bridge-count"]').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.get('[data-testid="empty-kb-void-title"]').element)

      // Subcase 3: External superseding terminal commit (rev 5 lesson) lands while rev-4 discovery is in flight
      // and rev-4 discoverSources returns stale-revision denial (ok: false, reason: 'discovery_unavailable')
      // -> hydrates cleanly into rev-5 lesson via syncFromWorkspace AND hands focus to stage heading!
      convexHandlers['learnPhaseGEmptyKb:updateFolderlessVoidIntent']!.mockResolvedValueOnce({
        enabled: true,
        voidId: 'void_commit_before_return',
        revision: 4,
        intentRevision: 2,
        workspace: {
          ...makeWorkspace(4, 'empty', []),
          intentRevision: 2,
          intent: { title: 'Enzyme inhibition', familiarity: 'Heard the terms', focus: 'Allosteric regulation' },
        },
      })
      await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
      await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Allosteric regulation')
      await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
      ;(wrapper.get('[data-testid="discovery-continue-lesson-btn"]').element as HTMLElement).focus()

      workspaceQueryData.value = {
        enabled: true,
        workspace: {
          ...makeWorkspace(5, 'lesson', [persistedT1]),
          intentRevision: 2,
          intent: { title: 'Enzyme inhibition', familiarity: 'Heard the terms', focus: 'Allosteric regulation' },
        },
      }
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)

      resolveRun3({
        ok: false,
        enabled: true,
        policyVersion: 'learn-v2.phase-g-waterfall.v1',
        coverageMet: false,
        coverageThreshold: 1,
        verifiedCoverageCount: 0,
        candidates: [],
        allowLabelledT2Teaching: false,
        t2FallbackNotice: null,
        reason: 'discovery_unavailable',
      })
      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('OpenStax Enzyme Kinetics')
      expect(document.activeElement).toBe(wrapper.get('[data-testid="empty-kb-void-title"]').element)
    }
    finally {
      wrapper.unmount()
      host.remove()
    }
  })

  it('surfaces accessible recovery UI for transient non-ID getFolderlessVoidWorkspace errors with Retry and Start fresh controls', async () => {
    const callbacks: Array<{ onSuccess: (value: unknown) => void, onError?: (cause: unknown) => void }> = []
    const unsubscribeSpy = vi.fn()
    const onUpdateSpy = vi.fn((
      _query: unknown,
      _args: unknown,
      onSuccess: (value: unknown) => void,
      onError?: (cause: unknown) => void,
    ) => {
      callbacks.push({ onSuccess, onError })
      return unsubscribeSpy
    })

    createRoute.query.folderlessVoidId = 'void_transient_1'
    const wrapper = await mountSuspended(EmptyKbCreateEntry, {
      global: {
        provide: {
          [CONVEX_INJECTION_KEY as symbol]: {
            onUpdate: onUpdateSpy,
          },
        },
      },
    })
    const replaceSpy = vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })

    try {
      // Transient transport error (NOT an invalid/dead void ID)
      callbacks[0]!.onError?.(new Error('WebSocket disconnected internal_trace_9876'))
      await flushPromises()
      await nextTick()

      // Alert recovery panel renders with Retry + Start fresh, hides cold-start form, and strips raw error details
      const alertEl = wrapper.get('[data-testid="empty-kb-read-error"]')
      expect(alertEl.attributes('role')).toBe('alert')
      expect(alertEl.text()).not.toContain('internal_trace_9876')
      expect(wrapper.find('[data-testid="empty-kb-read-retry"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="empty-kb-read-start-fresh"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="empty-kb-provenance-workspace"]').exists()).toBe(false)
      expect(createRoute.query.folderlessVoidId).toBe('void_transient_1')

      // Click "Try again" -> calls workspaceQuery.refresh() (re-subscribes via onUpdate) and hydrates cleanly on success!
      await wrapper.get('[data-testid="empty-kb-read-retry"]').trigger('click')
      await flushPromises()
      await nextTick()
      expect(onUpdateSpy).toHaveBeenCalledTimes(2)

      callbacks[1]!.onSuccess({
        enabled: true,
        workspace: {
          voidId: 'void_transient_1',
          revision: 2,
          intentRevision: 1,
          lastDiscoveryIntentRevision: 1,
          stage: 'lesson',
          status: 'active',
          intent: { title: 'Recovered Genetics Topic', familiarity: 'Heard the terms', focus: 'DNA replication' },
          exploratoryReflection: '',
          reflectionUpdatedAt: null,
          sources: [
            {
              id: 'fsrc_recovered_1',
              publicSourceId: 'cand:fedcba0987654321',
              tier: 'T1',
              originalTier: 'T1',
              canUndo: false,
              title: 'OpenStax Molecular Biology',
              displayHost: 'openstax.org',
              publicLocator: 'https://openstax.org/mol-bio',
              attribution: 'OpenStax',
              rightsStatus: 'permitted',
              verifiedContentType: 'text/html',
              verifiedExcerpt: 'DNA polymerase synthesizes the new strand in the 5-to-3 direction.',
              hasEntailmentVerifiedT0Block: false,
              promotedAt: null,
              intentRevision: 1,
              revision: 1,
            },
          ],
          provenance: {
            policyVersion: 'learn-v2.phase-g-provenance.v1',
            acceptedT0Count: 0,
            candidateT1Count: 1,
            authoritativeT0SourceIds: [],
            authoritativeT0PublicSourceIds: [],
            hasEntailmentVerifiedT0Block: false,
            masteryMeasurementAllowed: false,
            canAwardMastery: false,
            t2Label: 'not source-checked',
          },
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_001_000,
        },
      })
      await flushPromises()
      await nextTick()

      expect(wrapper.find('[data-testid="empty-kb-read-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="empty-kb-void-title"]').text()).toBe('Recovered Genetics Topic')

      // Switch to another unhydrated Void that fails transiently, then click "Start a new topic"
      createRoute.query.folderlessVoidId = 'void_transient_2'
      await flushPromises()
      await nextTick()
      expect(onUpdateSpy).toHaveBeenCalledTimes(3)

      callbacks[2]!.onError?.(new Error('503 Service Unavailable'))
      await flushPromises()
      await nextTick()
      expect(wrapper.find('[data-testid="empty-kb-read-error"]').exists()).toBe(true)

      await wrapper.get('[data-testid="empty-kb-read-start-fresh"]').trigger('click')
      await flushPromises()
      await nextTick()

      expect(replaceSpy).toHaveBeenCalled()
      expect(createRoute.query.folderlessVoidId).toBeUndefined()
      expect(wrapper.find('[data-testid="empty-kb-read-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    }
    finally {
      wrapper.unmount()
    }
  })

  it('wires actionable uploaded-folder follow-up CTA in EmptyKbCreateEntry and switches create.vue to folder mode with that folder selected', async () => {
    createFolders.value = [{ _id: 'folder_1', name: 'Biology' }]
    createRoute.query.folderlessVoidId = 'void_upload_followup'
    workspaceQueryData.value = {
      enabled: true,
      workspace: {
        voidId: 'void_upload_followup',
        revision: 2,
        intentRevision: 1,
        lastDiscoveryIntentRevision: 1,
        stage: 'not-measurable',
        status: 'active',
        intent: { title: 'Cellular respiration', familiarity: 'Heard the terms', focus: 'Glycolysis' },
        exploratoryReflection: '',
        reflectionUpdatedAt: null,
        sources: [],
        provenance: {
          policyVersion: 'learn-v2.phase-g-provenance.v1',
          acceptedT0Count: 0,
          candidateT1Count: 0,
          authoritativeT0SourceIds: [],
          authoritativeT0PublicSourceIds: [],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
          canAwardMastery: false,
          t2Label: 'not source-checked',
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_001_000,
      },
    }

    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ storageId: 'storage_followup_1' }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    convexHandlers['folders:createFolder']!.mockResolvedValueOnce('folder_uploaded_99')
    convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-followup')
    convexHandlers['documents:createDocument']!.mockResolvedValueOnce('doc_followup_1')

    // 1. Direct EmptyKbCreateEntry check: follow-up CTA emits link-folder with uploaded folderId
    const entryWrapper = await mountSuspended(EmptyKbCreateEntry)
    await flushPromises()
    await nextTick()

    const fileInput = entryWrapper.get('[data-testid="empty-kb-file-upload-input"]').element as HTMLInputElement
    const studyFile = new File(['glycolysis notes'], 'glycolysis.md', { type: '' })
    Object.defineProperty(fileInput, 'files', { value: [studyFile], configurable: true })
    await entryWrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
    await flushPromises()
    await nextTick()

    expect(entryWrapper.get('[data-testid="empty-kb-upload-status"]').text()).toContain('Uploaded glycolysis.md')
    const continueBtn = entryWrapper.get('[data-testid="empty-kb-continue-uploaded-folder"]')
    await continueBtn.trigger('click')
    expect(entryWrapper.emitted('link-folder')).toEqual([['folder_uploaded_99']])
    entryWrapper.unmount()

    // 2. End-to-end create.vue integration (with Phase G enabled): clicking the follow-up CTA switches to folder mode
    // with the uploaded folder selected, strips folderlessVoidId, sets route.query.folderId, and SPA nav back to
    // ?folderlessVoidId= clears sticky preferFolderMode!
    vi.resetModules()
    vi.doMock('~~/shared/learn-phase-g-capabilities', () => ({
      HAS_PHASE_G_CAPABILITIES: true,
      LEARN_PHASE_G_CAPABILITIES: {
        discoveryWaterfall: true,
      },
    }))
    vi.doMock('~/lib/learn-empty-kb-create-entry', () => ({
      PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED: true,
      EmptyKbCreateEntry,
    }))

    try {
      createFolders.value = [
        { _id: 'folder_1', name: 'Biology' },
        { _id: 'folder_uploaded_99', name: 'Cellular respiration' },
      ]
      createRoute.query = { folderlessVoidId: 'void_upload_followup' }
      convexHandlers['documents:generateUploadUrl']!.mockResolvedValueOnce('https://storage.convex.local/upload-followup-2')
      convexHandlers['documents:createDocument']!.mockResolvedValueOnce('doc_followup_2')

      const CreatePage = await import('~/pages/app/learn/create.vue')
      const pageWrapper = await mountSuspended(CreatePage.default, {
        global: {
          stubs: {
            LearnV2OutcomeCanvas: { template: '<div data-testid="legacy-outcome-canvas" />' },
            LearnOpenCheckNotice: { template: '<div />' },
          },
        },
      })
      vi.spyOn(pageWrapper.vm.$router, 'replace').mockImplementation(async (target) => {
        if (target && typeof target === 'object' && 'query' in target && target.query) {
          createRoute.query = { ...(target.query as Record<string, string | undefined>) }
        }
      })
      await flushPromises()
      await nextTick()

      expect(pageWrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(true)

      const pageFileInput = pageWrapper.get('[data-testid="empty-kb-file-upload-input"]').element as HTMLInputElement
      Object.defineProperty(pageFileInput, 'files', { value: [studyFile], configurable: true })
      await pageWrapper.get('[data-testid="empty-kb-file-upload-input"]').trigger('change')
      await flushPromises()
      await nextTick()

      await pageWrapper.get('[data-testid="empty-kb-continue-uploaded-folder"]').trigger('click')
      await flushPromises()
      await nextTick()

      expect(pageWrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(false)
      expect(pageWrapper.find('[data-testid="learn-v2-create-folder"]').exists()).toBe(true)
      expect((pageWrapper.get('[data-testid="learn-v2-create-folder"]').element as HTMLSelectElement).value).toBe('folder_uploaded_99')
      expect(createRoute.query.folderlessVoidId).toBeUndefined()
      expect(createRoute.query.folderId).toBe('folder_uploaded_99')

      // SPA navigation back to ?folderlessVoidId= clears sticky preferFolderMode
      createRoute.query = { folderlessVoidId: 'void_upload_followup' }
      await flushPromises()
      await nextTick()
      expect(pageWrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(true)

      pageWrapper.unmount()
    }
    finally {
      vi.doUnmock('~/lib/learn-empty-kb-create-entry')
      vi.doUnmock('~~/shared/learn-phase-g-capabilities')
      vi.resetModules()
    }
  })
})

describe('#846 Empty-KB live workspace wiring against #845 contracts', () => {
  const VOID_ID = 'void_846'
  const COMMITTED_ID = 'cand:8460000000000001'
  const intent = { title: 'Osmosis across membranes', familiarity: 'Heard the terms', focus: 'Why water moves toward higher solute' }
  const serverOrientation = buildT2OrientationBlock({ topicTitle: intent.title, focus: intent.focus, familiarity: intent.familiarity })

  const makeSource = (overrides: Record<string, unknown> = {}) => ({
    id: 'fsrc_846_1',
    publicSourceId: COMMITTED_ID,
    tier: 'T1',
    originalTier: 'T1',
    canUndo: false,
    title: 'Osmosis Primer (stale run)',
    displayHost: 'openstax.org',
    publicLocator: 'https://openstax.org/osmosis',
    attribution: 'OpenStax',
    rightsStatus: 'permitted',
    verifiedContentType: 'text/html',
    verifiedExcerpt: 'Water crosses semipermeable membranes toward higher solute concentration.',
    hasEntailmentVerifiedT0Block: false,
    promotedAt: null,
    intentRevision: 1,
    revision: 2,
    ...overrides,
  })

  const makeWorkspace = (overrides: Record<string, unknown> = {}) => ({
    voidId: VOID_ID,
    revision: 3,
    intentRevision: 1,
    lastDiscoveryIntentRevision: 1,
    stage: 'not-measurable',
    status: 'active',
    intent,
    exploratoryReflection: '',
    reflectionUpdatedAt: null,
    sources: [],
    allowLabelledT2Teaching: true,
    t2OrientationBlock: serverOrientation,
    provenance: {
      policyVersion: 'learn-v2.phase-g-provenance.v1',
      acceptedT0Count: 0,
      candidateT1Count: 0,
      authoritativeT0SourceIds: [],
      authoritativeT0PublicSourceIds: [],
      hasEntailmentVerifiedT0Block: false,
      masteryMeasurementAllowed: false,
      canAwardMastery: false,
      t2Label: 'not source-checked',
    },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  })

  const makeDiscovery = (overrides: Record<string, unknown> = {}) => ({
    ok: true,
    enabled: true,
    policyVersion: 'learn-v2.phase-g-waterfall.v1',
    coverageMet: false,
    coverageThreshold: 3,
    verifiedCoverageCount: 0,
    candidates: [],
    executedLanes: [],
    allowLabelledT2Teaching: true,
    t2FallbackNotice: null,
    t2OrientationBlock: serverOrientation,
    ...overrides,
  })

  async function mountEntry() {
    const wrapper = await mountSuspended(EmptyKbCreateEntry)
    vi.spyOn(wrapper.vm.$router, 'replace').mockImplementation(async (target) => {
      if (target && typeof target === 'object' && 'query' in target && target.query) {
        createRoute.query = { ...(target.query as Record<string, string | undefined>) }
      }
    })
    return wrapper
  }

  async function settle() {
    await flushPromises()
    await nextTick()
    await flushPromises()
  }

  async function mountHydratedWithReflection() {
    createRoute.query = { folderlessVoidId: VOID_ID }
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace({
        exploratoryReflection: 'My saved osmosis reflection',
        reflectionUpdatedAt: 1_700_000_000_500,
        sources: [makeSource()],
        provenance: { ...makeWorkspace().provenance, candidateT1Count: 1 },
      }),
    }
    const wrapper = await mountEntry()
    await settle()
    expect(wrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    const reflectionInput = wrapper.get('[data-testid="not-measurable-reflection-input"]').element as HTMLTextAreaElement
    expect(reflectionInput.value).toBe('My saved osmosis reflection')
    expect(wrapper.find('[data-testid="not-measurable-accept-btn"]').exists()).toBe(true)
    await wrapper.get('[data-testid="not-measurable-inspect-sources-btn"]').trigger('click')
    expect(wrapper.text()).toContain('Osmosis Primer (stale run)')
    return wrapper
  }

  function expectWithdrawnState(wrapper: Awaited<ReturnType<typeof mountEntry>>) {
    expect(wrapper.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="empty-kb-live-notice"]').text()).toBe(EMPTY_KB_ACCESS_WITHDRAWN_NOTICE)
    expect(wrapper.text()).not.toContain('My saved osmosis reflection')
    expect(wrapper.text()).not.toContain('Osmosis Primer (stale run)')
    expect(wrapper.find('[data-testid="not-measurable-accept-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="not-measurable-reflection-input"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(serverOrientation.explanation)
    expect(wrapper.text()).not.toMatch(/phase_g_disabled|pilot_space_generation_off|ConvexError/u)
    expect(wrapper.find('[data-testid="empty-kb-read-error"]').exists()).toBe(false)
    expect(createRoute.query.folderlessVoidId).toBeUndefined()
  }

  it('Finding 1: wipes a hydrated workspace, invalidates in-flight work, and shows a neutral notice on { enabled: false }', async () => {
    const wrapper = await mountHydratedWithReflection()

    // Hold an in-flight promotion open across the withdrawal.
    let resolvePromote!: (value: unknown) => void
    convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']!.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePromote = resolve
    }))
    await wrapper.get('[data-testid="not-measurable-accept-btn"]').trigger('click')
    await flushPromises()
    expect(convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']).toHaveBeenCalledWith(expect.objectContaining({
      publicSourceId: COMMITTED_ID,
      expectedSourceRevision: 2,
    }))

    workspaceQueryData.value = { enabled: false, reason: 'phase_g_disabled', workspace: null }
    await settle()
    expectWithdrawnState(wrapper)

    // The stale promotion settles after withdrawal and must not re-expose saved content.
    resolvePromote({
      enabled: true,
      promoted: true,
      workspace: makeWorkspace({
        revision: 4,
        exploratoryReflection: 'My saved osmosis reflection',
        reflectionUpdatedAt: 1_700_000_000_500,
        sources: [makeSource({ tier: 'T0', revision: 3 })],
      }),
    })
    await settle()
    expectWithdrawnState(wrapper)
    expect(wrapper.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Finding 1: wipes a hydrated workspace on a pilot-scope / Learn V2 access refusal from the workspace query and from mutations', async () => {
    const wrapper = await mountHydratedWithReflection()

    workspaceQueryError.value = Object.assign(new Error('[CONVEX Q(learnPhaseGEmptyKb:getFolderlessVoidWorkspace)] Server Error'), {
      data: { code: 'pilot_space_generation_off' },
    })
    await settle()
    expectWithdrawnState(wrapper)
    wrapper.unmount()

    // Mutation path: saving a reflection that the server refuses with enabled:false also wipes state.
    workspaceQueryError.value = null
    const second = await mountHydratedWithReflection()
    convexHandlers['learnPhaseGEmptyKb:saveFolderlessReflection']!.mockResolvedValueOnce({ enabled: false, reason: 'phase_g_disabled', saved: false })
    await second.get('[data-testid="not-measurable-reflection-input"]').setValue('Edited reflection')
    await second.get('[data-testid="not-measurable-save-reflection-btn"]').trigger('click')
    await settle()
    expectWithdrawnState(second)
    expect(second.find('[data-testid="empty-kb-action-error"]').exists()).toBe(false)
    second.unmount()

    // Thrown Learn V2 refusal from discovery wipes state too.
    workspaceQueryData.value = null
    createRoute.query = {}
    const third = await mountEntry()
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: VOID_ID,
      created: true,
      revision: 1,
      workspace: makeWorkspace({ revision: 1, stage: 'empty' }),
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockRejectedValueOnce(new Error('Learn V2 access denied'))
    await third.get('[data-testid="empty-kb-topic-input"]').setValue(intent.title)
    await third.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await settle()
    expect(third.find('[data-testid="empty-kb-stage-empty"]').exists()).toBe(true)
    expect(third.get('[data-testid="empty-kb-live-notice"]').text()).toBe(EMPTY_KB_ACCESS_WITHDRAWN_NOTICE)
    expect(third.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(false)
    expect(third.find('[data-testid="recovery-panel-budget"]').exists()).toBe(false)
    third.unmount()
  })

  async function startFreshDiscovery(discovery: unknown | (() => Promise<unknown>)) {
    createRoute.query = {}
    workspaceQueryData.value = null
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: VOID_ID,
      created: true,
      revision: 1,
      workspace: makeWorkspace({ revision: 1, stage: 'empty', lastDiscoveryIntentRevision: null }),
    })
    if (typeof discovery === 'function') {
      convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockImplementationOnce(discovery as () => Promise<unknown>)
    }
    else {
      convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce(discovery)
    }
    const wrapper = await mountEntry()
    await wrapper.get('[data-testid="empty-kb-topic-input"]').setValue(intent.title)
    await wrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await settle()
    return wrapper
  }

  it('Finding 2: offers only committed handles with the server sourceRevision and drops stale non-T0 candidates on an empty run', async () => {
    const wrapper = await startFreshDiscovery(makeDiscovery({
      coverageMet: false,
      verifiedCoverageCount: 1,
      candidates: [
        { id: COMMITTED_ID, title: 'Committed Osmosis Notes', url: 'https://openstax.org/osmosis', snippet: 'Committed excerpt.', provenanceTier: 'T1', rightsStatus: 'permitted', attribution: 'OpenStax', sourceRevision: 4 },
        { id: 'cand:8460000000000002', title: 'Unpersisted Capped Candidate', url: 'https://example.org/capped', snippet: 'Dropped.', provenanceTier: 'T1', rightsStatus: 'permitted', attribution: 'Example' },
        { id: 'exa:req_secret', title: 'Raw Provider Handle', url: 'https://example.org/raw', snippet: 'Dropped.', provenanceTier: 'T1', rightsStatus: 'permitted', attribution: 'Example', sourceRevision: 1 },
      ],
      executedLanes: [{ lane: 'shared_packs', status: 'empty', matchedCount: 0 }, { lane: 'open_oer', status: 'matched', matchedCount: 1 }],
      reason: 'waterfall_exhausted',
    }))
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Committed Osmosis Notes')
    expect(wrapper.text()).not.toContain('Unpersisted Capped Candidate')
    expect(wrapper.text()).not.toContain('Raw Provider Handle')

    convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']!.mockResolvedValueOnce({ enabled: true, promoted: true })
    await wrapper.get(`[data-testid="inline-accept-source-${COMMITTED_ID}"]`).trigger('click')
    await settle()
    expect(convexHandlers['learnPhaseGEmptyKb:promoteDiscoveredSourceToT0']).toHaveBeenCalledWith(expect.objectContaining({
      publicSourceId: COMMITTED_ID,
      expectedSourceRevision: 4,
    }))
    wrapper.unmount()

    // Hydrated recovery with a stale prior-run T1; retry returns 0 committed candidates (all suppressed).
    createRoute.query = { folderlessVoidId: VOID_ID }
    const staleWorkspace = makeWorkspace({
      stage: 'recovery',
      sources: [makeSource()],
      provenance: { ...makeWorkspace().provenance, candidateT1Count: 1 },
    })
    workspaceQueryData.value = { enabled: true, workspace: staleWorkspace }
    const recoveryWrapper = await mountEntry()
    await settle()
    expect(recoveryWrapper.find('[data-testid="recovery-panel-budget"]').exists()).toBe(true)

    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
      enabled: true,
      voidId: VOID_ID,
      created: false,
      revision: 3,
      workspace: staleWorkspace,
    })
    convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockResolvedValueOnce(makeDiscovery({
      candidates: [],
      executedLanes: [{ lane: 'shared_packs', status: 'empty', matchedCount: 0 }],
      reason: 'waterfall_exhausted',
    }))
    await recoveryWrapper.get('[data-testid="recovery-budget-retry-btn"]').trigger('click')
    await settle()
    expect(recoveryWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    expect(recoveryWrapper.text()).not.toContain('Osmosis Primer (stale run)')
    expect(recoveryWrapper.find('[data-testid="not-measurable-accept-btn"]').exists()).toBe(false)
    recoveryWrapper.unmount()
  })

  it('Finding 3: renders the server topic-specific T2 orientation in discovery and lesson, and suppresses it when null or assessment-open', async () => {
    let resolveDiscovery!: (value: unknown) => void
    const wrapper = await startFreshDiscovery(() => new Promise((resolve) => {
      resolveDiscovery = resolve
    }))
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    await wrapper.get('[data-testid="discovery-open-overview-now-btn"]').trigger('click')
    await nextTick()
    const overview = wrapper.get('[data-testid="discovery-t2-overview"]')
    expect(overview.text()).toContain('Not source-checked · model bridge')
    expect(overview.text()).toContain(`Exploratory overview: ${serverOrientation.topicLabel}`)
    expect(overview.text()).toContain(serverOrientation.explanation)
    expect(overview.text()).toContain(serverOrientation.exampleOrAnalogy)
    expect(overview.text()).toContain('never awards mastery')
    expect(overview.text()).not.toContain('While Budds checks open libraries')

    const discoveryOrientation = buildT2OrientationBlock({ topicTitle: intent.title, focus: 'Tonicity in red blood cells', familiarity: 'Applying in class' })
    resolveDiscovery(makeDiscovery({
      verifiedCoverageCount: 1,
      candidates: [{ id: COMMITTED_ID, title: 'Committed Osmosis Notes', url: 'https://openstax.org/osmosis', snippet: 'Committed excerpt.', provenanceTier: 'T1', rightsStatus: 'permitted', attribution: 'OpenStax', sourceRevision: 2 }],
      executedLanes: [{ lane: 'open_oer', status: 'matched', matchedCount: 1 }],
      t2OrientationBlock: discoveryOrientation,
      reason: 'waterfall_exhausted',
    }))
    await settle()
    expect(wrapper.find('[data-testid="empty-kb-stage-lesson"]').exists()).toBe(true)
    const lessonT2 = wrapper.get('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]')
    expect(lessonT2.text()).toContain(discoveryOrientation.explanation)
    expect(lessonT2.text()).toContain(discoveryOrientation.exampleOrAnalogy)
    expect(lessonT2.text()).toContain('Not source-checked · model bridge')
    expect(lessonT2.text()).toContain('never awards mastery')

    // Open assessment: server projects allowLabelledT2Teaching=false + t2OrientationBlock=null.
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace({
        revision: 5,
        stage: 'lesson',
        allowLabelledT2Teaching: false,
        t2OrientationBlock: null,
        sources: [makeSource({ title: 'Committed Osmosis Notes', revision: 2, verifiedExcerpt: '', excerptRedactedForAssessment: true })],
        provenance: { ...makeWorkspace().provenance, candidateT1Count: 1 },
      }),
    }
    await settle()
    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(discoveryOrientation.explanation)
    wrapper.unmount()

    // Server returns no orientation block: nothing generic is fabricated.
    let resolveNull!: (value: unknown) => void
    convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockReset()
    const nullWrapper = await (async () => {
      createRoute.query = {}
      workspaceQueryData.value = null
      convexHandlers['learnPhaseGEmptyKb:createOrResumeFolderlessVoid']!.mockResolvedValueOnce({
        enabled: true,
        voidId: VOID_ID,
        created: true,
        revision: 1,
        workspace: makeWorkspace({ revision: 1, stage: 'empty', t2OrientationBlock: null, allowLabelledT2Teaching: true }),
      })
      convexHandlers['learnPhaseGDiscoveryAction:discoverSources']!.mockImplementationOnce(() => new Promise((resolve) => {
        resolveNull = resolve
      }))
      const w = await mountEntry()
      await w.get('[data-testid="empty-kb-topic-input"]').setValue(intent.title)
      await w.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
      await settle()
      return w
    })()
    await nullWrapper.get('[data-testid="discovery-open-overview-now-btn"]').trigger('click')
    await nextTick()
    expect(nullWrapper.find('[data-testid="discovery-t2-overview"]').exists()).toBe(false)
    expect(nullWrapper.get('[data-testid="discovery-headline"]').text()).toBe('Still finding sources')
    expect(nullWrapper.text()).not.toContain('While Budds checks open libraries')
    resolveNull(makeDiscovery({ ok: false, reason: 'assessment_help_denied', allowLabelledT2Teaching: false, t2OrientationBlock: null }))
    await settle()
    expect(nullWrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(false)
    expect(nullWrapper.text()).not.toContain(serverOrientation.explanation)
    nullWrapper.unmount()
  })

  it('Finding 4: never advances lanes into web search before server confirmation and maps budget / deadline / provider / exhausted outcomes truthfully', async () => {
    let resolveDiscovery!: (value: unknown) => void
    const wrapper = await startFreshDiscovery(() => new Promise((resolve) => {
      resolveDiscovery = resolve
    }))
    expect(wrapper.find('[data-testid="empty-kb-stage-discovery"]').exists()).toBe(true)
    const webLane = () => wrapper.get('[data-testid="discovery-lane-web_search"]')
    expect(webLane().text()).toContain('Held back')
    // Wait past the retired client timer schedule (450ms / 1.2s / 2.1s).
    await new Promise(resolve => setTimeout(resolve, 2_300))
    await nextTick()
    expect(webLane().text()).toContain('Held back')
    expect(webLane().find('[data-testid="discovery-lane-icon-exhausted"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="discovery-lane-open_oer"]').text()).toContain('Next if needed')
    expect(wrapper.get('[data-testid="discovery-lane-citations"]').text()).toContain('Next if needed')

    resolveDiscovery(makeDiscovery({
      executedLanes: [
        { lane: 'shared_packs', status: 'empty', matchedCount: 0 },
        { lane: 'open_oer', status: 'empty', matchedCount: 0 },
        { lane: 'citations', status: 'empty', matchedCount: 0 },
        { lane: 'web_search', status: 'budget_exhausted', matchedCount: 0 },
      ],
      reason: 'budget_exhausted',
      t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'budget_exhausted' },
    }))
    await settle()
    expect(wrapper.find('[data-testid="recovery-panel-budget"]').exists()).toBe(true)
    wrapper.unmount()

    for (const reason of ['deadline_exceeded', 'provider_unavailable'] as const) {
      const timeoutWrapper = await startFreshDiscovery(makeDiscovery({
        executedLanes: [{ lane: 'shared_packs', status: 'empty', matchedCount: 0 }, { lane: 'open_oer', status: reason === 'deadline_exceeded' ? 'deadline_exceeded' : 'unavailable', matchedCount: 0 }],
        reason,
        t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason },
      }))
      expect(timeoutWrapper.find('[data-testid="recovery-panel-timeout"]').exists()).toBe(true)
      expect(timeoutWrapper.find('[data-testid="recovery-panel-budget"]').exists()).toBe(false)
      expect(timeoutWrapper.text()).not.toContain('web search budget reached')
      timeoutWrapper.unmount()
    }

    const exhaustedWrapper = await startFreshDiscovery(makeDiscovery({
      executedLanes: [
        { lane: 'shared_packs', status: 'empty', matchedCount: 0 },
        { lane: 'open_oer', status: 'empty', matchedCount: 0 },
        { lane: 'citations', status: 'empty', matchedCount: 0 },
        { lane: 'web_search', status: 'empty', matchedCount: 0 },
      ],
      reason: 'waterfall_exhausted',
      t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'waterfall_exhausted' },
    }))
    expect(exhaustedWrapper.find('[data-testid="empty-kb-stage-not-measurable"]').exists()).toBe(true)
    expect(exhaustedWrapper.find('[data-testid="recovery-panel-budget"]').exists()).toBe(false)
    expect(exhaustedWrapper.text()).not.toContain('web search budget reached')
    exhaustedWrapper.unmount()
  })

  it('Finding 3 regression (Stage A F1): older discovery reply never restores T2 after a newer source-free, reflection-free open-assessment workspace projection suppresses T2', async () => {
    let resolvePendingDiscovery!: (value: unknown) => void
    const wrapper = await startFreshDiscovery(() => new Promise((resolve) => {
      resolvePendingDiscovery = resolve
    }))

    // Move to the grounded lesson preview while discovery is still pending.
    await wrapper.get('[data-testid="discovery-continue-lesson-btn"]').trigger('click')
    await settle()
    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(serverOrientation.explanation)

    // A newer authoritative workspace projection arrives for an open assessment
    // with zero sources and no saved reflection (so no excerpt/reflection redaction flags).
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace({
        revision: 1,
        stage: 'discovery',
        sources: [],
        exploratoryReflection: '',
        reflectionUpdatedAt: null,
        allowLabelledT2Teaching: false,
        t2OrientationBlock: null,
      }),
    }
    await settle()
    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(serverOrientation.explanation)

    // The earlier in-flight discovery reply now resolves with allowLabelledT2Teaching=true
    // and a valid T2 block; the newer assessment suppression must remain intact.
    const staleOrientation = {
      ...serverOrientation,
      explanation: 'Stale discovery explanation that must stay suppressed during open assessment.',
      exampleOrAnalogy: 'Stale discovery analogy that must stay suppressed during open assessment.',
    }
    resolvePendingDiscovery(makeDiscovery({
      candidates: [],
      verifiedCoverageCount: 0,
      coverageMet: false,
      allowLabelledT2Teaching: true,
      reason: 'waterfall_exhausted',
      t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'waterfall_exhausted' },
      t2OrientationBlock: staleOrientation,
    }))
    await settle()

    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain(staleOrientation.explanation)
    expect(wrapper.text()).not.toContain(staleOrientation.exampleOrAnalogy)
    expect(wrapper.text()).toContain('paused while an assessment is open')

    // Once the assessment closes and a newer workspace projection explicitly restores T2,
    // teaching becomes visible again.
    workspaceQueryData.value = {
      enabled: true,
      workspace: makeWorkspace({
        revision: 2,
        stage: 'not-measurable',
        sources: [],
        exploratoryReflection: '',
        reflectionUpdatedAt: null,
        allowLabelledT2Teaching: true,
        t2OrientationBlock: serverOrientation,
      }),
    }
    await settle()
    expect(wrapper.find('[data-testid="lesson-block-t2-block-t2-exploratory-bridge"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(serverOrientation.explanation)
    wrapper.unmount()
  })
})
