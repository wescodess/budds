import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  LEARN_V2_PROOF_OF_LEARNING_VERSION,
  type ConceptProofDetailV1,
  type FreshConceptCheckResultV1,
  type HowYoureLearningIndexItemV1,
  type HowYoureLearningIndexResponseV1,
  type ProofUnavailableReasonV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type { LearnMasteryLadderRung } from '~~/shared/learn-v2-mastery-ladder'
import SplitNotebookShell from '~/components/learn/how-youre-learning/SplitNotebookShell.vue'
import ConceptDetailPane from '~/components/learn/how-youre-learning/ConceptDetailPane.vue'
import MasteryLadderTrack from '~/components/learn/how-youre-learning/MasteryLadderTrack.vue'
import ProofOfLearningComparison from '~/components/learn/how-youre-learning/ProofOfLearningComparison.vue'
import UnavailableEvidenceNotice from '~/components/learn/how-youre-learning/UnavailableEvidenceNotice.vue'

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
const detailData = ref<ConceptProofDetailV1 | { version: typeof LEARN_V2_PROOF_OF_LEARNING_VERSION, status: 'disabled', reasonCodes: ['disabled'] } | null>(null)
const queryCalls: Array<{ fn: string, args: unknown }> = []
const freshCheckMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const openDisputeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const withdrawDisputeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const disputeMappingMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()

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
  if (fn.includes('getConceptProofDetail')) {
    return { data: detailData, pending: ref(false) }
  }
  return { data: ref(null), pending: ref(false) }
})

mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const fn = getFunctionName(reference as never)
  if (fn.includes('requestFreshConceptCheck')) return { mutate: freshCheckMock }
  if (fn.includes('openEvidenceDispute')) return { mutate: openDisputeMock }
  if (fn.includes('withdrawEvidenceDispute')) return { mutate: withdrawDisputeMock }
  if (fn.includes('disputeConceptMapping')) return { mutate: disputeMappingMock }
  return { mutate: vi.fn() }
})

const conceptId1 = 'concept_enzyme_1' as Id<'learnConcepts'>
const capabilityId1 = 'cap_enzyme_1' as Id<'learnConceptCapabilities'>
const conceptId2 = 'concept_macro_2' as Id<'learnConcepts'>
const capabilityId2 = 'cap_macro_2' as Id<'learnConceptCapabilities'>
const voidId1 = 'void_bio_201' as Id<'learningVoids'>
const objectiveId1 = 'obj_bio_kinetics' as Id<'learnObjectives'>
const blueprintId1 = 'bp_bio_1' as Id<'learnBlueprintRevisions'>
const mappingId1 = 'map_bio_1' as Id<'learnConceptMappings'>
const coldSubmissionId = 'resp_cold_1' as Id<'learnResponses'>
const laterSubmissionId = 'resp_later_1' as Id<'learnResponses'>
const disputeEventId1 = 'evt_dispute_1' as Id<'learnLearnerModelEvents'>
const disputeEventId2 = 'evt_dispute_2' as Id<'learnLearnerModelEvents'>
const openOpportunityId = 'opp_open_1' as Id<'learnAssessmentOpportunities'>
const openThreadId = 'thread_open_check_1' as Id<'learningThreads'>

function makeIndexItem(overrides: Partial<HowYoureLearningIndexItemV1> = {}): HowYoureLearningIndexItemV1 {
  return {
    targetKey: `${conceptId1}:${capabilityId1}`,
    conceptId: conceptId1,
    title: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
    capabilityId: capabilityId1,
    capabilityTitle: 'Distinguish competitive and non-competitive inhibition on Km and Vmax',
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
    ...overrides,
  }
}

function makeDetail(overrides: Partial<ConceptProofDetailV1> = {}): ConceptProofDetailV1 {
  return {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'ok',
    targetKey: `${conceptId1}:${capabilityId1}`,
    concept: {
      conceptId: conceptId1,
      title: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
      canonicalDefinition: 'Competitive inhibitors bind the active site; non-competitive inhibitors bind an allosteric site.',
      status: 'active',
      currentRevision: 2,
    },
    capability: {
      capabilityId: capabilityId1,
      title: 'Predict Km and Vmax shifts under different inhibitor types',
      coverageSummary: 'Analyze kinetic curves and predict active-site vs allosteric effects.',
      depth: 'apply',
      transferDemand: 'near',
      permittedSupport: 'unassisted',
    },
    mapping: {
      status: 'approved',
      approvedMappingCount: 1,
      disputedMappingCount: 0,
      primaryMappingId: mappingId1,
      primaryMappingRevision: 4,
      learningVoidId: voidId1,
      voidTitle: 'Biology 201',
      objectiveId: objectiveId1,
      objectiveTitle: 'Enzymes & kinetics',
    },
    sourceLineage: {
      hasT0Source: true,
      sourceRemoved: false,
      t2Only: false,
      sourceRemovedAtUtcMs: null,
      sourceRemovedUtcDate: null,
    },
    masteryLadder: {
      rung: 'retained',
      liveReadiness: true,
      availability: 'available',
      practisingAtUtcMs: Date.UTC(2026, 8, 28),
      practisingUtcDate: '2026-09-28',
      independentPassDatesUtcMs: [Date.UTC(2026, 9, 2), Date.UTC(2026, 9, 4), Date.UTC(2026, 9, 7)],
      independentPassUtcDates: ['2026-10-02', '2026-10-04', '2026-10-07'],
      independentAttainedAtUtcMs: Date.UTC(2026, 9, 7),
      independentAttainedUtcDate: '2026-10-07',
      retainedPassDatesUtcMs: [Date.UTC(2026, 9, 16), Date.UTC(2026, 9, 27), Date.UTC(2026, 10, 11)],
      retainedPassUtcDates: ['2026-10-16', '2026-10-27', '2026-11-11'],
      retainedAttainedAtUtcMs: Date.UTC(2026, 10, 11),
      retainedAttainedUtcDate: '2026-11-11',
      lastVerifiedResultAtUtcMs: Date.UTC(2026, 10, 11),
      lastVerifiedResultUtcDate: '2026-11-11',
      revokedAtUtcMs: null,
      revokedUtcDate: null,
      nextRetainedWindowAtUtcMs: null,
      nextRetainedWindowUtcDate: null,
    },
    knowledgeEstimate: {
      uncertainty: 'ready',
      direction: 'more_passes',
      freshnessBucket: 'within_30_days',
      latestEvidenceAtUtcMs: Date.UTC(2026, 10, 11),
      latestEvidenceUtcDate: '2026-11-11',
      withheldByOpenDispute: false,
      withheldByModelPaused: false,
      withheldByOpenCheck: false,
    },
    openCheck: {
      isOpen: false,
      assessmentOpportunityId: null,
      learningVoidId: null,
      objectiveId: null,
      studySessionId: null,
      threadId: null,
      checkKind: null,
      dueAtUtcMs: null,
      closeAtUtcMs: null,
    },
    proofComparison: {
      availability: 'available',
      unavailableReason: null,
      secondaryReasons: [],
      coldWork: {
        role: 'cold',
        submissionId: coldSubmissionId,
        acceptedAtUtcMs: Date.UTC(2026, 8, 28),
        utcDate: '2026-09-28',
        checkKind: 'measurement_cold',
        assistanceLabel: 'unassisted',
        verdict: 'recorded',
        bodyStatus: 'available',
        promptSummary: 'Predict how increasing substrate affects both inhibitor types.',
        responseExcerpt: 'Both inhibitors slow down the reaction by blocking the enzyme.',
        sealed: true,
        deliveryGrantVerified: true,
      },
      laterWork: {
        role: 'later',
        submissionId: laterSubmissionId,
        acceptedAtUtcMs: Date.UTC(2026, 10, 11),
        utcDate: '2026-11-11',
        checkKind: 'measurement_delayed',
        assistanceLabel: 'unassisted',
        verdict: 'passed',
        bodyStatus: 'available',
        promptSummary: 'Trace Km and Vmax for competitive vs non-competitive inhibition.',
        responseExcerpt: 'Competitive inhibition binds the active site and raises apparent Km while preserving Vmax; non-competitive lowers Vmax without changing Km.',
        sealed: true,
        deliveryGrantVerified: true,
      },
      verdictIntactSummary: null,
    },
    openDisputes: [],
    modelStateRevision: 7,
    asOfUtcMs: Date.UTC(2026, 10, 20),
    ...overrides,
  }
}

function emptyActionState<T>() {
  return { pending: false, error: null, result: null as T | null }
}

function assertNoForbiddenCopy(text: string) {
  expect(text).not.toMatch(/\bMastered\b/i)
  expect(text).not.toMatch(/\d+\s*%/)
  expect(text).not.toMatch(/\bgain score\b/i)
  expect(text).not.toMatch(/\b(?:visual|auditory|kinesthetic)\s+learner\b/i)
  expect(text).not.toMatch(/\bVARK\b/)
}

describe('Phase E14 — Split Notebook shell, Concept Knowledge pane & Proof of Learning', () => {
  beforeEach(() => {
    phaseEFlag.hasPhaseE = false
    phaseEFlag.proofOfLearningUi = false
    accessAllowed.value = true
    accessChecking.value = false
    indexData.value = null
    detailData.value = null
    queryCalls.length = 0
    freshCheckMock.mockReset()
    openDisputeMock.mockReset()
    withdrawDisputeMock.mockReset()
    disputeMappingMock.mockReset()
  })

  describe('MasteryLadderTrack — all 5 rungs and strict copy guardrails', () => {
    it.each<LearnMasteryLadderRung>([
      'unseen',
      'practising',
      'independent',
      'retained',
      'needs_review',
    ])('renders rung %s with UTC dates, accessible semantics, and zero forbidden copy', async (rung) => {
      const base = makeDetail()
      const ladder = {
        ...base.masteryLadder,
        rung,
        revokedUtcDate: rung === 'needs_review' ? '2026-11-29' : null,
        revokedAtUtcMs: rung === 'needs_review' ? Date.UTC(2026, 10, 29) : null,
      }
      const wrapper = await mountSuspended(MasteryLadderTrack, {
        props: { ladder },
      })

      const text = wrapper.text()
      assertNoForbiddenCopy(text)
      expect(wrapper.get('ol[role="list"]').attributes('aria-label')).toBe('Mastery ladder')

      if (rung === 'needs_review') {
        const revokedStep = wrapper.get('[data-testid="ladder-step-needs_review"]')
        expect(revokedStep.attributes('data-ladder-state')).toBe('revoked')
        expect(revokedStep.attributes('aria-current')).toBe('step')
        expect(text).toContain('Needs review')
        expect(text).toContain('Nov 29 UTC')
        expect(text).toContain('3 fresh unseen passes')
      } else {
        const currentStep = wrapper.get(`[data-testid="ladder-step-${rung}"]`)
        expect(currentStep.attributes('data-ladder-state')).toBe('current')
        expect(currentStep.attributes('aria-current')).toBe('step')
        expect(wrapper.find('[data-testid="ladder-step-unseen"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="ladder-step-practising"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="ladder-step-independent"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="ladder-step-retained"]').exists()).toBe(true)
      }
    })
  })

  describe('ProofOfLearningComparison — side-by-side excerpts & purged bodies', () => {
    it('renders post-seal own cold vs later response excerpts with UTC dates and factual What changed summary', async () => {
      const detail = makeDetail()
      const wrapper = await mountSuspended(ProofOfLearningComparison, {
        props: {
          coldWork: detail.proofComparison.coldWork,
          laterWork: detail.proofComparison.laterWork,
        },
      })

      const text = wrapper.text()
      assertNoForbiddenCopy(text)
      expect(wrapper.get('[data-testid="proof-work-excerpt-cold"]').text()).toContain('blocking the enzyme')
      expect(wrapper.get('[data-testid="proof-work-excerpt-later"]').text()).toContain('raises apparent Km')
      expect(wrapper.get('[data-testid="proof-what-changed"]').text()).toContain('What changed:')
      expect(wrapper.get('[data-testid="proof-what-changed"]').text()).toContain('44 days later')
      expect(text).toContain('Sep 28 (UTC)')
      expect(text).toContain('Nov 11 (UTC)')
    })

    it('renders body_purged_verdict_intact honestly when raw response text was purged', async () => {
      const detail = makeDetail()
      const wrapper = await mountSuspended(ProofOfLearningComparison, {
        props: {
          coldWork: {
            ...detail.proofComparison.coldWork!,
            bodyStatus: 'purged',
            responseExcerpt: null,
          },
          laterWork: {
            ...detail.proofComparison.laterWork!,
            bodyStatus: 'purged',
            responseExcerpt: null,
          },
        },
      })

      expect(wrapper.find('[data-testid="proof-work-excerpt-cold"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="proof-work-excerpt-later"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="proof-work-purged-cold"]').text()).toContain('Written response text purged')
      expect(wrapper.get('[data-testid="proof-work-purged-later"]').text()).toContain('Verified verdict intact: Passed on Nov 11, 2026 (UTC)')
      expect(wrapper.get('[data-testid="proof-what-changed"]').text()).toContain('Written response text was purged under retention settings; verified sealed outcomes remain')
      expect(wrapper.get('[data-testid="proof-what-changed"]').text()).not.toContain('Compared your initial sealed cold response')
      assertNoForbiddenCopy(wrapper.text())
    })
  })

  describe('UnavailableEvidenceNotice — all 8 honest ProofUnavailableReasonV1 states', () => {
    const cases: Array<{
      reason: ProofUnavailableReasonV1
      expectedHeadline: string
      patchDetail?: (base: ConceptProofDetailV1) => ConceptProofDetailV1
    }> = [
      {
        reason: 'open_check',
        expectedHeadline: 'Proof of learning paused while your check is open',
        patchDetail: base => ({
          ...base,
          openCheck: {
            isOpen: true,
            assessmentOpportunityId: openOpportunityId,
            learningVoidId: voidId1,
            objectiveId: objectiveId1,
            studySessionId: null,
            threadId: openThreadId,
            checkKind: 'measurement_delayed',
            dueAtUtcMs: Date.UTC(2026, 10, 22),
            closeAtUtcMs: Date.UTC(2026, 10, 23),
          },
          proofComparison: {
            availability: 'unavailable',
            unavailableReason: 'open_check',
            secondaryReasons: [],
            coldWork: null,
            laterWork: null,
            verdictIntactSummary: null,
          },
        }),
      },
      {
        reason: 'open_dispute',
        expectedHeadline: 'Model context withheld during open dispute',
        patchDetail: base => ({
          ...base,
          openDisputes: [{
            disputeEventId: disputeEventId1,
            targetKey: base.targetKey,
            conceptTitle: base.concept.title,
            disputeLayer: 'both',
            reasonCode: 'owner_dispute_result',
            disputedSubmissionId: laterSubmissionId,
            createdAtUtcMs: Date.UTC(2026, 10, 29),
            utcDate: '2026-11-29',
          }],
        }),
      },
      {
        reason: 'source_removed',
        expectedHeadline: 'Backing source withdrawn on Dec 2, 2026 (UTC)',
        patchDetail: base => ({
          ...base,
          sourceLineage: {
            hasT0Source: false,
            sourceRemoved: true,
            t2Only: false,
            sourceRemovedAtUtcMs: Date.UTC(2026, 11, 2),
            sourceRemovedUtcDate: '2026-12-02',
          },
        }),
      },
      {
        reason: 'no_t0_source',
        expectedHeadline: 'Practised with model-assisted examples only',
        patchDetail: base => ({
          ...base,
          sourceLineage: {
            hasT0Source: false,
            sourceRemoved: false,
            t2Only: true,
            sourceRemovedAtUtcMs: null,
            sourceRemovedUtcDate: null,
          },
        }),
      },
      {
        reason: 'body_purged_verdict_intact',
        expectedHeadline: 'Written response text purged under retention settings',
        patchDetail: base => ({
          ...base,
          proofComparison: {
            availability: 'unavailable',
            unavailableReason: 'body_purged_verdict_intact',
            secondaryReasons: ['stale'],
            coldWork: null,
            laterWork: null,
            verdictIntactSummary: {
              coldVerdict: 'recorded',
              coldAcceptedAtUtcMs: Date.UTC(2026, 8, 28),
              coldUtcDate: '2026-09-28',
              laterVerdict: 'passed',
              laterAcceptedAtUtcMs: Date.UTC(2026, 9, 2),
              laterUtcDate: '2026-10-02',
            },
          },
        }),
      },
      {
        reason: 'sparse_unpaired',
        expectedHeadline: 'Proof comparison not ready yet',
      },
      {
        reason: 'stale',
        expectedHeadline: 'Knowledge estimate marked Stale due to age',
        patchDetail: base => ({
          ...base,
          knowledgeEstimate: {
            ...base.knowledgeEstimate,
            uncertainty: 'stale',
            direction: 'none',
            freshnessBucket: 'over_30_days',
            latestEvidenceUtcDate: '2026-10-02',
          },
        }),
      },
      {
        reason: 'model_paused',
        expectedHeadline: 'Learner Model personalization is paused',
        patchDetail: base => ({
          ...base,
          knowledgeEstimate: {
            ...base.knowledgeEstimate,
            uncertainty: 'unavailable',
            direction: 'none',
            withheldByModelPaused: true,
          },
        }),
      },
    ]

    it.each(cases)('renders honest calm copy for $reason', async ({ reason, expectedHeadline, patchDetail }) => {
      const base = makeDetail()
      const detail = patchDetail ? patchDetail(base) : base
      const wrapper = await mountSuspended(UnavailableEvidenceNotice, {
        props: {
          reason,
          secondaryReasons: detail.proofComparison.secondaryReasons,
          detail,
        },
      })

      expect(wrapper.get('[data-testid="unavailable-evidence-notice"]').attributes('data-unavailable-reason')).toBe(reason)
      expect(wrapper.text()).toContain(expectedHeadline)
      assertNoForbiddenCopy(wrapper.text())

      if (reason === 'open_check') {
        const link = wrapper.get('[data-testid="unavailable-go-to-open-check"]')
        expect(link.attributes('href')).toBe(`/app/learn/void/${openThreadId}`)
        expect(link.classes()).toContain('min-h-11')
      }

      if (reason === 'open_dispute') {
        const withdrawBtn = wrapper.get('[data-testid="unavailable-withdraw-dispute-trigger"]')
        expect(withdrawBtn.classes()).toContain('min-h-11')
        // Closed by default: no dangling aria-controls
        expect(withdrawBtn.attributes('aria-expanded')).toBe('false')
        expect(withdrawBtn.attributes('aria-controls')).toBeUndefined()
        await wrapper.setProps({ withdrawStripOpen: true })
        expect(withdrawBtn.attributes('aria-expanded')).toBe('true')
        expect(withdrawBtn.attributes('aria-controls')).toBe('consequence-withdraw-dispute')
        await withdrawBtn.trigger('click')
        expect(wrapper.emitted('request-withdraw-dispute')?.[0]?.[0]).toBe(disputeEventId1)
      }

      if (reason === 'body_purged_verdict_intact') {
        expect(wrapper.text()).toContain('Oct 2, 2026 UTC')
        expect(wrapper.find('[data-testid="unavailable-secondary-stale"]').exists()).toBe(true)
      }
    })

    it('enforces the Open-Check Shield inside ConceptDetailPane (withholding prior excerpts and hiding Request fresh check)', async () => {
      const base = makeDetail()
      const detail: ConceptProofDetailV1 = {
        ...base,
        openCheck: {
          isOpen: true,
          assessmentOpportunityId: openOpportunityId,
          learningVoidId: voidId1,
          objectiveId: objectiveId1,
          studySessionId: null,
          threadId: openThreadId,
          checkKind: 'measurement_delayed',
          dueAtUtcMs: Date.UTC(2026, 10, 22),
          closeAtUtcMs: Date.UTC(2026, 10, 23),
        },
        knowledgeEstimate: {
          ...base.knowledgeEstimate,
          uncertainty: 'unavailable',
          direction: 'none',
          withheldByOpenCheck: true,
        },
        proofComparison: {
          availability: 'unavailable',
          unavailableReason: 'open_check',
          secondaryReasons: [],
          coldWork: null,
          laterWork: null,
          verdictIntactSummary: null,
        },
      }

      const wrapper = await mountSuspended(ConceptDetailPane, {
        props: {
          detail,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      expect(wrapper.find('[data-testid="proof-of-learning-comparison"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="action-request-fresh-check"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="unavailable-go-to-open-check"]').attributes('href')).toBe(`/app/learn/void/${openThreadId}`)
      expect(wrapper.get('[data-testid="evidence-knowledge-estimate"]').text()).toContain('Paused · check open')
      expect(wrapper.text()).not.toContain('more passes than failures')
    })

    it('suppresses Knowledge direction hint when uncertainty is not ready (e.g. sparse)', async () => {
      const base = makeDetail()
      const detail: ConceptProofDetailV1 = {
        ...base,
        masteryLadder: {
          ...base.masteryLadder,
          rung: 'practising',
          independentPassUtcDates: ['2026-10-02'],
          independentPassDatesUtcMs: [Date.UTC(2026, 9, 2)],
        },
        knowledgeEstimate: {
          ...base.knowledgeEstimate,
          uncertainty: 'sparse',
          direction: 'none',
        },
      }
      const wrapper = await mountSuspended(ConceptDetailPane, {
        props: {
          detail,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      expect(wrapper.get('[data-testid="evidence-knowledge-estimate"]').text()).toBe('Sparse · no direction hint yet')
      expect(wrapper.text()).not.toContain('more passes')
    })
  })

  describe('Inline consequence strips & live Convex mutation wiring', () => {
    it('shows pre-commit consequence text before firing mutations and passes revisions + idempotency keys', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true

      const detail = makeDetail({
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: `${conceptId1}:${capabilityId1}`,
          conceptTitle: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
          disputeLayer: 'both',
          reasonCode: 'owner_dispute_result',
          disputedSubmissionId: laterSubmissionId,
          createdAtUtcMs: Date.UTC(2026, 10, 29),
          utcDate: '2026-11-29',
        }],
      })
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: true,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      detailData.value = detail

      freshCheckMock.mockResolvedValueOnce({
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'eligible',
        conceptId: conceptId1,
        capabilityId: capabilityId1,
        handoff: {
          learningVoidId: voidId1,
          blueprintRevisionId: blueprintId1,
          objectiveId: objectiveId1,
          ladderRung: 'retained',
          nextCheckKind: 'retained_transfer',
        },
        asOfUtcMs: Date.UTC(2026, 10, 20),
      })
      openDisputeMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { disputeEventId: disputeEventId1 },
      })
      withdrawDisputeMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { withdrawnDisputeEventId: disputeEventId1 },
      })
      disputeMappingMock.mockResolvedValueOnce({
        status: 'ok',
        receipt: { mappingId: mappingId1 },
      })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      // 1. Request fresh check — opens strip first, zero calls before confirm
      await wrapper.get('[data-testid="action-request-fresh-check"]').trigger('click')
      expect(freshCheckMock).not.toHaveBeenCalled()
      const freshStrip = wrapper.get('[data-testid="consequence-fresh-check"]')
      expect(freshStrip.text()).toContain('A valid failure on an unassisted check moves this concept to Needs review')
      await wrapper.get('[data-testid="consequence-fresh-check-confirm"]').trigger('click')
      await flushPromises()
      expect(freshCheckMock).toHaveBeenCalledWith({
        conceptId: conceptId1,
        capabilityId: capabilityId1,
      })
      expect(wrapper.get('[data-testid="consequence-fresh-check"]').text()).toContain('Eligible for a fresh unseen check')
      expect(wrapper.get('[data-testid="fresh-check-outcome-link"]').attributes('href')).toBe(`/app/learn/${voidId1}`)

      // Escape dismisses open strip
      await wrapper.get('[data-testid="consequence-fresh-check"]').trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('[data-testid="consequence-fresh-check"]').exists()).toBe(false)

      // 2. Dispute record — opens strip first, passes modelStateRevision + idempotencyKey
      await wrapper.get('[data-testid="action-dispute-record"]').trigger('click')
      expect(openDisputeMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-dispute"]').text()).toContain('never grants manual mastery')
      await wrapper.get('[data-testid="consequence-dispute-confirm"]').trigger('click')
      await flushPromises()
      expect(openDisputeMock).toHaveBeenCalledWith(expect.objectContaining({
        disputeKind: 'result',
        disputeLayer: 'both',
        conceptId: conceptId1,
        capabilityId: capabilityId1,
        disputedSubmissionId: laterSubmissionId,
        expectedStateRevision: 7,
        idempotencyKey: expect.stringMatching(/^hyl-open-dispute-/),
      }))
      expect(wrapper.get('[data-testid="consequence-dispute"]').text()).toContain('Dispute recorded')

      // 3. Withdraw dispute — opens strip first, passes disputeEventId + modelStateRevision + idempotencyKey
      await wrapper.get(`[data-testid="withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
      expect(withdrawDisputeMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-withdraw-dispute"]').text()).toContain('returns the record to normal replay')
      await wrapper.get('[data-testid="consequence-withdraw-dispute-confirm"]').trigger('click')
      await flushPromises()
      expect(withdrawDisputeMock).toHaveBeenCalledWith(expect.objectContaining({
        disputeEventId: disputeEventId1,
        expectedStateRevision: 7,
        idempotencyKey: expect.stringMatching(/^hyl-withdraw-dispute-/),
      }))
      expect(wrapper.get('[data-testid="consequence-withdraw-dispute"]').text()).toContain('Dispute withdrawn')

      // 4. Flag concept mapping — opens strip first, passes primaryMappingId + primaryMappingRevision + idempotencyKey
      await wrapper.get('[data-testid="action-check-mapping"]').trigger('click')
      expect(disputeMappingMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="consequence-flag-mapping"]').text()).toContain('invalidates the old link immediately')
      await wrapper.get('[data-testid="consequence-flag-mapping-confirm"]').trigger('click')
      await flushPromises()
      expect(disputeMappingMock).toHaveBeenCalledWith(expect.objectContaining({
        mappingId: mappingId1,
        expectedMappingRevision: 4,
        idempotencyKey: expect.stringMatching(/^hyl-flag-mapping-/),
      }))
      expect(wrapper.get('[data-testid="consequence-flag-mapping"]').text()).toContain('Concept association flagged for review')
    })

    it('clears fresh-check state on dismiss so re-running transitions from teaching_gap_not_met to no_unseen_inventory end-to-end', async () => {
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
      detailData.value = makeDetail()

      freshCheckMock
        .mockResolvedValueOnce({
          version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
          status: 'unavailable',
          conceptId: conceptId1,
          capabilityId: capabilityId1,
          reasonCode: 'teaching_gap_not_met',
          earliestEligibleAtUtcMs: Date.UTC(2026, 10, 25),
          earliestEligibleUtcDate: '2026-11-25',
          openCheck: null,
          asOfUtcMs: Date.UTC(2026, 10, 20),
        })
        .mockResolvedValueOnce({
          version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
          status: 'unavailable',
          conceptId: conceptId1,
          capabilityId: capabilityId1,
          reasonCode: 'no_unseen_inventory',
          earliestEligibleAtUtcMs: null,
          earliestEligibleUtcDate: null,
          openCheck: null,
          asOfUtcMs: Date.UTC(2026, 10, 20),
        })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="action-request-fresh-check"]').trigger('click')
      await wrapper.get('[data-testid="consequence-fresh-check-confirm"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-fresh-check"]').text()).toContain('Nov 25, 2026 (UTC)')

      // Dismiss clears previous outcome so re-opening shows confirmation again and can re-run.
      await wrapper.get('[data-testid="consequence-fresh-check-close"]').trigger('click')
      expect(wrapper.find('[data-testid="consequence-fresh-check"]').exists()).toBe(false)

      await wrapper.get('[data-testid="action-request-fresh-check"]').trigger('click')
      expect(wrapper.find('[data-testid="consequence-fresh-check-confirm"]').exists()).toBe(true)
      await wrapper.get('[data-testid="consequence-fresh-check-confirm"]').trigger('click')
      await flushPromises()
      expect(freshCheckMock).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-testid="consequence-fresh-check"]').text()).toContain('No unseen check case is available yet')
    })

    it('withdraws two sequential open disputes on the same concept and keeps confirmation visible after openDisputes becomes empty', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      const dispute1 = {
        disputeEventId: disputeEventId1,
        targetKey: `${conceptId1}:${capabilityId1}`,
        conceptTitle: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
        disputeLayer: 'knowledge' as const,
        reasonCode: 'owner_dispute_result',
        disputedSubmissionId: laterSubmissionId,
        createdAtUtcMs: Date.UTC(2026, 10, 28),
        utcDate: '2026-11-28',
      }
      const dispute2 = {
        disputeEventId: disputeEventId2,
        targetKey: `${conceptId1}:${capabilityId1}`,
        conceptTitle: 'Enzyme kinetics: competitive vs. non-competitive inhibition',
        disputeLayer: 'support' as const,
        reasonCode: 'owner_dispute_assistance',
        disputedSubmissionId: coldSubmissionId,
        createdAtUtcMs: Date.UTC(2026, 10, 29),
        utcDate: '2026-11-29',
      }
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: true,
        items: [makeIndexItem()],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 29),
      }
      detailData.value = makeDetail({
        openDisputes: [dispute1, dispute2],
      })

      withdrawDisputeMock
        .mockResolvedValueOnce({ status: 'ok', receipt: { withdrawnDisputeEventId: disputeEventId1 } })
        .mockResolvedValueOnce({ status: 'ok', receipt: { withdrawnDisputeEventId: disputeEventId2 } })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      // Withdraw first dispute
      await wrapper.get(`[data-testid="withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
      await wrapper.get('[data-testid="consequence-withdraw-dispute-confirm"]').trigger('click')
      await flushPromises()
      expect(withdrawDisputeMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
        disputeEventId: disputeEventId1,
        expectedStateRevision: 7,
      }))
      expect(wrapper.get('[data-testid="consequence-withdraw-dispute"]').text()).toContain('Dispute withdrawn')

      // Simulate reactive server update removing dispute1
      detailData.value = makeDetail({
        openDisputes: [dispute2],
        modelStateRevision: 8,
      })
      await flushPromises()

      // Clicking withdraw on dispute2 clears previous outcome and shows fresh confirmation
      await wrapper.get(`[data-testid="withdraw-dispute-btn-${disputeEventId2}"]`).trigger('click')
      expect(wrapper.find('[data-testid="consequence-withdraw-dispute-confirm"]').exists()).toBe(true)
      await wrapper.get('[data-testid="consequence-withdraw-dispute-confirm"]').trigger('click')
      await flushPromises()
      expect(withdrawDisputeMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
        disputeEventId: disputeEventId2,
        expectedStateRevision: 8,
      }))

      // Simulate reactive update emptying openDisputes: confirmation strip must remain mounted!
      detailData.value = makeDetail({
        openDisputes: [],
        modelStateRevision: 9,
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="consequence-withdraw-dispute"]').text()).toContain('Dispute withdrawn')
    })

    it('keeps flag-mapping confirmation mounted after reactive mapping update and hides button for disputed/revoked mappings', async () => {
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
      detailData.value = makeDetail()
      disputeMappingMock.mockResolvedValueOnce({ status: 'ok', receipt: { mappingId: mappingId1 } })

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="action-check-mapping"]').trigger('click')
      await wrapper.get('[data-testid="consequence-flag-mapping-confirm"]').trigger('click')
      await flushPromises()

      // Reactive server update marks mapping disputed with approvedMappingCount = 0
      detailData.value = makeDetail({
        mapping: {
          ...makeDetail().mapping,
          status: 'disputed',
          approvedMappingCount: 0,
          disputedMappingCount: 1,
          primaryMappingRevision: 5,
        },
      })
      await flushPromises()

      // Button is now hidden so invalid backend transition cannot be re-triggered,
      // while the confirmation strip stays mounted until dismissed.
      expect(wrapper.find('[data-testid="action-check-mapping"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="consequence-flag-mapping"]').text()).toContain('Concept association flagged for review')

      // Also verify revoked mappings hide Check concept mapping from the start
      const revokedPane = await mountSuspended(ConceptDetailPane, {
        props: {
          detail: makeDetail({
            mapping: {
              ...makeDetail().mapping,
              status: 'revoked',
              approvedMappingCount: 0,
              disputedMappingCount: 0,
            },
          }),
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })
      expect(revokedPane.find('[data-testid="action-check-mapping"]').exists()).toBe(false)
    })

    it('ignores stale in-flight mutation settlements after switching concepts and guards mismatched conceptDetail', async () => {
      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      const item1 = makeIndexItem()
      const item2 = makeIndexItem({
        targetKey: `${conceptId2}:${capabilityId2}`,
        conceptId: conceptId2,
        capabilityId: capabilityId2,
        title: 'Open-market operations',
      })
      indexData.value = {
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'ok',
        modelEnabled: true,
        hasOpenDisputes: false,
        items: [item1, item2],
        hasMore: false,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      }
      detailData.value = makeDetail()

      let resolveFreshCheck!: (value: unknown) => void
      freshCheckMock.mockImplementationOnce(() => new Promise((resolve) => {
        resolveFreshCheck = resolve
      }))

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      // Start fresh check on Concept 1
      await wrapper.get('[data-testid="action-request-fresh-check"]').trigger('click')
      await wrapper.get('[data-testid="consequence-fresh-check-confirm"]').trigger('click')

      // Switch to Concept 2 BEFORE Concept 1's detail or mutation updates
      await wrapper.get(`[data-testid="concept-index-item-${item2.targetKey}"]`).trigger('click')
      await flushPromises()

      // While detailData still holds Concept 1, Concept 2 must show loading rather than Concept 1's pane
      expect(wrapper.find('[data-testid="concept-detail-loading"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="concept-detail-pane"]').exists()).toBe(false)

      // Deliver Concept 2's detail
      detailData.value = makeDetail({
        targetKey: item2.targetKey,
        concept: {
          ...makeDetail().concept,
          conceptId: conceptId2,
          title: 'Open-market operations',
        },
        capability: {
          ...makeDetail().capability,
          capabilityId: capabilityId2,
        },
      })
      await flushPromises()
      expect(wrapper.get('[data-testid="concept-title"]').text()).toBe('Open-market operations')

      // Now settle the stale Concept 1 mutation — it must NOT leak into Concept 2's strip!
      resolveFreshCheck({
        version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
        status: 'unavailable',
        conceptId: conceptId1,
        capabilityId: capabilityId1,
        reasonCode: 'no_unseen_inventory',
        earliestEligibleAtUtcMs: null,
        earliestEligibleUtcDate: null,
        openCheck: null,
        asOfUtcMs: Date.UTC(2026, 10, 20),
      })
      await flushPromises()

      await wrapper.get('[data-testid="action-request-fresh-check"]').trigger('click')
      expect(wrapper.find('[data-testid="consequence-fresh-check-confirm"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="consequence-fresh-check"]').text()).not.toContain('No unseen check case')
    })

    it('surfaces optimistic revision conflict errors calmly inside WCAG-AA role="alert" with foreground text and error icon', async () => {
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
      detailData.value = makeDetail()
      disputeMappingMock.mockRejectedValueOnce(new Error('Optimistic mapping revision conflict: expected 4, found 5'))

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      await wrapper.get('[data-testid="action-check-mapping"]').trigger('click')
      await wrapper.get('[data-testid="consequence-flag-mapping-confirm"]').trigger('click')
      await flushPromises()

      const alert = wrapper.get('[data-testid="consequence-flag-mapping-error"]')
      expect(alert.attributes('role')).toBe('alert')
      expect(alert.text()).toContain('updated in another tab or session')
      // WCAG AA light-mode contrast: icon carries --learn-error, text uses text-foreground (never text-destructive)
      expect(alert.get('svg').classes()).toContain('text-[var(--learn-error)]')
      expect(alert.get('p').classes()).toContain('text-foreground')
      expect(alert.get('p').classes()).not.toContain('text-destructive')
    })

    it('uses distinct idempotency keys when retrying openDispute with different parameters', async () => {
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
      detailData.value = makeDetail()
      openDisputeMock
        .mockRejectedValueOnce(new Error('Temporary error'))
        .mockResolvedValueOnce({ status: 'ok', receipt: { disputeEventId: disputeEventId1 } })

      const { useHowYoureLearning } = await import('~/composables/useHowYoureLearning')
      const { defineComponent } = await import('vue')
      let apiHandle!: ReturnType<typeof useHowYoureLearning>
      await mountSuspended(defineComponent({
        setup() {
          apiHandle = useHowYoureLearning()
          return () => null
        },
      }))
      await flushPromises()

      await apiHandle.openDispute({ disputeLayer: 'knowledge', reasonCode: 'reason_a' })
      await apiHandle.openDispute({ disputeLayer: 'both', reasonCode: 'reason_b' })
      expect(openDisputeMock).toHaveBeenCalledTimes(2)
      const firstKey = (openDisputeMock.mock.calls[0]![0] as { idempotencyKey: string }).idempotencyKey
      const secondKey = (openDisputeMock.mock.calls[1]![0] as { idempotencyKey: string }).idempotencyKey
      expect(firstKey).not.toBe(secondKey)
    })

    it('keeps status pill label and icon precedence aligned even when sourceRemoved and modelPaused coincide', async () => {
      const base = makeDetail()
      const wrapper = await mountSuspended(ConceptDetailPane, {
        props: {
          detail: {
            ...base,
            sourceLineage: {
              hasT0Source: false,
              sourceRemoved: true,
              t2Only: false,
              sourceRemovedAtUtcMs: Date.UTC(2026, 11, 2),
              sourceRemovedUtcDate: '2026-12-02',
            },
            knowledgeEstimate: {
              ...base.knowledgeEstimate,
              uncertainty: 'unavailable',
              direction: 'none',
              withheldByModelPaused: true,
            },
            proofComparison: {
              availability: 'unavailable',
              unavailableReason: 'source_removed',
              secondaryReasons: ['model_paused'],
              coldWork: null,
              laterWork: null,
              verdictIntactSummary: null,
            },
          },
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      const pill = wrapper.get('[data-testid="concept-status-pill"]')
      expect(pill.text()).toBe('Source removed')
      expect(pill.attributes('data-status-icon')).toBe('ban')
    })

    it('manages disclosure ARIA, Escape from trigger, toggle on withdraw row, focus restoration, and human-readable dispute reason', async () => {
      const base = makeDetail({
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: `${conceptId1}:${capabilityId1}`,
          conceptTitle: 'Enzyme kinetics',
          disputeLayer: 'both',
          reasonCode: 'owner_dispute_result',
          disputedSubmissionId: laterSubmissionId,
          createdAtUtcMs: Date.UTC(2026, 10, 29),
          utcDate: '2026-11-29',
        }],
      })
      const wrapper = await mountSuspended(ConceptDetailPane, {
        attachTo: document.body,
        props: {
          detail: base,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      try {
        // Human-readable dispute reason instead of raw snake_case
        expect(wrapper.get(`[data-testid="open-dispute-row-${disputeEventId1}"]`).text()).toContain('Result disputed')
        expect(wrapper.get(`[data-testid="open-dispute-row-${disputeEventId1}"]`).text()).not.toContain('owner_dispute_result')

        // Closed triggers have no dangling aria-controls
        const freshBtn = wrapper.get('[data-testid="action-request-fresh-check"]')
        const disputeBtn = wrapper.get('[data-testid="action-dispute-record"]')
        const mappingBtn = wrapper.get('[data-testid="action-check-mapping"]')
        const withdrawRowBtn = wrapper.get(`[data-testid="withdraw-dispute-btn-${disputeEventId1}"]`)
        expect(freshBtn.attributes('aria-controls')).toBeUndefined()
        expect(disputeBtn.attributes('aria-controls')).toBeUndefined()
        expect(mappingBtn.attributes('aria-controls')).toBeUndefined()
        expect(withdrawRowBtn.attributes('aria-controls')).toBeUndefined()

        // Open fresh check strip -> aria-controls binds; pressing Escape on trigger dismisses and restores focus
        await freshBtn.trigger('click')
        expect(freshBtn.attributes('aria-expanded')).toBe('true')
        expect(freshBtn.attributes('aria-controls')).toBe('consequence-fresh-check')
        await freshBtn.trigger('keydown', { key: 'Escape' })
        await flushPromises()
        expect(wrapper.find('[data-testid="consequence-fresh-check"]').exists()).toBe(false)
        expect(freshBtn.attributes('aria-controls')).toBeUndefined()
        expect(document.activeElement).toBe(freshBtn.element)

        // Open dispute strip and click Cancel -> focus returns to trigger button (WCAG 2.4.3)
        await disputeBtn.trigger('click')
        await wrapper.get('[data-testid="consequence-dispute-cancel"]').trigger('click')
        await flushPromises()
        expect(document.activeElement).toBe(disputeBtn.element)

        // Withdraw row button toggles cleanly on second click
        await withdrawRowBtn.trigger('click')
        expect(withdrawRowBtn.attributes('aria-expanded')).toBe('true')
        expect(withdrawRowBtn.attributes('aria-controls')).toBe('consequence-withdraw-dispute')
        await withdrawRowBtn.trigger('click')
        expect(withdrawRowBtn.attributes('aria-expanded')).toBe('false')
        expect(withdrawRowBtn.attributes('aria-controls')).toBeUndefined()
        expect(wrapper.find('[data-testid="consequence-withdraw-dispute"]').exists()).toBe(false)
      }
      finally {
        wrapper.unmount()
      }
    })

    it('keeps strips mounted while pending during reactive updates and guards learningVoidId switches + flagMapping fingerprint keys', async () => {
      // 1. Mid-flight pending strips do not flicker/unmount when reactive props change
      const base = makeDetail({
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: `${conceptId1}:${capabilityId1}`,
          conceptTitle: 'Enzyme kinetics',
          disputeLayer: 'both',
          reasonCode: 'owner_dispute_result',
          disputedSubmissionId: laterSubmissionId,
          createdAtUtcMs: Date.UTC(2026, 10, 29),
          utcDate: '2026-11-29',
        }],
      })
      const pane = await mountSuspended(ConceptDetailPane, {
        props: {
          detail: base,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      // Withdraw strip stays mounted while pending even if openDisputes empties
      await pane.get(`[data-testid="withdraw-dispute-btn-${disputeEventId1}"]`).trigger('click')
      await pane.setProps({
        detail: { ...base, openDisputes: [] },
        withdrawDisputeState: { pending: true, error: null, result: null },
      })
      expect(pane.find('[data-testid="consequence-withdraw-dispute"]').exists()).toBe(true)

      // Flag mapping strip stays mounted while pending even if mapping flips to disputed
      await pane.setProps({
        detail: base,
        withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
      })
      await pane.get('[data-testid="action-check-mapping"]').trigger('click')
      await pane.setProps({
        detail: {
          ...base,
          mapping: { ...base.mapping, status: 'disputed', approvedMappingCount: 0, disputedMappingCount: 1 },
        },
        flagMappingState: { pending: true, error: null, result: null },
      })
      expect(pane.find('[data-testid="consequence-flag-mapping"]').exists()).toBe(true)

      // Fresh check strip stays mounted while pending even if openCheck becomes active
      await pane.setProps({
        detail: base,
        flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
      })
      await pane.get('[data-testid="action-request-fresh-check"]').trigger('click')
      await pane.setProps({
        detail: {
          ...base,
          openCheck: { ...base.openCheck, isOpen: true, assessmentOpportunityId: openOpportunityId },
          proofComparison: { ...base.proofComparison, availability: 'unavailable', unavailableReason: 'open_check', coldWork: null, laterWork: null },
        },
        freshCheckState: { pending: true, error: null, result: null },
      })
      expect(pane.find('[data-testid="consequence-fresh-check"]').exists()).toBe(true)

      // 2. Composable: switching learningVoidId drops stale in-flight settlements & distinct flagMapping reasonCodes get distinct idempotency keys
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
      detailData.value = makeDetail()

      const scopedVoid = ref<Id<'learningVoids'> | undefined>(voidId1)
      let resolveFlag!: (value: unknown) => void
      disputeMappingMock
        .mockImplementationOnce(() => new Promise((resolve) => {
          resolveFlag = resolve
        }))
        .mockRejectedValueOnce(new Error('Temporary'))
        .mockResolvedValueOnce({ status: 'ok', receipt: { mappingId: mappingId1 } })

      const { useHowYoureLearning } = await import('~/composables/useHowYoureLearning')
      const { defineComponent } = await import('vue')
      let handle!: ReturnType<typeof useHowYoureLearning>
      await mountSuspended(defineComponent({
        setup() {
          handle = useHowYoureLearning({ learningVoidId: scopedVoid })
          return () => null
        },
      }))
      await flushPromises()

      // Start flagConceptMapping in voidId1, switch to voidId2 mid-flight, then settle stale call
      const pendingCall = handle.flagConceptMapping('reason_one')
      scopedVoid.value = 'void_macro_102' as Id<'learningVoids'>
      await flushPromises()
      resolveFlag({ status: 'ok', receipt: { mappingId: mappingId1 } })
      expect(await pendingCall).toBe(false)
      expect(handle.flagMappingState.value.result).toBeNull()

      // Retrying flagConceptMapping with different reasonCode uses distinct idempotency keys
      await handle.flagConceptMapping('reason_alpha')
      await handle.flagConceptMapping('reason_beta')
      const keyA = (disputeMappingMock.mock.calls[1]![0] as { idempotencyKey: string }).idempotencyKey
      const keyB = (disputeMappingMock.mock.calls[2]![0] as { idempotencyKey: string }).idempotencyKey
      expect(keyA).not.toBe(keyB)
    })
  })

  describe('break-ui stress cases, sections & accessibility', () => {
    it('handles 120-char unbreakable titles, simultaneous open dispute + stale state, and section switching cleanly', async () => {
      const longTitle = 'A'.repeat(120)
      const longCapability = 'B'.repeat(120)
      const longVoid = 'C'.repeat(120)

      const item1 = makeIndexItem({
        title: longTitle,
        capabilityTitle: longCapability,
        voidContext: {
          learningVoidId: voidId1,
          voidTitle: longVoid,
          objectiveId: objectiveId1,
          objectiveTitle: longCapability,
        },
      })
      const item2 = makeIndexItem({
        targetKey: `${conceptId2}:${capabilityId2}`,
        conceptId: conceptId2,
        capabilityId: capabilityId2,
        title: 'Open-market operations',
        ladderRung: 'needs_review',
        knowledgeUncertainty: 'unavailable',
        badges: {
          hasOpenCheck: false,
          hasOpenDispute: true,
          proofUnavailableReason: 'open_dispute',
          sourceRemoved: false,
          t2Only: false,
          bodyPurgedVerdictIntact: false,
          isStale: true,
        },
      })

      const detail = makeDetail({
        concept: {
          conceptId: conceptId1,
          title: longTitle,
          canonicalDefinition: 'Definition',
          status: 'active',
          currentRevision: 1,
        },
        capability: {
          capabilityId: capabilityId1,
          title: longCapability,
          coverageSummary: 'Summary',
          depth: 'apply',
          transferDemand: 'near',
          permittedSupport: 'unassisted',
        },
        mapping: {
          status: 'approved',
          approvedMappingCount: 1,
          disputedMappingCount: 0,
          primaryMappingId: mappingId1,
          primaryMappingRevision: 2,
          learningVoidId: voidId1,
          voidTitle: longVoid,
          objectiveId: objectiveId1,
          objectiveTitle: longCapability,
        },
        proofComparison: {
          availability: 'unavailable',
          unavailableReason: 'open_dispute',
          secondaryReasons: ['stale'],
          coldWork: null,
          laterWork: null,
          verdictIntactSummary: null,
        },
        openDisputes: [{
          disputeEventId: disputeEventId1,
          targetKey: item1.targetKey,
          conceptTitle: longTitle,
          disputeLayer: 'both',
          reasonCode: 'owner_dispute_result',
          disputedSubmissionId: null,
          createdAtUtcMs: Date.UTC(2026, 10, 29),
          utcDate: '2026-11-29',
        }],
      })

      const activeSection = ref<'knowledge' | 'support' | 'preferences'>('knowledge')
      const wrapper = await mountSuspended(SplitNotebookShell, {
        props: {
          items: [item1, item2],
          selectedTargetKey: item1.targetKey,
          activeSection: activeSection.value,
          detail,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      // Shell enforces overflow-x-clip, zero nested <main>, and a single always-visible <h1> outside the collapsible index
      const shell = wrapper.get('[data-testid="split-notebook-shell"]')
      expect(shell.element.tagName).toBe('DIV')
      expect(wrapper.findAll('main')).toHaveLength(0)
      expect(wrapper.findAll('h1')).toHaveLength(1)
      const h1 = wrapper.get('[data-testid="split-notebook-heading"]')
      expect(h1.text()).toBe("How you're learning")
      expect(h1.element.closest('#split-notebook-index-region')).toBeNull()
      // Header bar does not use sticky top-0 so it never collides behind default.vue's z-20 sticky header
      expect(wrapper.get('[data-testid="split-notebook-header"]').classes()).not.toContain('sticky')

      expect(shell.classes()).toContain('overflow-x-clip')
      expect(wrapper.get('[data-testid="concept-title"]').classes()).toContain('break-words')
      expect(wrapper.get('[data-testid="concept-title"]').text()).toBe(longTitle)
      expect(wrapper.get('[data-testid="unavailable-secondary-stale"]').exists()).toBe(true)

      // Both demonstrated and unavailable groups rendered with aria-current="true", text-xs pills, and accurate icon titles
      expect(wrapper.find('[data-testid="concept-index-group-demonstrated"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="concept-index-group-unavailable"]').exists()).toBe(true)
      expect(wrapper.get(`[data-testid="concept-index-item-${item1.targetKey}"]`).attributes('aria-current')).toBe('true')
      expect(wrapper.get(`[data-testid="concept-index-item-${item1.targetKey}"]`).classes()).toContain('min-h-11')
      expect(wrapper.get(`[data-testid="concept-index-icon-${item2.targetKey}"]`).attributes('title')).toBe('Open dispute')
      expect(wrapper.html()).not.toContain('text-[11px]')

      // Mobile index switcher toggles aria-expanded cleanly
      const mobileToggle = wrapper.get('[data-testid="split-notebook-mobile-index-toggle"]')
      expect(mobileToggle.classes()).toContain('min-h-11')
      expect(mobileToggle.attributes('aria-expanded')).toBe('false')
      await mobileToggle.trigger('click')
      expect(mobileToggle.attributes('aria-expanded')).toBe('true')

      // Switching to Support & Preferences panes renders clean separated Layer 2 & Layer 3 placeholders
      await wrapper.setProps({ activeSection: 'support' })
      expect(wrapper.get('[data-testid="index-section-support"]').attributes('aria-current')).toBe('true')
      expect(wrapper.get('[data-testid="support-observations-placeholder"]').text()).toContain('What support Budds noticed')
      assertNoForbiddenCopy(wrapper.text())

      await wrapper.setProps({ activeSection: 'preferences' })
      expect(wrapper.get('[data-testid="index-section-preferences"]').attributes('aria-current')).toBe('true')
      expect(wrapper.get('[data-testid="preferences-controls-placeholder"]').text()).toContain('Preferences & Learner Model controls')
      assertNoForbiddenCopy(wrapper.text())
    })

    it('renders clean empty state when the learner has zero concepts', async () => {
      const wrapper = await mountSuspended(SplitNotebookShell, {
        props: {
          items: [],
          selectedTargetKey: null,
          activeSection: 'knowledge',
          detail: null,
          freshCheckState: emptyActionState<FreshConceptCheckResultV1>(),
          disputeState: emptyActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>(),
          withdrawDisputeState: emptyActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>(),
          flagMappingState: emptyActionState<{ mappingId: Id<'learnConceptMappings'> }>(),
        },
      })

      expect(wrapper.get('[data-testid="concept-index-empty"]').text()).toContain('No concept evidence yet')
      expect(wrapper.get('[data-testid="concept-detail-empty"]').text()).toContain('Demonstrated knowledge')
      assertNoForbiddenCopy(wrapper.text())
    })
  })

  describe('Dark-gated off-state parity (#642)', () => {
    it('executes zero Convex queries and renders a calm unavailable notice when proofOfLearningUi is off', async () => {
      phaseEFlag.hasPhaseE = false
      phaseEFlag.proofOfLearningUi = false

      const Page = (await import('~/pages/app/learn/how-youre-learning.vue')).default
      const wrapper = await mountSuspended(Page)
      await flushPromises()

      expect(queryCalls).toHaveLength(0)
      expect(wrapper.find('[data-testid="how-youre-learning-disabled"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="split-notebook-shell"]').exists()).toBe(false)
    })

    it('renders SidebarItem only when proofOfLearningUi is enabled and sets active state cleanly', async () => {
      const { SidebarProvider } = await import('~/components/ui/sidebar')
      const SidebarItem = (await import('~/components/learn/how-youre-learning/SidebarItem.vue')).default
      const { defineComponent, h } = await import('vue')

      phaseEFlag.hasPhaseE = false
      phaseEFlag.proofOfLearningUi = false
      const offWrapper = await mountSuspended(defineComponent({
        setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }),
      }))
      expect(offWrapper.find('[data-testid="sidebar-how-youre-learning-group"]').exists()).toBe(false)

      phaseEFlag.hasPhaseE = true
      phaseEFlag.proofOfLearningUi = true
      const onWrapper = await mountSuspended(defineComponent({
        setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }),
      }))
      const link = onWrapper.get('[data-testid="sidebar-how-youre-learning"]')
      expect(link.attributes('href')).toBe('/app/learn/how-youre-learning')
      expect(link.text()).toContain("How you're learning")
    })
  })
})
