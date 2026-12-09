import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  ADAPTIVE_MISCONCEPTION_TAGS,
  LEARN_V2_PROOF_OF_LEARNING_VERSION,
  type ConceptMappingControlSummaryV1,
  type HowYoureLearningIndexItemV1,
  type HowYoureLearningIndexResponseV1,
  type PreferenceControlEntryV1,
  type PreferencesAndControlsViewV1,
  type SupportObservationConceptItemV1,
  type SupportObservationsViewV1,
  type SupportUnavailableReasonV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type { LearnSupportAvailability } from '~~/shared/learn-v2-learner-model'
import ConceptMappingReviewStrip from '~/components/learn/how-youre-learning/ConceptMappingReviewStrip.vue'
import ExampleInterestsEditor from '~/components/learn/how-youre-learning/ExampleInterestsEditor.vue'
import PreferencesControlsPane from '~/components/learn/how-youre-learning/PreferencesControlsPane.vue'
import SupportObservationsPane from '~/components/learn/how-youre-learning/SupportObservationsPane.vue'
import type {
  ConceptMappingControlResult,
  HowYoureLearningActionState,
  PreferenceActionResult,
  PreferenceActionStatesMap,
} from '~/composables/useHowYoureLearning'
import { formatMisconceptionTagLabel } from '~/utils/learn-how-youre-learning'

const phaseEFlag = vi.hoisted(() => ({
  hasPhaseE: false,
  proofOfLearningUi: false,
}))

vi.mock('~~/shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_E_CAPABILITIES() {
      return phaseEFlag.hasPhaseE
    },
    LEARN_PHASE_E_CAPABILITIES: {
      ...actual.LEARN_PHASE_E_CAPABILITIES,
      get proofOfLearningUi() {
        return phaseEFlag.proofOfLearningUi
      },
    },
  }
})

const accessAllowed = ref(true)
const accessChecking = ref(false)
const indexData = ref<HowYoureLearningIndexResponseV1 | { version: typeof LEARN_V2_PROOF_OF_LEARNING_VERSION, status: 'disabled', reasonCodes: ['disabled'] } | null>(null)
const supportData = ref<SupportObservationsViewV1 | { version: typeof LEARN_V2_PROOF_OF_LEARNING_VERSION, status: 'disabled', reasonCodes: ['disabled'] } | null>(null)
const preferencesData = ref<PreferencesAndControlsViewV1 | { version: typeof LEARN_V2_PROOF_OF_LEARNING_VERSION, status: 'disabled', reasonCodes: ['disabled'] } | null>(null)

const queryCalls: Array<{ fn: string, args: unknown }> = []
const setPreferenceMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const disablePreferenceMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const clearPreferenceMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const clearKnowledgeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const clearSupportMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const setPersonalizationMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const withdrawDisputeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const approveMappingMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const disputeMappingMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const revokeMappingMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

mockNuxtImport('useLearnV2Access', () => () => ({
  allowed: computed(() => accessAllowed.value),
  checkingAccess: computed(() => accessChecking.value),
}))

mockNuxtImport('useConvexQuery', () => (reference: unknown, args: unknown) => {
  const fn = getFunctionName(reference as never)
  queryCalls.push({ fn, args })
  if (fn.includes('getHowYoureLearningIndex')) {
    return { data: indexData, pending: ref(false) }
  }
  if (fn.includes('getSupportObservationsView')) {
    return { data: supportData, pending: ref(false) }
  }
  if (fn.includes('getPreferencesAndControlsView')) {
    return { data: preferencesData, pending: ref(false) }
  }
  return { data: ref(null), pending: ref(false) }
})

mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const fn = getFunctionName(reference as never)
  if (fn.includes('setPreference')) return { mutate: setPreferenceMock }
  if (fn.includes('disablePreference')) return { mutate: disablePreferenceMock }
  if (fn.includes('clearPreference')) return { mutate: clearPreferenceMock }
  if (fn.includes('clearKnowledgeEstimates')) return { mutate: clearKnowledgeMock }
  if (fn.includes('clearSupportObservations')) return { mutate: clearSupportMock }
  if (fn.includes('setPersonalizationEnabled')) return { mutate: setPersonalizationMock }
  if (fn.includes('withdrawEvidenceDispute')) return { mutate: withdrawDisputeMock }
  if (fn.includes('approveConceptMapping')) return { mutate: approveMappingMock }
  if (fn.includes('disputeConceptMapping')) return { mutate: disputeMappingMock }
  if (fn.includes('revokeConceptMapping')) return { mutate: revokeMappingMock }
  return { mutate: vi.fn() }
})

const conceptId1 = 'concept_enzyme_1' as Id<'learnConcepts'>
const capabilityId1 = 'cap_enzyme_1' as Id<'learnConceptCapabilities'>
const conceptId2 = 'concept_macro_2' as Id<'learnConcepts'>
const capabilityId2 = 'cap_macro_2' as Id<'learnConceptCapabilities'>
const voidId1 = 'void_bio_201' as Id<'learningVoids'>
const voidId2 = 'void_macro_102' as Id<'learningVoids'>
const threadId1 = 'thread_bio_1' as Id<'learningThreads'>
const threadId2 = 'thread_macro_2' as Id<'learningThreads'>
const objectiveId1 = 'obj_bio_kinetics' as Id<'learnObjectives'>
const objectiveId2 = 'obj_macro_omo' as Id<'learnObjectives'>
const disputeEventId1 = 'evt_support_dispute_1' as Id<'learnLearnerModelEvents'>
const disputeEventId2 = 'evt_support_dispute_2' as Id<'learnLearnerModelEvents'>
const mappingApprovedId = 'map_approved_1' as Id<'learnConceptMappings'>
const mappingSuggestedId = 'map_suggested_2' as Id<'learnConceptMappings'>
const mappingDisputedId = 'map_disputed_3' as Id<'learnConceptMappings'>
const mappingRevokedId = 'map_revoked_4' as Id<'learnConceptMappings'>

function emptyActionState<T>(): HowYoureLearningActionState<T> {
  return { pending: false, error: null, result: null }
}

function emptyPreferenceStates(): PreferenceActionStatesMap {
  return {
    representation: emptyActionState<PreferenceActionResult>(),
    practice_style: emptyActionState<PreferenceActionResult>(),
    pace: emptyActionState<PreferenceActionResult>(),
    example_interests: emptyActionState<PreferenceActionResult>(),
  }
}

function assertNoForbiddenCopy(text: string) {
  expect(text).not.toMatch(/\bMastered\b/i)
  expect(text).not.toMatch(/\d+\s*%/)
  expect(text).not.toMatch(/\bgain score\b/i)
  expect(text).not.toMatch(/\b(?:visual|auditory|kinesthetic)\s+learner\b/i)
  expect(text).not.toMatch(/\bVARK\b/)
  expect(text).not.toMatch(/\bmanual mastery\b/i)
}

function makeIndexItem(): HowYoureLearningIndexItemV1 {
  return {
    targetKey: `${conceptId1}:${capabilityId1}`,
    conceptId: conceptId1,
    title: 'Enzyme kinetics: inhibition',
    capabilityId: capabilityId1,
    capabilityTitle: 'Predict Km and Vmax shifts',
    ladderRung: 'retained',
    knowledgeUncertainty: 'ready',
    lastEvidenceAtUtcMs: Date.UTC(2026, 10, 11),
    lastEvidenceUtcDate: '2026-11-11',
    badges: {
      hasOpenCheck: false,
      hasOpenDispute: false,
      proofUnavailableReason: null,
      sourceRemoved: false,
      t2Only: false,
      bodyPurgedVerdictIntact: false,
      isStale: false,
    },
    voidContext: {
      learningVoidId: voidId1,
      voidTitle: 'Biology 201',
      objectiveId: objectiveId1,
      objectiveTitle: 'Enzymes & kinetics',
    },
  }
}

function makeSupportItem(overrides: Partial<SupportObservationConceptItemV1> = {}): SupportObservationConceptItemV1 {
  return {
    targetKey: `${conceptId1}:${capabilityId1}`,
    conceptId: conceptId1,
    conceptTitle: 'Michaelis-Menten curve interpretation',
    capabilityId: capabilityId1,
    capabilityTitle: 'Read Km and Vmax from velocity curves',
    voidTitle: 'Biology 201',
    availability: 'ready',
    unavailableReason: null,
    helpDependence: 'elevated',
    errorPatternSignal: 'elevated',
    recurringMisconceptionTags: ['confused_concepts', 'missing_required_step'],
    confidenceCalibration: 'tends_higher',
    observationCount: 6,
    confidenceCheckCount: 4,
    hasOpenDispute: false,
    asOfUtcMs: Date.UTC(2026, 10, 20),
    ...overrides,
  }
}

function makeSupportView(overrides: Partial<SupportObservationsViewV1> = {}): SupportObservationsViewV1 {
  return {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    modelEnabled: true,
    availability: 'ready',
    unavailableReason: null,
    supportResetEpoch: 1,
    stateRevision: 9,
    observationWindowDays: 30,
    maxObservationsPerConcept: 8,
    items: [makeSupportItem()],
    hasMoreItems: false,
    openDisputes: [],
    hasMoreOpenDisputes: false,
    asOfUtcMs: Date.UTC(2026, 10, 20),
    ...overrides,
  }
}

function makePreferenceEntry(
  key: PreferenceControlEntryV1['key'],
  overrides: Partial<PreferenceControlEntryV1> = {},
): PreferenceControlEntryV1 {
  const defaults: Record<PreferenceControlEntryV1['key'], PreferenceControlEntryV1> = {
    representation: {
      key: 'representation',
      ownerState: 'active',
      ownerRevision: 2,
      effectiveSource: 'owner_profile',
      cataloguePreferenceId: 'rep.worked_examples_first.v1',
      paceValue: null,
      exampleInterests: [],
      threadOverrideValue: null,
      threadOverrideState: 'unset',
      threadOverrideRevision: null,
      canEdit: true,
      canDisable: true,
      canClear: true,
      updatedAtUtcMs: Date.UTC(2026, 10, 18),
    },
    practice_style: {
      key: 'practice_style',
      ownerState: 'active',
      ownerRevision: 1,
      effectiveSource: 'owner_profile',
      cataloguePreferenceId: 'practice.short_recall_bursts.v1',
      paceValue: null,
      exampleInterests: [],
      threadOverrideValue: null,
      threadOverrideState: 'unset',
      threadOverrideRevision: null,
      canEdit: true,
      canDisable: true,
      canClear: true,
      updatedAtUtcMs: Date.UTC(2026, 10, 18),
    },
    pace: {
      key: 'pace',
      ownerState: 'active',
      ownerRevision: 3,
      effectiveSource: 'owner_profile',
      cataloguePreferenceId: null,
      paceValue: 'standard',
      exampleInterests: [],
      threadOverrideValue: null,
      threadOverrideState: 'unset',
      threadOverrideRevision: null,
      canEdit: true,
      canDisable: true,
      canClear: true,
      updatedAtUtcMs: Date.UTC(2026, 10, 18),
    },
    example_interests: {
      key: 'example_interests',
      ownerState: 'active',
      ownerRevision: 4,
      effectiveSource: 'owner_profile',
      cataloguePreferenceId: null,
      paceValue: null,
      exampleInterests: ['Coffee roasting', 'Endurance running'],
      threadOverrideValue: null,
      threadOverrideState: 'unset',
      threadOverrideRevision: null,
      canEdit: true,
      canDisable: true,
      canClear: true,
      updatedAtUtcMs: Date.UTC(2026, 10, 18),
    },
  }
  return { ...defaults[key], ...overrides }
}

function makeMappings(): ConceptMappingControlSummaryV1[] {
  return [
    {
      mappingId: mappingApprovedId,
      conceptId: conceptId1,
      conceptTitle: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
      capabilityId: capabilityId1,
      capabilityTitle: 'Predict Km and Vmax shifts',
      subjectKind: 'blueprint_objective',
      relation: 'exact',
      state: 'approved',
      mappingRevision: 4,
      learningVoidId: voidId1,
      voidTitle: 'Biology 201',
      objectiveId: objectiveId1,
      objectiveTitle: 'Enzymes & kinetics',
      updatedAtUtcMs: Date.UTC(2026, 10, 15),
      utcDate: '2026-11-15',
    },
    {
      mappingId: mappingSuggestedId,
      conceptId: conceptId2,
      conceptTitle: 'Open-market operations',
      capabilityId: capabilityId2,
      capabilityTitle: 'Trace reserve supply and policy rates',
      subjectKind: 'blueprint_objective',
      relation: 'exact',
      state: 'suggested',
      mappingRevision: 1,
      learningVoidId: voidId2,
      voidTitle: 'Macroeconomics 102',
      objectiveId: objectiveId2,
      objectiveTitle: 'Monetary policy',
      updatedAtUtcMs: Date.UTC(2026, 10, 16),
      utcDate: '2026-11-16',
    },
    {
      mappingId: mappingDisputedId,
      conceptId: conceptId2,
      conceptTitle: 'Aggregate supply shifts',
      capabilityId: capabilityId2,
      capabilityTitle: 'Distinguish short-run and long-run shifts',
      subjectKind: 'blueprint_objective',
      relation: 'narrower',
      state: 'disputed',
      mappingRevision: 2,
      learningVoidId: voidId2,
      voidTitle: 'Macroeconomics 102',
      objectiveId: objectiveId2,
      objectiveTitle: 'Macroeconomic equilibrium',
      updatedAtUtcMs: Date.UTC(2026, 10, 17),
      utcDate: '2026-11-17',
    },
    {
      mappingId: mappingRevokedId,
      conceptId: conceptId1,
      conceptTitle: 'Legacy enzyme outline link',
      capabilityId: capabilityId1,
      capabilityTitle: 'Predict Km and Vmax shifts',
      subjectKind: 'blueprint_objective',
      relation: 'exact',
      state: 'revoked',
      mappingRevision: 3,
      learningVoidId: voidId1,
      voidTitle: 'Biology 201',
      objectiveId: objectiveId1,
      objectiveTitle: 'Archived unit',
      updatedAtUtcMs: Date.UTC(2026, 10, 10),
      utcDate: '2026-11-10',
    },
  ]
}

function makePreferencesView(overrides: Partial<PreferencesAndControlsViewV1> = {}): PreferencesAndControlsViewV1 {
  const mappingItems = makeMappings()
  return {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    modelControlState: {
      materialized: true,
      enabled: true,
      stateRevision: 12,
      useEpoch: 1,
      knowledgeResetEpoch: 0,
      supportResetEpoch: 1,
      authorityFenceActive: false,
      disabledAtUtcMs: null,
      disabledUtcDate: null,
      reenabledAtUtcMs: null,
      reenabledUtcDate: null,
    },
    scope: {
      learningVoidId: voidId1,
      threadId: threadId1,
    },
    preferences: [
      makePreferenceEntry('representation'),
      makePreferenceEntry('practice_style'),
      makePreferenceEntry('pace'),
      makePreferenceEntry('example_interests'),
    ],
    openDisputes: {
      count: 0,
      hasMore: false,
      items: [],
    },
    conceptMappings: {
      approvedCount: 1,
      suggestedCount: 1,
      disputedCount: 1,
      hasMore: false,
      items: mappingItems,
    },
    asOfUtcMs: Date.UTC(2026, 10, 20),
    ...overrides,
  }
}

describe('Phase E15 — Support observations, Preferences / Model controls, Example interests & Concept mappings', () => {
  beforeEach(() => {
    phaseEFlag.hasPhaseE = false
    phaseEFlag.proofOfLearningUi = false
    accessAllowed.value = true
    accessChecking.value = false
    indexData.value = null
    supportData.value = null
    preferencesData.value = null
    queryCalls.length = 0
    setPreferenceMock.mockReset()
    disablePreferenceMock.mockReset()
    clearPreferenceMock.mockReset()
    clearKnowledgeMock.mockReset()
    clearSupportMock.mockReset()
    setPersonalizationMock.mockReset()
    withdrawDisputeMock.mockReset()
    approveMappingMock.mockReset()
    disputeMappingMock.mockReset()
    revokeMappingMock.mockReset()
  })

  describe('SupportObservationsPane — qualitative Layer 2 signals, unavailable states, disputes & clear', () => {
    it('renders qualitative help use, human-readable canonical misconception tags, and diagnostic confidence calibration with zero percentages', async () => {
      const view = makeSupportView()
      const wrapper = await mountSuspended(SupportObservationsPane, {
        props: {
          view,
          clearSupportState: emptyActionState(),
          withdrawDisputeState: emptyActionState(),
        },
      })

      const text = wrapper.text()
      assertNoForbiddenCopy(text)
      expect(text).toContain('What support Budds noticed')
      expect(text).toContain('Layer 2 · Optional scaffolding only')
      expect(text).toContain('Frequently opened before sealing')
      expect(text).toContain('Confused related concepts')
      expect(text).toContain('Missing required step')
      expect(text).not.toContain('confused_concepts')
      expect(text).not.toContain('missing_required_step')
      expect(text).toContain('Pre-check ratings tended higher than outcomes')
      expect(text).toContain('Diagnostic only across 4 recent unassisted checks')

      // Verify all 8 canonical misconception tags map to clean human-readable copy
      for (const tag of ADAPTIVE_MISCONCEPTION_TAGS) {
        const label = formatMisconceptionTagLabel(tag)
        expect(label.length).toBeGreaterThan(3)
        expect(label).not.toContain('_')
      }
    })

    it.each<Array<{
      name: string
      availability: LearnSupportAvailability
      reason: SupportUnavailableReasonV1 | null
      expectedCopy: string
    }>[number]>([
      {
        name: 'open_check',
        availability: 'unavailable',
        reason: 'open_check',
        expectedCopy: 'Support observations paused while a check is open',
      },
      {
        name: 'open_dispute',
        availability: 'unavailable',
        reason: 'open_dispute',
        expectedCopy: 'Support observations withheld during open dispute',
      },
      {
        name: 'model_paused',
        availability: 'unavailable',
        reason: 'model_paused',
        expectedCopy: 'Support observations paused while personalization is off',
      },
      {
        name: 'authority_fence',
        availability: 'unavailable',
        reason: 'authority_fence',
        expectedCopy: 'Updating Support observations after a recent control change',
      },
      {
        name: 'unknown',
        availability: 'unknown',
        reason: null,
        expectedCopy: 'No recent Support observations yet',
      },
    ])('renders honest unavailable state for $name', async ({ availability, reason, expectedCopy }) => {
      const view = makeSupportView({
        modelEnabled: reason !== 'model_paused',
        availability,
        unavailableReason: reason,
        items: availability === 'unknown'
          ? []
          : [makeSupportItem({
              availability,
              unavailableReason: reason,
              helpDependence: 'withheld',
              errorPatternSignal: 'withheld',
              recurringMisconceptionTags: [],
              confidenceCalibration: 'withheld',
            })],
      })

      const wrapper = await mountSuspended(SupportObservationsPane, {
        props: {
          view,
          clearSupportState: emptyActionState(),
          withdrawDisputeState: emptyActionState(),
        },
      })

      expect(wrapper.get('[data-testid="support-unavailable-notice"]').text()).toContain(expectedCopy)
      assertNoForbiddenCopy(wrapper.text())
    })

    it('opens pre-commit InlineConsequenceStrip for Clear Support observations and Support dispute withdraw, persists confirmations across reactive updates', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: true,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      supportData.value = makeSupportView({
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: `${conceptId1}:${capabilityId1}`,
          conceptTitle: 'Michaelis-Menten curve interpretation',
          disputeLayer: 'support',
          reasonCode: 'owner_dispute_support',
          disputedSubmissionId: null,
          createdAtUtcMs: Date.UTC(2026, 10, 19),
          utcDate: '2026-11-19',
        }],
      })

      clearSupportMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { supportResetEpoch: 2 },
      })
      withdrawDisputeMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { withdrawnDisputeEventId: disputeEventId1 },
      })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      // Navigate to Support section
      await wrapper.get('[data-testid="index-section-support"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="support-observations-pane"]').exists()).toBe(true)

      // 1. Clear Support observations: opens strip first, zero calls before confirm
      const clearBtn = wrapper.get('[data-testid="action-clear-support"]')
      expect(clearBtn.classes()).toContain('min-h-11')
      expect(clearBtn.attributes('aria-controls')).toBeUndefined()
      await clearBtn.trigger('click')
      expect(clearSupportMock).not.toHaveBeenCalled()
      expect(clearBtn.attributes('aria-expanded')).toBe('true')
      expect(clearBtn.attributes('aria-controls')).toBe('consequence-clear-support')
      expect(wrapper.get('[data-testid="consequence-clear-support"]').text()).toContain('Layer 1 Knowledge estimates, sealed responses, Proof of learning, and Mastery Ladder stay intact')

      await wrapper.get('[data-testid="consequence-clear-support-confirm"]').trigger('click')
      await flushPromises()
      expect(clearSupportMock).toHaveBeenCalledWith(expect.objectContaining({
        expectedStateRevision: 9,
        reasonCode: 'owner_support_reset',
        idempotencyKey: expect.stringMatching(/^hyl-clear-support:/),
      }))
      // Reactive update advances supportResetEpoch and empties observations: confirmation remains mounted
      supportData.value = makeSupportView({
        availability: 'unknown',
        supportResetEpoch: 2,
        stateRevision: 10,
        items: [],
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: `${conceptId1}:${capabilityId1}`,
          conceptTitle: 'Michaelis-Menten curve interpretation',
          disputeLayer: 'support',
          reasonCode: 'owner_dispute_support',
          disputedSubmissionId: null,
          createdAtUtcMs: Date.UTC(2026, 10, 19),
          utcDate: '2026-11-19',
        }],
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-clear-support"]').text()).toContain('Inferred Support observations cleared')

      // 2. Withdraw Support dispute: pre-commit strip -> exact mutation args -> persists after openDisputes empties
      await wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
      expect(withdrawDisputeMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-support-withdraw-dispute"]').text()).toContain('returns this record to normal Support replay')
      await wrapper.get('[data-testid="consequence-support-withdraw-dispute-confirm"]').trigger('click')
      await flushPromises()
      expect(withdrawDisputeMock).toHaveBeenCalledWith(expect.objectContaining({
        disputeEventId: disputeEventId1,
        expectedStateRevision: 10,
        idempotencyKey: expect.stringMatching(/^hyl-support-withdraw-/),
      }))

      // Reactive update empties openDisputes: confirmation persists until dismissed
      supportData.value = makeSupportView({
        availability: 'unknown',
        supportResetEpoch: 2,
        stateRevision: 11,
        items: [],
        openDisputes: [],
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-support-withdraw-dispute"]').text()).toContain('Dispute withdrawn')
    })
  })

  describe('PreferencesControlsPane & ExampleInterestsEditor — all 4 keys, Disable/Clear/Re-enable, Overrides, Knowledge Reset & Personalization Pause', () => {
    it('edits all 4 preference keys, disables while preserving saved value, re-enables, clears with consequence strip, and renders policy statement', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: false,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      preferencesData.value = makePreferencesView()

      setPreferenceMock.mockResolvedValue({
        status: 'ok',
        receipt: { preferenceRevision: 3, state: 'active' },
      })
      disablePreferenceMock.mockResolvedValue({
        status: 'ok',
        receipt: { preferenceRevision: 4, state: 'disabled' },
      })
      clearPreferenceMock.mockResolvedValue({
        status: 'ok',
        receipt: { preferenceRevision: 4, state: 'cleared' },
      })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="index-section-preferences"]').trigger('click')
      await flushPromises()

      const paneText = wrapper.get('[data-testid="preferences-controls-pane"]').text()
      assertNoForbiddenCopy(paneText)
      expect(wrapper.get('[data-testid="preferences-policy-statement"]').text()).toContain('break ties within the admitted catalogue')
      expect(wrapper.get('[data-testid="preferences-policy-statement"]').text()).toContain('never skip retrieval')
      expect(wrapper.get('[data-testid="preferences-policy-statement"]').text()).toContain('out of assessments and search')

      // 1. Representation chip click -> setPreference
      const repChip = wrapper.get('[data-testid="pref-chip-representation-rep.diagrams_alongside_text.v1"]')
      expect(repChip.classes()).toContain('min-h-11')
      expect(repChip.attributes('aria-pressed')).toBe('false')
      await repChip.trigger('click')
      await flushPromises()
      expect(setPreferenceMock).toHaveBeenCalledWith(expect.objectContaining({
        key: 'representation',
        cataloguePreferenceId: 'rep.diagrams_alongside_text.v1',
        expectedRevision: 2,
        idempotencyKey: expect.stringMatching(/^hyl-pref-set-representation:/),
      }))
      expect(wrapper.get('[data-testid="pref-feedback-representation"]').text()).toContain('Diagrams alongside text')

      // 2. Practice style chip click -> setPreference
      const practiceChip = wrapper.get('[data-testid="pref-chip-practice_style-practice.compare_cases.v1"]')
      expect(practiceChip.classes()).toContain('min-h-11')
      await practiceChip.trigger('click')
      await flushPromises()
      expect(setPreferenceMock).toHaveBeenCalledWith(expect.objectContaining({
        key: 'practice_style',
        cataloguePreferenceId: 'practice.compare_cases.v1',
        expectedRevision: 1,
      }))

      // 3. Pace chip click -> setPreference
      await wrapper.get('[data-testid="pref-chip-pace-shorter_steps"]').trigger('click')
      await flushPromises()
      expect(setPreferenceMock).toHaveBeenCalledWith(expect.objectContaining({
        key: 'pace',
        paceValue: 'shorter_steps',
        expectedRevision: 3,
      }))

      // 4. Disable Representation -> opens consequence strip BEFORE commit
      await wrapper.get('[data-testid="pref-disable-representation"]').trigger('click')
      expect(disablePreferenceMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-pref-representation"]').text()).toContain('Keeps your saved Representation selection for later')
      await wrapper.get('[data-testid="consequence-pref-representation-confirm"]').trigger('click')
      await flushPromises()
      expect(disablePreferenceMock).toHaveBeenCalledWith(expect.objectContaining({
        key: 'representation',
        expectedRevision: 2,
        idempotencyKey: expect.stringMatching(/^hyl-pref-disable-representation:/),
      }))

      // Simulate reactive server update marking representation disabled while preserving saved value
      preferencesData.value = makePreferencesView({
        preferences: [
          makePreferenceEntry('representation', {
            ownerState: 'disabled',
            ownerRevision: 4,
            effectiveSource: 'none',
            cataloguePreferenceId: 'rep.diagrams_alongside_text.v1',
            canDisable: false,
            canClear: true,
          }),
          makePreferenceEntry('practice_style'),
          makePreferenceEntry('pace'),
          makePreferenceEntry('example_interests'),
        ],
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="pref-saved-disabled-note-representation"]').text()).toContain('Diagrams alongside text')
      expect(wrapper.get('[data-testid="consequence-pref-representation"]').text()).toContain('Representation preference disabled')

      // Re-enable disabled Representation -> calls setPreference with preserved value
      await wrapper.get('[data-testid="pref-reenable-representation"]').trigger('click')
      await flushPromises()
      expect(setPreferenceMock).toHaveBeenLastCalledWith(expect.objectContaining({
        key: 'representation',
        cataloguePreferenceId: 'rep.diagrams_alongside_text.v1',
        expectedRevision: 4,
      }))

      // 5. Clear Practice style -> opens consequence strip BEFORE commit
      await wrapper.get('[data-testid="pref-clear-practice_style"]').trigger('click')
      expect(clearPreferenceMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-pref-practice_style"]').text()).toContain('purges dependent retained copies, and invalidates future Briefs')
      await wrapper.get('[data-testid="consequence-pref-practice_style-confirm"]').trigger('click')
      await flushPromises()
      expect(clearPreferenceMock).toHaveBeenCalledWith(expect.objectContaining({
        key: 'practice_style',
        expectedRevision: 1,
        idempotencyKey: expect.stringMatching(/^hyl-pref-clear-practice_style:/),
      }))
      expect(wrapper.get('[data-testid="consequence-pref-practice_style"]').text()).toContain('Practice style preference cleared')
    })

    it('enforces ExampleInterestsEditor 3-interest cap, 120-char limit, case-insensitive dedup, remove/clear consequence strips, and explicit policy notice', async () => {
      const entry2 = makePreferenceEntry('example_interests', {
        exampleInterests: ['Coffee roasting', 'Endurance running'],
      })
      const wrapper = await mountSuspended(ExampleInterestsEditor, {
        props: {
          entry: entry2,
          actionState: emptyActionState<PreferenceActionResult>(),
        },
      })

      expect(wrapper.text()).toContain('Used only for teaching analogies — kept out of assessments and search.')

      // Live character counter updates
      const input = wrapper.get('[data-testid="example-interest-input"]')
      await input.setValue('Jazz harmony')
      expect(wrapper.get('[data-testid="example-interest-char-count"]').text()).toBe('12 / 120')

      // Case-insensitive duplicate rejected client-side without emitting
      await input.setValue('  coffee   ROASTING ')
      await wrapper.get('[data-testid="example-interests-form"]').trigger('submit')
      expect(wrapper.get('[data-testid="example-interest-validation-error"]').text()).toContain('already in your list')
      expect(wrapper.emitted('save-interests')).toBeUndefined()

      // Over 120 UTF-16 code units rejected cleanly with WCAG-AA alert
      await input.setValue('x'.repeat(121))
      await wrapper.get('[data-testid="example-interests-form"]').trigger('submit')
      const errAlert = wrapper.get('[data-testid="example-interest-validation-error"]')
      expect(errAlert.attributes('role')).toBe('alert')
      expect(errAlert.get('svg').classes()).toContain('text-[var(--learn-error)]')
      expect(errAlert.get('p').classes()).toContain('text-foreground')
      expect(errAlert.get('p').classes()).not.toContain('text-destructive')
      expect(wrapper.emitted('save-interests')).toBeUndefined()

      // Valid 120-char exact boundary emits normalized list
      const exact120 = 'Z'.repeat(120)
      await input.setValue(exact120)
      await wrapper.get('[data-testid="example-interests-form"]').trigger('submit')
      expect(wrapper.emitted('save-interests')?.[0]?.[0]).toEqual(['Coffee roasting', 'Endurance running', exact120])

      // 3-interest cap disables Add and displays clear feedback
      await wrapper.setProps({
        entry: makePreferenceEntry('example_interests', {
          exampleInterests: ['Coffee roasting', 'Endurance running', exact120],
        }),
      })
      expect(wrapper.get('[data-testid="example-interest-add-btn"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="example-interest-cap-notice"]').text()).toContain('Limit of 3 example interests reached')

      // Removing one of 3 tags opens consequence strip BEFORE emitting save-interests
      const removeBtn = wrapper.get('[data-testid="remove-interest-0"]')
      expect(removeBtn.classes()).toContain('min-h-11')
      await removeBtn.trigger('click')
      expect(wrapper.emitted('save-interests')).toHaveLength(1)
      expect(wrapper.get('[data-testid="consequence-example-interests"]').text()).toContain('Remove "Coffee roasting"')
      await wrapper.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')
      expect(wrapper.emitted('save-interests')?.[1]?.[0]).toEqual(['Endurance running', exact120])

      // Removing the LAST remaining tag routes through Clear preference consequence strip
      await wrapper.setProps({
        entry: makePreferenceEntry('example_interests', {
          exampleInterests: ['Endurance running'],
        }),
      })
      await wrapper.get('[data-testid="consequence-example-interests-cancel"]').trigger('click')
      await wrapper.get('[data-testid="remove-interest-0"]').trigger('click')
      expect(wrapper.get('[data-testid="consequence-example-interests"]').text()).toContain('clear Example interests')
      await wrapper.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')
      expect(wrapper.emitted('clear-preference')).toHaveLength(1)
    })

    it('renders active Void/thread override notices for thread_override and disabled_by_thread without copying legacy values', async () => {
      const view = makePreferencesView({
        preferences: [
          makePreferenceEntry('representation', {
            effectiveSource: 'thread_override',
            threadOverrideState: 'active',
            threadOverrideValue: 'worked_examples_first',
            threadOverrideRevision: 2,
          }),
          makePreferenceEntry('practice_style'),
          makePreferenceEntry('pace', {
            effectiveSource: 'disabled_by_thread',
            threadOverrideState: 'disabled',
            threadOverrideValue: null,
            threadOverrideRevision: 1,
          }),
          makePreferenceEntry('example_interests'),
        ],
      })

      const wrapper = await mountSuspended(PreferencesControlsPane, {
        props: {
          view,
          clearKnowledgeState: emptyActionState(),
          personalizationState: emptyActionState(),
          preferenceStates: emptyPreferenceStates(),
          mappingControlState: emptyActionState(),
        },
      })

      const overrideNotice = wrapper.get('[data-testid="thread-override-notice-representation"]')
      expect(overrideNotice.attributes('data-override-source')).toBe('thread_override')
      expect(overrideNotice.text()).toContain('Active study thread overrides this setting')
      expect(overrideNotice.text()).toContain('without copying legacy values')

      const suppressedNotice = wrapper.get('[data-testid="thread-override-notice-pace"]')
      expect(suppressedNotice.attributes('data-override-source')).toBe('disabled_by_thread')
      expect(suppressedNotice.text()).toContain('Active study thread suppresses your profile default')
      assertNoForbiddenCopy(wrapper.text())
    })

    it('handles Clear Knowledge estimates, Pause & Resume personalization, and optimistic revision conflict errors cleanly', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: false,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      preferencesData.value = makePreferencesView()

      clearKnowledgeMock
        .mockRejectedValueOnce(new Error('Optimistic state revision conflict: expected 12, found 13'))
        .mockResolvedValueOnce({ status: 'ok', receipt: { knowledgeResetEpoch: 1 } })
      setPersonalizationMock
        .mockResolvedValueOnce({ status: 'ok', receipt: { enabled: false, useEpoch: 1 } })
        .mockResolvedValueOnce({ status: 'ok', receipt: { enabled: true, useEpoch: 2 } })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="index-section-preferences"]').trigger('click')
      await flushPromises()

      // 1. Clear Knowledge estimates: revision conflict error renders WCAG-AA role="alert"
      await wrapper.get('[data-testid="action-clear-knowledge"]').trigger('click')
      expect(clearKnowledgeMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-clear-knowledge"]').text()).toContain('authoritative Mastery Ladder rungs remain intact')
      await wrapper.get('[data-testid="consequence-clear-knowledge-confirm"]').trigger('click')
      await flushPromises()

      const errAlert = wrapper.get('[data-testid="consequence-clear-knowledge-error"]')
      expect(errAlert.attributes('role')).toBe('alert')
      expect(errAlert.text()).toContain('updated in another tab or session')
      expect(errAlert.get('svg').classes()).toContain('text-[var(--learn-error)]')
      expect(errAlert.get('p').classes()).toContain('text-foreground')
      expect(errAlert.get('p').classes()).not.toContain('text-destructive')

      // Reactive refresh updates stateRevision to 13 -> retry succeeds
      preferencesData.value = makePreferencesView({
        modelControlState: {
          ...makePreferencesView().modelControlState,
          stateRevision: 13,
        },
      })
      await flushPromises()
      await wrapper.get('[data-testid="consequence-clear-knowledge-confirm"]').trigger('click')
      await flushPromises()
      expect(clearKnowledgeMock).toHaveBeenLastCalledWith(expect.objectContaining({
        expectedStateRevision: 13,
        idempotencyKey: expect.stringMatching(/^hyl-clear-knowledge:/),
      }))
      expect(wrapper.get('[data-testid="consequence-clear-knowledge"]').text()).toContain('Knowledge estimates cleared')

      // 2. Pause personalization -> reactive flip to enabled: false keeps paused confirmation copy intact
      await wrapper.get('[data-testid="action-toggle-personalization"]').trigger('click')
      expect(setPersonalizationMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-personalization"]').text()).toContain('Stops new Model ingestion')
      await wrapper.get('[data-testid="consequence-personalization-confirm"]').trigger('click')
      await flushPromises()
      expect(setPersonalizationMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
        enabled: false,
        expectedStateRevision: 13,
      }))

      preferencesData.value = makePreferencesView({
        modelControlState: {
          ...makePreferencesView().modelControlState,
          enabled: false,
          stateRevision: 14,
          disabledAtUtcMs: Date.UTC(2026, 10, 20),
          disabledUtcDate: '2026-11-20',
        },
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-personalization"]').text()).toContain('Learner Model personalization paused')
      expect(wrapper.get('[data-testid="personalization-paused-banner"]').text()).toContain('Nov 20, 2026 (UTC)')
      expect(wrapper.get('[data-testid="action-toggle-personalization"]').text()).toContain('Resume personalization')

      // Dismiss and resume personalization
      await wrapper.get('[data-testid="consequence-personalization-close"]').trigger('click')
      await wrapper.get('[data-testid="action-toggle-personalization"]').trigger('click')
      expect(wrapper.get('[data-testid="consequence-personalization"]').text()).toContain('fresh epoch with no catch-up')
      await wrapper.get('[data-testid="consequence-personalization-confirm"]').trigger('click')
      await flushPromises()
      expect(setPersonalizationMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
        enabled: true,
        expectedStateRevision: 14,
      }))
      expect(wrapper.get('[data-testid="consequence-personalization"]').text()).toContain('resumed (fresh epoch started)')
    })
  })

  describe('ConceptMappingReviewStrip — state badges, state-valid action gating, consequence strips & reactive persistence', () => {
    it('distinguishes approved exact, suggested, disputed, and revoked mappings with state-valid action buttons', async () => {
      const view = makePreferencesView()
      const wrapper = await mountSuspended(ConceptMappingReviewStrip, {
        props: {
          mappings: view.conceptMappings,
          actionState: emptyActionState<ConceptMappingControlResult>(),
        },
      })

      expect(wrapper.get(`[data-testid="mapping-status-${mappingApprovedId}"]`).text()).toBe('Approved exact')
      expect(wrapper.get(`[data-testid="mapping-status-${mappingSuggestedId}"]`).text()).toBe('Suggested (unapproved)')
      expect(wrapper.get(`[data-testid="mapping-status-${mappingDisputedId}"]`).text()).toBe('Disputed')
      expect(wrapper.get(`[data-testid="mapping-status-${mappingRevokedId}"]`).text()).toBe('Revoked')

      // Approved: Flag + Revoke, NO Confirm
      expect(wrapper.find(`[data-testid="mapping-confirm-${mappingApprovedId}"]`).exists()).toBe(false)
      expect(wrapper.find(`[data-testid="mapping-dispute-${mappingApprovedId}"]`).exists()).toBe(true)
      expect(wrapper.find(`[data-testid="mapping-revoke-${mappingApprovedId}"]`).exists()).toBe(true)

      // Suggested: Confirm + Flag, NO Revoke
      expect(wrapper.find(`[data-testid="mapping-confirm-${mappingSuggestedId}"]`).exists()).toBe(true)
      expect(wrapper.find(`[data-testid="mapping-dispute-${mappingSuggestedId}"]`).exists()).toBe(true)
      expect(wrapper.find(`[data-testid="mapping-revoke-${mappingSuggestedId}"]`).exists()).toBe(false)

      // Disputed: Confirm + Revoke, NO Flag
      expect(wrapper.find(`[data-testid="mapping-confirm-${mappingDisputedId}"]`).exists()).toBe(true)
      expect(wrapper.find(`[data-testid="mapping-dispute-${mappingDisputedId}"]`).exists()).toBe(false)
      expect(wrapper.find(`[data-testid="mapping-revoke-${mappingDisputedId}"]`).exists()).toBe(true)

      // Revoked: NO mutation buttons
      expect(wrapper.find(`[data-testid="mapping-confirm-${mappingRevokedId}"]`).exists()).toBe(false)
      expect(wrapper.find(`[data-testid="mapping-dispute-${mappingRevokedId}"]`).exists()).toBe(false)
      expect(wrapper.find(`[data-testid="mapping-revoke-${mappingRevokedId}"]`).exists()).toBe(false)
      expect(wrapper.get(`[data-testid="mapping-inactive-note-${mappingRevokedId}"]`).text()).toContain('revoked')

      assertNoForbiddenCopy(wrapper.text())
    })

    it('fires exact backend mutations for Confirm, Flag, and Revoke after consequence strips and persists confirmations across reactive updates', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: false,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      preferencesData.value = makePreferencesView()

      approveMappingMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { mappingId: mappingSuggestedId, state: 'approved' },
      })
      disputeMappingMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { mappingId: mappingApprovedId, state: 'disputed' },
      })
      revokeMappingMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { mappingId: mappingDisputedId, state: 'revoked' },
      })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="index-section-preferences"]').trigger('click')
      await flushPromises()

      // 1. Confirm suggested mapping -> passes mappingId, expectedMappingRevision, equivalenceBasis, idempotencyKey
      await wrapper.get(`[data-testid="mapping-confirm-${mappingSuggestedId}"]`).trigger('click')
      expect(approveMappingMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-concept-mapping"]').text()).toContain('carries actual verified results without creating new ones')
      await wrapper.get('[data-testid="consequence-concept-mapping-confirm"]').trigger('click')
      await flushPromises()
      expect(approveMappingMock).toHaveBeenCalledWith(expect.objectContaining({
        mappingId: mappingSuggestedId,
        expectedMappingRevision: 1,
        equivalenceBasis: expect.any(String),
        reasonCode: 'learner_approved',
        idempotencyKey: expect.stringMatching(/^hyl-approve-mapping-/),
      }))

      // Reactive update flips mappingSuggestedId to approved: confirmation stays mounted!
      const updatedItems = makeMappings().map(item =>
        item.mappingId === mappingSuggestedId
          ? { ...item, state: 'approved' as const, mappingRevision: 2 }
          : item,
      )
      preferencesData.value = makePreferencesView({
        conceptMappings: {
          approvedCount: 2,
          suggestedCount: 0,
          disputedCount: 1,
          hasMore: false,
          items: updatedItems,
        },
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-concept-mapping"]').text()).toContain('Concept association confirmed')

      // 2. Flag approved mapping -> passes mappingId, expectedMappingRevision, idempotencyKey
      await wrapper.get(`[data-testid="mapping-dispute-${mappingApprovedId}"]`).trigger('click')
      expect(disputeMappingMock).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="consequence-concept-mapping-confirm"]').trigger('click')
      await flushPromises()
      expect(disputeMappingMock).toHaveBeenCalledWith(expect.objectContaining({
        mappingId: mappingApprovedId,
        expectedMappingRevision: 4,
        idempotencyKey: expect.stringMatching(/^hyl-dispute-mapping-/),
      }))
      expect(wrapper.get('[data-testid="consequence-concept-mapping"]').text()).toContain('Concept association flagged for review')

      // 3. Revoke disputed mapping -> passes mappingId, expectedMappingRevision, idempotencyKey
      await wrapper.get(`[data-testid="mapping-revoke-${mappingDisputedId}"]`).trigger('click')
      expect(revokeMappingMock).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="consequence-concept-mapping-confirm"]').trigger('click')
      await flushPromises()
      expect(revokeMappingMock).toHaveBeenCalledWith(expect.objectContaining({
        mappingId: mappingDisputedId,
        expectedMappingRevision: 2,
        reasonCode: 'learner_revoked',
        idempotencyKey: expect.stringMatching(/^hyl-revoke-mapping-/),
      }))
      expect(wrapper.get('[data-testid="consequence-concept-mapping"]').text()).toContain('Concept association revoked')
    })
  })

  describe('Accessibility, break-ui stress cases, epoch guards & #642 off-state parity', () => {
    it('restores focus on Escape/Cancel, keeps conditional aria-controls clean, enforces min-h-11 and text-xs floor, and wraps 120-char strings', async () => {
      const longTitle = 'M'.repeat(120)
      const view = makePreferencesView({
        preferences: [
          makePreferenceEntry('representation'),
          makePreferenceEntry('practice_style'),
          makePreferenceEntry('pace'),
          makePreferenceEntry('example_interests', {
            exampleInterests: [longTitle],
          }),
        ],
        conceptMappings: {
          approvedCount: 1,
          suggestedCount: 0,
          disputedCount: 0,
          hasMore: false,
          items: [{
            ...makeMappings()[0]!,
            conceptTitle: longTitle,
            capabilityTitle: 'N'.repeat(120),
          }],
        },
      })

      const wrapper = await mountSuspended(PreferencesControlsPane, {
        attachTo: document.body,
        props: {
          view,
          clearKnowledgeState: emptyActionState(),
          personalizationState: emptyActionState(),
          preferenceStates: emptyPreferenceStates(),
          mappingControlState: emptyActionState(),
        },
      })

      try {
        expect(wrapper.html()).not.toContain('text-[11px]')
        assertNoForbiddenCopy(wrapper.text())
        expect(wrapper.get('[data-testid="interest-tag-0"]').text()).toContain(longTitle)

        // Closed triggers have no dangling aria-controls
        const pauseBtn = wrapper.get('[data-testid="action-toggle-personalization"]')
        const clearKnowBtn = wrapper.get('[data-testid="action-clear-knowledge"]')
        expect(pauseBtn.attributes('aria-controls')).toBeUndefined()
        expect(clearKnowBtn.attributes('aria-controls')).toBeUndefined()
        expect(pauseBtn.classes()).toContain('min-h-11')
        expect(clearKnowBtn.classes()).toContain('min-h-11')

        // Open Pause personalization -> Escape from trigger dismisses and restores focus
        await pauseBtn.trigger('click')
        expect(pauseBtn.attributes('aria-expanded')).toBe('true')
        expect(pauseBtn.attributes('aria-controls')).toBe('consequence-personalization')
        await pauseBtn.trigger('keydown', { key: 'Escape' })
        await flushPromises()
        expect(wrapper.find('[data-testid="consequence-personalization"]').exists()).toBe(false)
        expect(pauseBtn.attributes('aria-controls')).toBeUndefined()
        expect(document.activeElement).toBe(pauseBtn.element)

        // Open Clear Knowledge -> Cancel restores focus
        await clearKnowBtn.trigger('click')
        await wrapper.get('[data-testid="consequence-clear-knowledge-cancel"]').trigger('click')
        await flushPromises()
        expect(document.activeElement).toBe(clearKnowBtn.element)
      }
      finally {
        wrapper.unmount()
      }
    })

    it('drops stale in-flight E15 mutations when threadId switches and uses distinct idempotency keys for distinct preference values', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      preferencesData.value = makePreferencesView()

      const scopedVoid = ref<Id<'learningVoids'> | undefined>(voidId1)
      const scopedThread = ref<Id<'learningThreads'> | undefined>(threadId1)
      let resolvePref!: (value: unknown) => void
      setPreferenceMock
        .mockImplementationOnce(() => new Promise((resolve) => {
          resolvePref = resolve
        }))
        .mockRejectedValueOnce(new Error('Transient'))
        .mockResolvedValueOnce({ status: 'ok', receipt: { preferenceRevision: 4, state: 'active' } })

      const { useHowYoureLearning } = await import('~/composables/useHowYoureLearning')
      let handle!: ReturnType<typeof useHowYoureLearning>
      await mountSuspended(defineComponent({
        setup() {
          handle = useHowYoureLearning({
            learningVoidId: scopedVoid,
            threadId: scopedThread,
            initialSection: 'preferences',
          })
          return () => null
        },
      }))
      await flushPromises()

      // Start setPreference in threadId1, switch threadId mid-flight, settle stale promise
      const pendingCall = handle.setPreference({ key: 'pace', paceValue: 'shorter_steps' })
      scopedThread.value = threadId2
      await flushPromises()
      resolvePref({ status: 'ok', receipt: { preferenceRevision: 4, state: 'active' } })
      expect(await pendingCall).toBe(false)
      expect(handle.preferenceStates.value.pace.result).toBeNull()

      // Retrying with different pace values produces distinct payload-fingerprinted idempotency keys
      await handle.setPreference({ key: 'pace', paceValue: 'shorter_steps' })
      await handle.setPreference({ key: 'pace', paceValue: 'more_detail' })
      const keyA = (setPreferenceMock.mock.calls[1]![0] as { idempotencyKey: string }).idempotencyKey
      const keyB = (setPreferenceMock.mock.calls[2]![0] as { idempotencyKey: string }).idempotencyKey
      expect(keyA).not.toBe(keyB)
    })

    it('executes zero Convex queries or mutations when proofOfLearningUi is off (#642 off-state parity)', async () => {
      phaseEFlag.hasPhaseE = false
      phaseEFlag.proofOfLearningUi = false

      const { useHowYoureLearning } = await import('~/composables/useHowYoureLearning')
      let handle!: ReturnType<typeof useHowYoureLearning>
      await mountSuspended(defineComponent({
        setup() {
          handle = useHowYoureLearning({ initialSection: 'preferences' })
          return () => null
        },
      }))
      await flushPromises()

      handle.selectSection('support')
      await flushPromises()
      expect(await handle.clearSupportObservations()).toBe(false)
      expect(await handle.clearKnowledgeEstimates()).toBe(false)
      expect(await handle.setPersonalizationEnabled(false)).toBe(false)
      expect(await handle.setPreference({ key: 'pace', paceValue: 'shorter_steps' })).toBe(false)
      expect(await handle.disablePreference('pace')).toBe(false)
      expect(await handle.clearPreference('pace')).toBe(false)
      expect(await handle.approveConceptMapping(makeMappings()[1]!)).toBe(false)
      expect(await handle.disputeConceptMappingById(makeMappings()[0]!)).toBe(false)
      expect(await handle.revokeConceptMappingById(makeMappings()[0]!)).toBe(false)

      expect(queryCalls).toHaveLength(0)
      expect(setPreferenceMock).not.toHaveBeenCalled()
      expect(clearSupportMock).not.toHaveBeenCalled()
      expect(clearKnowledgeMock).not.toHaveBeenCalled()
      expect(setPersonalizationMock).not.toHaveBeenCalled()
      expect(approveMappingMock).not.toHaveBeenCalled()
    })
  })

  describe('Review regression guards (P1/P2/P3)', () => {
    it('[P1-1, P1-4, P3] never falls back to sibling dispute when targeted dispute vanishes, guards pending buttons, and restores fallback focus to pane heading', async () => {
      const dispute1 = {
        disputeEventId: disputeEventId1,
        targetKey: `${conceptId1}:${capabilityId1}`,
        conceptTitle: 'Michaelis-Menten curve interpretation',
        disputeLayer: 'support' as const,
        reasonCode: 'owner_dispute_support',
        disputedSubmissionId: null,
        createdAtUtcMs: Date.UTC(2026, 10, 19),
        utcDate: '2026-11-19',
      }
      const dispute2 = {
        disputeEventId: disputeEventId2,
        targetKey: `${conceptId2}:${capabilityId2}`,
        conceptTitle: 'Open-market operations',
        disputeLayer: 'support' as const,
        reasonCode: 'owner_dispute_assistance',
        disputedSubmissionId: null,
        createdAtUtcMs: Date.UTC(2026, 10, 20),
        utcDate: '2026-11-20',
      }

      const wrapper = await mountSuspended(SupportObservationsPane, {
        attachTo: document.body,
        props: {
          view: makeSupportView({ openDisputes: [dispute1, dispute2] }),
          clearSupportState: emptyActionState(),
          withdrawDisputeState: emptyActionState(),
        },
      })

      try {
        // Open withdraw strip on dispute1
        await wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
        expect(wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId1}"]`).attributes('aria-expanded')).toBe('true')
        expect(wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId2}"]`).attributes('aria-expanded')).toBe('false')
        expect(wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId2}"]`).attributes('aria-controls')).toBeUndefined()

        // While pending, Clear and sibling Withdraw buttons are disabled and cannot clobber active strip
        await wrapper.setProps({
          withdrawDisputeState: { pending: true, error: null, result: null },
        })
        expect(wrapper.get('[data-testid="action-clear-support"]').attributes('disabled')).toBeDefined()
        expect(wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId2}"]`).attributes('disabled')).toBeDefined()
        await wrapper.get('[data-testid="action-clear-support"]').trigger('click')
        expect(wrapper.find('[data-testid="consequence-clear-support"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="consequence-support-withdraw-dispute"]').exists()).toBe(true)

        // If dispute1 vanishes before commit (idle state), strip closes cleanly and NEVER falls back to dispute2
        await wrapper.setProps({
          view: makeSupportView({ openDisputes: [dispute2] }),
          withdrawDisputeState: emptyActionState(),
        })
        expect(wrapper.find('[data-testid="consequence-support-withdraw-dispute"]').exists()).toBe(false)
        expect(wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId2}"]`).attributes('aria-expanded')).toBe('false')
        expect(wrapper.emitted('withdraw-dispute')).toBeUndefined()

        // Dismissing a completed withdraw whose row unmounted focuses the pane heading fallback (not document.body)
        await wrapper.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId2}"]`).trigger('click')
        await wrapper.setProps({
          view: makeSupportView({ openDisputes: [] }),
          withdrawDisputeState: { pending: false, error: null, result: { withdrawnDisputeEventId: disputeEventId2 } },
        })
        await wrapper.get('[data-testid="consequence-support-withdraw-dispute-close"]').trigger('click')
        await flushPromises()
        expect(document.activeElement).toBe(wrapper.get('h2').element)
      }
      finally {
        wrapper.unmount()
      }
    })

    it('[P1-2, P2-2, P3] discloses re-activation on disabled example_interests add/remove, recomputes remaining live, and normalizes live char counter', async () => {
      const disabledEntry = makePreferenceEntry('example_interests', {
        ownerState: 'disabled',
        canDisable: false,
        canClear: true,
        exampleInterests: ['Coffee roasting', 'Endurance running'],
      })

      const wrapper = await mountSuspended(ExampleInterestsEditor, {
        props: {
          entry: disabledEntry,
          actionState: emptyActionState<PreferenceActionResult>(),
        },
      })

      // Normalized whitespace live count agrees with validation
      const input = wrapper.get('[data-testid="example-interest-input"]')
      await input.setValue('   Jazz   harmony   ')
      expect(wrapper.get('[data-testid="example-interest-char-count"]').text()).toBe('12 / 120')

      // Adding while disabled routes through pre-commit InlineConsequenceStrip disclosing re-activation
      await wrapper.get('[data-testid="example-interests-form"]').trigger('submit')
      expect(wrapper.emitted('save-interests')).toBeUndefined()
      const addStrip = wrapper.get('[data-testid="consequence-example-interests"]')
      expect(addStrip.text()).toContain('re-enable Example interests')
      await wrapper.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')
      expect(wrapper.emitted('save-interests')?.[0]?.[0]).toEqual(['Coffee roasting', 'Endurance running', 'Jazz harmony'])

      // Dismiss and open Remove while disabled -> discloses re-enablement and recomputes remaining live
      await wrapper.get('[data-testid="consequence-example-interests-cancel"]').trigger('click')
      await wrapper.get('[data-testid="remove-interest-0"]').trigger('click')
      expect(wrapper.get('[data-testid="consequence-example-interests"]').text()).toContain('re-enable Example interests')

      // Reactive update adds 'Jazz harmony' BEFORE user confirms removal of 'Coffee roasting'
      await wrapper.setProps({
        entry: makePreferenceEntry('example_interests', {
          ownerState: 'disabled',
          canDisable: false,
          canClear: true,
          exampleInterests: ['Coffee roasting', 'Endurance running', 'Jazz harmony'],
        }),
      })
      await wrapper.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')
      expect(wrapper.emitted('save-interests')?.[1]?.[0]).toEqual(['Endurance running', 'Jazz harmony'])

      // Reactive update removes sibling so 'Coffee roasting' is now the ONLY tag -> confirming routes to clear-preference
      await wrapper.setProps({
        entry: makePreferenceEntry('example_interests', {
          ownerState: 'active',
          exampleInterests: ['Coffee roasting'],
        }),
      })
      await wrapper.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')
      expect(wrapper.emitted('clear-preference')).toHaveLength(1)
    })

    it('[P1-3] resets action states and drops mid-flight mutations when switching activeSection', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      preferencesData.value = makePreferencesView()

      let resolvePref!: (value: unknown) => void
      setPreferenceMock.mockImplementationOnce(() => new Promise((resolve) => {
        resolvePref = resolve
      }))

      const { useHowYoureLearning } = await import('~/composables/useHowYoureLearning')
      let handle!: ReturnType<typeof useHowYoureLearning>
      await mountSuspended(defineComponent({
        setup() {
          handle = useHowYoureLearning({ initialSection: 'preferences' })
          return () => null
        },
      }))
      await flushPromises()

      const pendingCall = handle.setPreference({ key: 'pace', paceValue: 'shorter_steps' })
      handle.selectSection('support')
      await flushPromises()

      resolvePref({ status: 'ok', receipt: { preferenceRevision: 4, state: 'active' } })
      expect(await pendingCall).toBe(false)
      expect(handle.preferenceStates.value.pace.result).toBeNull()
      expect(handle.preferenceStates.value.pace.pending).toBe(false)
    })

    it('[P2-1] omits equivalenceBasis and uses context-only copy when approving a non-exact concept mapping', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: false,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      preferencesData.value = makePreferencesView()
      approveMappingMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { mappingId: mappingDisputedId, state: 'approved' },
      })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()
      await wrapper.get('[data-testid="index-section-preferences"]').trigger('click')
      await flushPromises()

      // mappingDisputedId has relation: 'narrower'
      await wrapper.get(`[data-testid="mapping-confirm-${mappingDisputedId}"]`).trigger('click')
      const strip = wrapper.get('[data-testid="consequence-concept-mapping"]')
      expect(strip.text()).toContain('narrower association records the conceptual link for context without carrying cross-objective mastery evidence')
      expect(strip.text()).not.toContain('exact association')

      await wrapper.get('[data-testid="consequence-concept-mapping-confirm"]').trigger('click')
      await flushPromises()
      const callArg = approveMappingMock.mock.calls[0]![0] as Record<string, unknown>
      expect(callArg.mappingId).toBe(mappingDisputedId)
      expect(callArg).not.toHaveProperty('equivalenceBasis')
      expect(wrapper.get('[data-testid="consequence-concept-mapping"]').text()).toContain('Cross-objective mastery evidence remains limited to approved exact links')
    })

    it('[P2-3, P3] opens Resume strip directly after Pause commit, ignores clicking an already-active chip, and falls back focus to heading when trigger unmounts', async () => {
      const wrapper = await mountSuspended(PreferencesControlsPane, {
        attachTo: document.body,
        props: {
          view: makePreferencesView(),
          clearKnowledgeState: emptyActionState(),
          personalizationState: emptyActionState(),
          preferenceStates: emptyPreferenceStates(),
          mappingControlState: emptyActionState(),
        },
      })

      try {
        // Clicking an already-active chip is a clean no-op
        await wrapper.get('[data-testid="pref-chip-representation-rep.worked_examples_first.v1"]').trigger('click')
        expect(wrapper.emitted('set-preference')).toBeUndefined()

        // Pause personalization -> server flips enabled to false -> Resume button opens fresh Resume strip (not toggle-closing Pause!)
        const toggleBtn = wrapper.get('[data-testid="action-toggle-personalization"]')
        await toggleBtn.trigger('click')
        await wrapper.setProps({
          view: makePreferencesView({
            modelControlState: {
              ...makePreferencesView().modelControlState,
              enabled: false,
              stateRevision: 13,
            },
          }),
          personalizationState: { pending: false, error: null, result: { enabled: false, useEpoch: 1 } },
        })
        expect(toggleBtn.text()).toContain('Resume personalization')
        expect(toggleBtn.attributes('aria-expanded')).toBe('false')
        expect(toggleBtn.attributes('aria-controls')).toBeUndefined()

        await toggleBtn.trigger('click')
        expect(wrapper.emitted('clear-action-state')).toContainEqual(['personalization'])
        expect(wrapper.get('[data-testid="consequence-personalization"]').text()).toContain('Resume Learner Model personalization?')
        expect(toggleBtn.attributes('aria-expanded')).toBe('true')

        // Dismissing Disable strip after trigger unmounted focuses pane heading fallback
        await wrapper.get('[data-testid="pref-disable-representation"]').trigger('click')
        await wrapper.setProps({
          view: makePreferencesView({
            preferences: [
              makePreferenceEntry('representation', {
                ownerState: 'disabled',
                canDisable: false,
                canClear: true,
              }),
              makePreferenceEntry('practice_style'),
              makePreferenceEntry('pace'),
              makePreferenceEntry('example_interests'),
            ],
          }),
          preferenceStates: {
            ...emptyPreferenceStates(),
            representation: {
              pending: false,
              error: null,
              result: { key: 'representation', operation: 'disable', state: 'disabled', preferenceRevision: 3 },
            },
          },
        })
        await wrapper.get('[data-testid="consequence-pref-representation-close"]').trigger('click')
        await flushPromises()
        expect(document.activeElement).toBe(wrapper.get('h2').element)
      }
      finally {
        wrapper.unmount()
      }
    })

    it('[Stage B P2/P3] restores focus to non-disabled heading after hitting 3-topic cap, disables concurrent controls while pending, wraps disabled notes, and ignores Escape after vanished dispute', async () => {
      // 1. ExampleInterestsEditor: hitting 3-topic cap disables Add + input while connected -> dismiss focuses heading (never document.body)
      const editor = await mountSuspended(ExampleInterestsEditor, {
        attachTo: document.body,
        props: {
          entry: makePreferenceEntry('example_interests', {
            ownerState: 'disabled',
            canDisable: false,
            canClear: true,
            exampleInterests: ['Coffee roasting', 'Endurance running'],
          }),
          actionState: emptyActionState<PreferenceActionResult>(),
        },
      })
      try {
        await editor.get('[data-testid="example-interest-input"]').setValue('Jazz harmony')
        await editor.get('[data-testid="example-interests-form"]').trigger('submit')
        await editor.get('[data-testid="consequence-example-interests-confirm"]').trigger('click')

        // Reactive server update brings count to 3 (cap reached) -> Add button & input are disabled while still connected
        await editor.setProps({
          entry: makePreferenceEntry('example_interests', {
            ownerState: 'active',
            canDisable: true,
            canClear: true,
            exampleInterests: ['Coffee roasting', 'Endurance running', 'Jazz harmony'],
          }),
          actionState: {
            pending: false,
            error: null,
            result: {
              key: 'example_interests',
              operation: 'set',
              state: 'active',
              preferenceRevision: 5,
            },
          },
        })
        expect(editor.get('[data-testid="example-interest-add-btn"]').attributes('disabled')).toBeDefined()
        expect(editor.get('[data-testid="example-interest-input"]').attributes('disabled')).toBeDefined()

        await editor.get('[data-testid="consequence-example-interests-close"]').trigger('click')
        await flushPromises()
        expect(document.activeElement).toBe(editor.get('h3').element)
        expect(document.activeElement).not.toBe(document.body)
      }
      finally {
        editor.unmount()
      }

      // 2. PreferencesControlsPane: pending strip disables concurrent controls and disabled note wraps unbreakable strings
      const prefs = await mountSuspended(PreferencesControlsPane, {
        props: {
          view: makePreferencesView({
            preferences: [
              makePreferenceEntry('representation', {
                ownerState: 'disabled',
                canDisable: false,
                canClear: true,
                cataloguePreferenceId: `rep.${'a'.repeat(80)}.v1`,
              }),
              makePreferenceEntry('practice_style'),
              makePreferenceEntry('pace'),
              makePreferenceEntry('example_interests'),
            ],
          }),
          clearKnowledgeState: emptyActionState(),
          personalizationState: emptyActionState(),
          preferenceStates: emptyPreferenceStates(),
          mappingControlState: emptyActionState(),
        },
      })
      expect(prefs.get('[data-testid="pref-saved-disabled-note-representation"]').classes()).toContain('break-words')

      await prefs.get('[data-testid="action-clear-knowledge"]').trigger('click')
      await prefs.setProps({
        clearKnowledgeState: { pending: true, error: null, result: null },
      })
      expect(prefs.get('[data-testid="action-toggle-personalization"]').attributes('disabled')).toBeDefined()
      expect(prefs.get('[data-testid="action-clear-knowledge"]').attributes('disabled')).toBeDefined()
      expect(prefs.get('[data-testid="pref-disable-practice_style"]').attributes('disabled')).toBeDefined()
      expect(prefs.get('[data-testid="pref-clear-practice_style"]').attributes('disabled')).toBeDefined()
      expect(prefs.get('[data-testid="pref-reenable-representation"]').attributes('disabled')).toBeDefined()

      // 3. SupportObservationsPane: Escape does not steal focus after targeted dispute vanishes while idle
      const dispute1 = {
        disputeEventId: disputeEventId1,
        targetKey: `${conceptId1}:${capabilityId1}`,
        conceptTitle: 'Michaelis-Menten curve interpretation',
        disputeLayer: 'support' as const,
        reasonCode: 'owner_dispute_support',
        disputedSubmissionId: null,
        createdAtUtcMs: Date.UTC(2026, 10, 19),
        utcDate: '2026-11-19',
      }
      const support = await mountSuspended(SupportObservationsPane, {
        attachTo: document.body,
        props: {
          view: makeSupportView({ openDisputes: [dispute1] }),
          clearSupportState: emptyActionState(),
          withdrawDisputeState: emptyActionState(),
        },
      })
      try {
        await support.get(`[data-testid="support-withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
        await support.setProps({
          view: makeSupportView({ openDisputes: [] }),
        })
        await flushPromises()
        const clearBtn = support.get('[data-testid="action-clear-support"]').element as HTMLButtonElement
        clearBtn.focus()
        expect(document.activeElement).toBe(clearBtn)

        await support.get('[data-testid="support-observations-pane"]').trigger('keydown', { key: 'Escape' })
        await flushPromises()
        expect(document.activeElement).toBe(clearBtn)
      }
      finally {
        support.unmount()
      }
    })
  })
})
