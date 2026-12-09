import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import EmptyKbProvenanceWorkspace from '~/components/learn/empty-kb-provenance/EmptyKbProvenanceWorkspace.vue'
import {
  canAwardMasteryForWorkspace,
  canPromoteSourceToT0,
  isEmptyKbProvenanceEnabled,
  sanitizeExternalSourceUrl,
  validateRenderableT2Block,
  type T2TeachingBlock,
} from '~/utils/learn-empty-kb-provenance'
import { HAS_PHASE_G_CAPABILITIES } from '~~/shared/learn-phase-g-capabilities'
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
const createFolders = ref([{ _id: 'folder_1', name: 'Biology' }])
const createRoute = reactive({ path: '/app/learn/create', query: {} as Record<string, string | undefined> })

mockNuxtImport('useFolders', () => () => ({ allFolders: createFolders }))
mockNuxtImport('useRoute', () => () => createRoute)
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

afterEach(() => {
  vi.useRealTimers()
})

describe('Empty-KB Cold-Start & T0/T1/T2 Provenance Evidence Strip UI', () => {
  it('enforces #642 default-off capability parity on /app/learn/create when HAS_PHASE_G_CAPABILITIES is false', async () => {
    expect(HAS_PHASE_G_CAPABILITIES).toBe(false)
    expect(isEmptyKbProvenanceEnabled()).toBe(false)

    const CreatePage = await import('~/pages/app/learn/create.vue')
    const wrapper = await mountSuspended(CreatePage.default, {
      global: {
        stubs: {
          LearnV2OutcomeCanvas: { template: '<div data-testid="legacy-outcome-canvas" />' },
          LearnOpenCheckNotice: { template: '<div />' },
        },
      },
    })

    expect(wrapper.find('[data-testid="learn-v2-folderless-empty-kb"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-v2-create-folder"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="legacy-outcome-canvas"]').exists()).toBe(true)
    wrapper.unmount()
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

    // With prefers-reduced-motion, auto-open timer never fires automatically
    const reducedWrapper = mountWorkspace('empty', { autoOpenDelayMs: 3_000, reducedMotion: true })
    await reducedWrapper.get('[data-testid="empty-kb-start-discovery-btn"]').trigger('submit')
    await flushPromises()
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

  it('drops stale async promotion responses using monotonic generation tokens', async () => {
    let resolveFirst!: () => void
    let callCount = 0
    const promoteSourceHandler = vi.fn(() => {
      callCount += 1
      if (callCount === 1) {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve()
    })

    const wrapper = mountWorkspace('lesson-tray-open', { promoteSourceHandler })

    // Trigger promotion (in-flight)
    await wrapper.get('[data-testid="inline-accept-source-src-nih-crispr"]').trigger('click')
    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(false)

    // Trigger a newer action (save intent) while promotion is still in-flight -> bumps actionEpoch
    await wrapper.get('[data-testid="void-intent-edit-btn"]').trigger('click')
    await wrapper.get('[data-testid="void-intent-focus-input"]').setValue('Updated focus while busy')
    await wrapper.get('[data-testid="void-intent-editor"]').trigger('submit')
    await flushPromises()

    // Now resolve the stale first promotion -> must be ignored!
    resolveFirst()
    await flushPromises()

    expect(wrapper.find('[data-testid="lesson-block-promoted-block-t1-repair"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="provenance-strip-accepted-count"]').text()).toContain('1 accepted source')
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

    // Promote candidate -> transitions to 1 accepted source ready for grounded checks
    await wrapper.get('[data-testid="not-measurable-accept-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="not-measurable-ready-text"]').text()).toContain('1 accepted source · ready for grounded checks')
    expect((wrapper.vm as unknown as { masteryMeasurementAllowed: boolean }).masteryMeasurementAllowed).toBe(true)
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
    rightsWrapper.unmount()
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
})
