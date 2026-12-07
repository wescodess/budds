import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { getFunctionName } from 'convex/server'
import {
  FIXTURE_IDS,
  buildAllTeachingApiFixtures,
  createRichT0TeachingCandidateV2,
} from '../../fixtures/learn-v2-teaching-contracts'
import { projectLearnTeachingForPlayer, type LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import { LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION, LEARN_V2_OPEN_APPLICATION_VERSION } from '#shared/learn-v2-assistance'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '#shared/learn-v2-responses'
import { LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '#shared/learn-v2-formative'
import type { LearnSessionApplicationGrant, LearnSessionFlowCommands } from '~/components/learn-v2/session-flow-seams'

const startMutation = vi.fn()
const meaningfulStartMutation = vi.fn()
const assistanceMutation = vi.fn()
const submitAction = vi.fn()
const queryContent = ref<unknown>(null)
const queryError = ref<Error | null>(null)
const isOnline = ref(true)

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  if (name.includes('startStudySession')) return { mutate: startMutation }
  if (name.includes('recordMeaningfulActivityStarted')) return { mutate: meaningfulStartMutation }
  if (name.includes('recordAssistanceUse')) return { mutate: assistanceMutation }
  return { mutate: vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return { mutate: name.includes('submitMasteryAttempt') ? submitAction : vi.fn() }
})
mockNuxtImport('useConvexQuery', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return name.includes('getSessionContent') ? { data: queryContent, error: queryError, refresh: vi.fn() } : { data: ref(null), error: ref(null), refresh: vi.fn() }
})

const candidate = {
  studySessionId: FIXTURE_IDS.studySessionId,
  sessionRevision: 2,
  contentRevision: 1,
  planRecordRevision: 3,
  blueprintRecordRevision: 4,
  objectiveTitle: 'Apply conservation of momentum in isolated collisions',
  estimatedMinutes: 20,
  scheduledStartAt: 0,
  timezone: 'UTC',
  reason: 'due',
  progress: { retained: 0, independent: 0, total: 1 },
}

const openedGrant: LearnSessionApplicationGrant = {
  status: 'opened',
  version: LEARN_V2_OPEN_APPLICATION_VERSION,
  policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  studySessionId: FIXTURE_IDS.studySessionId,
  assessmentOpportunityId: 'opp_d14_01' as never,
  deliveryGrantId: 'exp_grant_01' as never,
  phase: 'test_open',
  openedAt: 1_800_000_040_000,
  revision: 3,
  priorTeachingExposureIds: [FIXTURE_IDS.priorExposureId],
  replayed: false,
}

const componentPath = ['~', 'components', 'learn-v2', 'TodaySession.vue'].join('/')
let TodaySession: typeof import('~/components/learn-v2/TodaySession.vue')['default']

beforeAll(async () => {
  TodaySession = (await import(componentPath)).default
})

describe('TodaySession Phase D approved session flow (D14)', () => {
  let fixtures: ReturnType<typeof buildAllTeachingApiFixtures>

  beforeEach(() => {
    fixtures = buildAllTeachingApiFixtures()
    isOnline.value = true
    queryContent.value = null
    queryError.value = null
    startMutation.mockReset().mockResolvedValue({ sessionContentRevision: 1 })
    meaningfulStartMutation.mockReset().mockResolvedValue({ status: 'recorded', replayed: false })
    assistanceMutation.mockReset()
    submitAction.mockReset()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('commits formative responses with non-answers preserved, blocks advance on save failure, and renders comparison guides as not_evaluated', async () => {
    const projection = ref<LearnTodayTeachingProjection>(fixtures.today.beforeResponses)
    const commitFormativeResponse = vi.fn()
      .mockResolvedValueOnce({
        kind: 'rejected',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        reasonCode: 'evidence_unavailable',
      })
      .mockResolvedValueOnce({
        kind: 'accepted',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
        submissionId: FIXTURE_IDS.retrievalSubmissionId,
        acceptedAt: 1_800_000_010_000,
        revision: 3,
        phase: 'accepted',
        bodyAvailability: 'available',
      })

    const commands: LearnSessionFlowCommands = {
      commitFormativeResponse,
      refreshProjection: () => {
        projection.value = fixtures.today.afterRetrievalAccepted
      },
    }

    const wrapper = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: projection.value, flowCommands: commands },
      attachTo: document.body,
    })

    // Split progress bar shows Study (active) and On your own
    expect(wrapper.get('[data-testid="learn-session-progress"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-progress-study-label"]').classes()).toContain('text-foreground')
    expect(wrapper.get('[data-testid="learn-session-stage-retrieval"]').exists()).toBe(true)

    // Blank submission shows inline error and does NOT call server
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-retrieval-missing"]').text()).toContain('Write your answer')
    expect(commitFormativeResponse).not.toHaveBeenCalled()

    // Written non-answer ("I'm not sure") is valid; first save fails -> stays unadvanced & preserves draft
    await wrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('I’m not sure')
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()
    expect(commitFormativeResponse).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-session-retrieval-save-error"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-testid="learn-session-retrieval-guide"]').exists()).toBe(false)
    expect((wrapper.get('[data-testid="learn-session-retrieval-input"]').element as HTMLTextAreaElement).value).toBe('I’m not sure')

    // Retry succeeds -> updates projection -> shows locked non-answer & unevaluated comparison guide
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await wrapper.setProps({ teachingProjection: projection.value })
    await flushPromises()

    expect(commitFormativeResponse).toHaveBeenCalledTimes(2)
    expect(commitFormativeResponse.mock.calls[1]![0].response.confidence).toBeUndefined()
    expect(wrapper.get('[data-testid="learn-session-retrieval-saved"]').text()).toContain('I’m not sure')
    const guide = wrapper.get('[data-testid="learn-session-retrieval-guide"]')
    expect(guide.attributes('data-evaluation-status')).toBe('not_evaluated')
    expect(guide.text()).toContain('Read it next to yours.')
    expect(guide.text()).toContain('Impulse equals net force')
    wrapper.unmount()
  })

  it('keeps independent application prompt completely hidden before verified server grant, supports look-back without assistance, and shows neutral Had help only after server delivery', async () => {
    const applicationPromptSnippet = 'A 5 kg railcar moving at 4 m/s'
    const openIndependentApplication = vi.fn().mockResolvedValue(openedGrant)
    const requestApplicationHelp = vi.fn()
      .mockResolvedValueOnce({
        result: {
          status: 'denied',
          version: 'learn-v2.assistance-delivery.v1',
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          kind: 'requested_denied',
          reasonCode: 'evidence_unavailable',
          assistancePenaltyApplied: false,
          requestedAt: 1_800_000_041_000,
        },
        content: null,
      })
      .mockResolvedValueOnce({
        result: {
          status: 'delivered',
          version: 'learn-v2.assistance-delivery.v1',
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          deliveryExposureId: 'exp_help_01' as never,
          supportKind: 'worked_example',
          assistanceState: 'assisted',
          assistanceRevision: 4,
          deliveredAt: 1_800_000_042_000,
          contaminated: false,
          replayed: false,
        },
        content: null,
      })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterPracticeAccepted,
        flowCommands: { openIndependentApplication, requestApplicationHelp },
      },
      attachTo: document.body,
    })

    // Threshold renders case names only and ZERO application prompt text!
    expect(wrapper.get('[data-testid="learn-session-threshold"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Next: a case you haven’t seen')
    expect(wrapper.get('[data-testid="learn-session-studied-list"]').text()).toContain('2 kg glider')
    expect(wrapper.text()).not.toContain(applicationPromptSnippet)

    // Looking back before starting is ordinary study: zero assistance calls, zero prompt text
    await wrapper.get('[data-testid="learn-session-look-back"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-look-back-view"]').text()).toContain('Worked example · still studying')
    expect(wrapper.text()).not.toContain(applicationPromptSnippet)
    expect(requestApplicationHelp).not.toHaveBeenCalled()

    // Clicking "Start the new case" invokes server command seam and opens the case only after grant
    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(openIndependentApplication).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(applicationPromptSnippet)
    expect(wrapper.get('[data-testid="learn-session-title"]').classes()).toContain('text-base')
    expect(wrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(false)

    // Opening Help sheet records NOTHING
    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-help-drawer"]').attributes('role')).toBe('dialog')
    expect(requestApplicationHelp).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(false)

    // Denied help does NOT add "Had help"
    await wrapper.get('[data-testid="learn-session-help-pick-example"]').trigger('click')
    await flushPromises()
    expect(requestApplicationHelp).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-session-help-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(false)

    // Authorized server delivery adds neutral "Had help" marker and renders worked example via RichContent
    await wrapper.get('[data-testid="learn-session-help-pick-example"]').trigger('click')
    await flushPromises()
    expect(requestApplicationHelp).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="learn-session-help-example-content"]').text()).toContain('2 kg glider')
    const hadHelp = wrapper.get('[data-testid="learn-session-had-help"]')
    expect(hadHelp.text()).toContain('Had help')
    expect(hadHelp.get('svg').classes()).toContain('text-muted-foreground')

    // Escape closes drawer and returns focus to Help button; Had help remains monotonically
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[data-testid="learn-session-help-drawer"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-session-help-button"]').element)
    expect(wrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('validates all three parts on submit, submits atomic final bundle, keeps teach-back guide hidden until sealed, and supports free post-seal example reopen + scoring retry', async () => {
    const teachBackGuideSnippet = 'Confirm zero net external force justifies momentum conservation'
    const submitFinalBundle = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      acceptedAt: 1_800_000_050_000,
      revision: 4,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })
    const scoreSubmission = vi.fn()
      .mockResolvedValueOnce({
        status: 'retryable_failure',
        submissionId: FIXTURE_IDS.applicationSubmissionId,
        reasonCodes: ['provider_timeout'],
      })
      .mockResolvedValueOnce({
        status: 'scored',
        submissionId: FIXTURE_IDS.applicationSubmissionId,
        result: {
          attemptId: 'att_01',
          scorePercent: 90,
          thresholdPercent: 80,
          scoreCommittedAt: 1_800_000_060_000,
          feedbackCodes: ['pass'],
        },
      })
    const requestApplicationHelp = vi.fn()
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    const withTeachBackSlot: LearnTodayTeachingProjection = baseAfterPractice.status === 'available'
      ? {
          ...baseAfterPractice,
          stageState: {
            ...baseAfterPractice.stageState,
            stages: {
              ...baseAfterPractice.stageState.stages,
              teach_back: {
                status: 'delivered_awaiting_response',
                responseSlotId: FIXTURE_IDS.teachBackSlotId,
              },
            },
          },
        }
      : baseAfterPractice
    const currentProjection = ref<LearnTodayTeachingProjection>(withTeachBackSlot)

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: currentProjection.value,
        initialApplicationGrant: openedGrant,
        flowCommands: {
          submitFinalBundle,
          scoreSubmission,
          requestApplicationHelp,
          refreshProjection: () => {
            currentProjection.value = fixtures.today.afterAllGuidesReleased
          },
        },
      },
      attachTo: document.body,
    })

    // Teach-back guide is NEVER visible before sealing
    expect(wrapper.text()).not.toContain(teachBackGuideSnippet)
    expect(wrapper.find('[data-testid="learn-session-teach-back-guide"]').exists()).toBe(false)

    // Submit button stays enabled and names each missing part under its field
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-answer-error"]').text()).toBe('Write your answer before you submit.')
    expect(wrapper.get('[data-testid="learn-session-teach-back-error"]').text()).toBe('Write your explanation before you submit.')
    expect(wrapper.get('[data-testid="learn-session-confidence-error"]').text()).toBe('Choose how sure you are.')
    expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-session-answer"]').element)
    expect(submitFinalBundle).not.toHaveBeenCalled()

    // Fill all three parts and submit atomic bundle
    await wrapper.get('[data-testid="learn-session-answer"]').setValue('Shared velocity is 2.5 m/s because momentum is conserved.')
    await wrapper.get('[data-testid="learn-session-teach-back"]').setValue('Total momentum stays equal when there is no net external force.')
    await wrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await wrapper.setProps({ teachingProjection: currentProjection.value })
    await flushPromises()

    expect(submitFinalBundle).toHaveBeenCalledTimes(1)
    expect(submitFinalBundle.mock.calls[0]![0]).toMatchObject({
      application: {
        target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
        confidence: 4,
      },
    })

    // Sealed view shows answer, retryable scoring recovery, and post-seal teach-back guide
    expect(wrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-sealed-answer"]').text()).toContain('Shared velocity is 2.5 m/s')
    const tbGuide = wrapper.get('[data-testid="learn-session-teach-back-guide"]')
    expect(tbGuide.text()).toContain('A general guide from your sources, not feedback on your answer.')
    expect(tbGuide.text()).toContain(teachBackGuideSnippet)
    expect(tbGuide.attributes('data-evaluation-status')).toBe('not_evaluated')

    // Retry scoring reuses same submissionId and transitions cleanly to Passed
    expect(wrapper.get('[data-testid="learn-session-score-status"]').attributes('data-score-state')).toBe('retryable_failure')
    await wrapper.get('[data-testid="learn-session-retry-score"]').trigger('click')
    await flushPromises()
    expect(scoreSubmission).toHaveBeenCalledTimes(2)
    expect(scoreSubmission.mock.calls[1]![0].submissionId).toBe(FIXTURE_IDS.applicationSubmissionId)
    expect(wrapper.get('[data-testid="learn-session-score-status"]').text()).toContain('Passed')

    // Post-seal worked example reopens freely WITHOUT calling requestApplicationHelp
    await wrapper.get('[data-testid="learn-session-post-seal-example"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-help-drawer"]').text()).toContain('reopening freely')
    expect(requestApplicationHelp).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('recovers canonical saves, sealed result, and Had help marker on refresh without creating a second attempt', async () => {
    const readResponseState = vi.fn().mockImplementation(async ({ target }: { target: { assessmentOpportunityId?: string, responseSlotId?: string } }) => {
      if (target.assessmentOpportunityId) {
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target,
          revision: 4,
          state: 'accepted',
          work: {
            version: 'learn-v2.assessment-disclosure.v1',
            submissionId: FIXTURE_IDS.applicationSubmissionId,
            acceptedAt: 1_800_000_050_000,
            confidence: 3,
            assistanceSnapshot: {
              policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
              state: 'assisted',
              assistanceRevision: 1,
              substantiveHintUsedAt: 1_800_000_045_000,
              answerRevealedAt: null,
              priorExposure: 'prospectively_unexposed',
              outsideHelp: 'not_reported',
              pasteObserved: 'unknown',
              focusLossObserved: 'unknown',
              instrumentationVersion: 'v1',
              instrumentationProvenance: 'server',
            },
            validitySnapshot: {
              policyVersion: 'v1',
              status: 'valid',
              measurementEligible: false,
              masteryEligible: true,
              exclusionReasons: [],
            },
            currentEligibility: 'eligible',
            body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Recovered canonical sealed answer.' } },
            result: {
              attemptId: 'att_recovered_01',
              scorePercent: 85,
              thresholdPercent: 80,
              scoreCommittedAt: 1_800_000_060_000,
              feedbackCodes: ['pass', 'assisted_result'],
            },
          },
        }
      }
      return {
        version: 'learn-v2.public-api.v1',
        status: 'available',
        target,
        revision: 3,
        state: 'accepted',
        work: {
          version: 'learn-v2.assessment-disclosure.v1',
          submissionId: FIXTURE_IDS.teachBackSubmissionId,
          acceptedAt: 1_800_000_050_000,
          assistanceSnapshot: {
            policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
            state: 'unassisted',
            assistanceRevision: 0,
            substantiveHintUsedAt: null,
            answerRevealedAt: null,
            priorExposure: 'prospectively_unexposed',
            outsideHelp: 'not_reported',
            pasteObserved: 'unknown',
            focusLossObserved: 'unknown',
            instrumentationVersion: 'v1',
            instrumentationProvenance: 'server',
          },
          validitySnapshot: { policyVersion: 'v1', status: 'valid', measurementEligible: false, masteryEligible: false, exclusionReasons: [] },
          currentEligibility: 'eligible',
          body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Recovered teach-back text.' } },
          result: null,
        },
      }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterAllGuidesReleased,
        initialApplicationGrant: openedGrant,
        flowCommands: { readResponseState },
      },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-had-help"]').text()).toContain('Had help')
    expect(wrapper.get('[data-testid="learn-session-sealed-answer"]').text()).toContain('Recovered canonical sealed answer.')
    expect(wrapper.get('[data-testid="learn-session-score-status"]').text()).toContain('Passed with help')
    expect(wrapper.get('[data-testid="learn-session-teach-back-guide"]').text()).toContain('Recovered teach-back text.')
    wrapper.unmount()
  })

  it('handles no-prior-teaching, unknown retrieval history, compact workload, teaching-only lower tier, no-case-ready, and unavailable states honestly', async () => {
    // 1. no_prior_teaching: no fake retrieval task, opens straight on prediction
    const noPrior = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.noPriorTeaching },
    })
    expect(noPrior.find('[data-testid="learn-session-stage-retrieval"]').exists()).toBe(false)
    expect(noPrior.get('[data-testid="learn-session-stage-prediction"]').exists()).toBe(true)
    noPrior.unmount()

    // 2. retrieval_target_unknown: honest skip notice, no fake retrieval task
    const unknown = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.unknownHistory },
    })
    expect(unknown.find('[data-testid="learn-session-stage-retrieval"]').exists()).toBe(false)
    expect(unknown.get('[data-testid="learn-session-retrieval-notice"]').text()).toContain('Earlier recall was skipped')
    expect(unknown.get('[data-testid="learn-session-stage-prediction"]').exists()).toBe(true)
    unknown.unmount()

    // 3. calibration_compact workload shows compact effective duration
    const compactCandidate = { ...createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'no_prior_teaching' }), workload: 'calibration_compact' as const }
    const compactProjection = projectLearnTeachingForPlayer(compactCandidate, {
      player: 'today',
      studySessionId: FIXTURE_IDS.studySessionId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 1,
      objectiveMetadata: { objectiveId: FIXTURE_IDS.primaryObjectiveId, title: candidate.objectiveTitle, capability: 'Capability' },
      scheduleMetadata: { nextReviewAt: null, reviewState: 'not_scheduled' },
      stageState: {
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        currentStage: 'prediction',
        retrievalApplicability: 'not_applicable_no_prior_teaching',
        activeTestOpen: false,
        applicationSealed: false,
        stages: {
          retrieval: { status: 'not_applicable' },
          prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
          practice: { status: 'pending_delivery' },
          teach_back: { status: 'awaiting_application_seal' },
        },
      },
    })
    const compact = await mountSuspended(TodaySession, {
      props: { candidate: { ...candidate, estimatedMinutes: 25 }, teachingProjection: compactProjection },
    })
    expect(compact.get('[data-testid="learn-session-eyebrow"]').text()).toContain('Different angle')
    expect(compact.get('[data-testid="learn-session-eyebrow"]').text()).toContain('Shorter session')
    expect(compact.get('[data-testid="learn-session-eyebrow"]').text()).toContain('about 15 minutes')
    compact.unmount()

    // 4. teaching_only_t1_t2 shows approved origin label and never fabricates an application
    const teachingOnly = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.teachingOnlyLowerTier },
    })
    expect(teachingOnly.text()).toContain('From the web, not yet verified')
    await teachingOnly.get('[data-testid="learn-session-continue"]').trigger('click')
    expect(teachingOnly.text()).toContain('Written by Budds, not source-checked')
    await teachingOnly.get('[data-testid="learn-session-continue"]').trigger('click')
    expect(teachingOnly.get('[data-testid="learn-session-teaching-only-done"]').text()).toContain('No source-checked case yet')
    teachingOnly.unmount()

    // 5. No new case ready when server reports novelty_uncertain
    const noCase = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterPracticeAccepted,
        flowCommands: {
          openIndependentApplication: vi.fn().mockResolvedValue({
            status: 'blocked',
            version: LEARN_V2_OPEN_APPLICATION_VERSION,
            studySessionId: FIXTURE_IDS.studySessionId,
            code: 'novelty_uncertain',
            reasonCodes: ['novelty_uncertain'],
            canRetryCleanApplication: false,
          }),
        },
      },
    })
    await noCase.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(noCase.get('[data-testid="learn-session-no-case"]').text()).toContain('There isn’t a new case ready yet')
    expect(noCase.find('[data-testid="learn-session-look-back"]').exists()).toBe(true)
    noCase.unmount()

    // 6. Unavailable projection (test_open vs retryable)
    const testOpen = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.unavailableByReason.test_open },
    })
    expect(testOpen.get('[data-testid="learn-session-unavailable"]').text()).toContain('Paused while your check is open')
    expect(testOpen.find('[data-testid="learn-session-unavailable-retry"]').exists()).toBe(false)
    testOpen.unmount()

    const retryable = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.unavailableByReason.prose_coverage_failed },
    })
    expect(retryable.find('[data-testid="learn-session-unavailable-retry"]').exists()).toBe(true)
    retryable.unmount()
  })

  it('keeps D16/D17 host seams inactive by default and mounts them cleanly when activated', async () => {
    const inactive = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.beforeResponses },
    })
    expect(inactive.find('[data-host-seam="prerequisite-recovery"]').exists()).toBe(false)
    expect(inactive.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    inactive.unmount()

    const FakePrereq = defineComponent({
      props: { host: { type: String, required: true }, payload: { type: Object, default: null } },
      setup(props) {
        return () => h('div', { 'data-testid': 'fake-d16-prereq' }, `Prereq seam on ${props.host}`)
      },
    })
    const FakeReplacement = defineComponent({
      props: { host: { type: String, required: true } },
      setup(props) {
        return () => h('div', { 'data-testid': 'fake-d17-replacement' }, `Replacement seam on ${props.host}`)
      },
    })

    const activeSeams = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.beforeResponses,
        prerequisiteRecovery: { active: true, payload: { blockerCount: 2 }, component: FakePrereq },
        replacementRecovery: { active: true, payload: { deferred: true }, component: FakeReplacement },
      },
    })
    expect(activeSeams.get('[data-host-seam="prerequisite-recovery"]').text()).toContain('Prereq seam on today')
    expect(activeSeams.get('[data-host-seam="replacement-recovery"]').text()).toContain('Replacement seam on today')
    expect(activeSeams.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    activeSeams.unmount()
  })

  it('handles verification_incomplete retry with same idempotencyKey, stale_revision conflict recovery, progressive hint delivery, and mobile/accessibility focus & touch-target invariants', async () => {
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    const withTeachBackSlot: LearnTodayTeachingProjection = baseAfterPractice.status === 'available'
      ? {
          ...baseAfterPractice,
          stageState: {
            ...baseAfterPractice.stageState,
            stages: {
              ...baseAfterPractice.stageState.stages,
              teach_back: {
                status: 'delivered_awaiting_response',
                responseSlotId: FIXTURE_IDS.teachBackSlotId,
              },
            },
          },
        }
      : baseAfterPractice

    const submitFinalBundle = vi.fn()
      .mockResolvedValueOnce({
        kind: 'rejected',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        reasonCode: 'stale_revision',
      })
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({
        kind: 'accepted',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
        submissionId: FIXTURE_IDS.applicationSubmissionId,
        acceptedAt: 1_800_000_050_000,
        revision: 4,
        phase: 'submitted_sealed',
        bodyAvailability: 'available',
      })

    const requestApplicationHelp = vi.fn().mockResolvedValueOnce({
      result: {
        status: 'delivered',
        version: 'learn-v2.assistance-delivery.v1',
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryExposureId: 'exp_hint_01' as never,
        supportKind: 'progressive_hint',
        assistanceState: 'assisted',
        assistanceRevision: 4,
        deliveredAt: 1_800_000_043_000,
        contaminated: false,
        replayed: false,
      },
      content: {
        kind: 'progressive_hint',
        plainText: 'Start by computing total initial momentum of both railcars.',
      },
    })

    const refreshProjection = vi.fn()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: withTeachBackSlot,
        initialApplicationGrant: openedGrant,
        flowCommands: { submitFinalBundle, requestApplicationHelp, refreshProjection },
      },
      attachTo: document.body,
    })

    // Visible Leave button with >= 44px touch target and Learn focus ring at 320px width
    const leaveBtn = wrapper.get('[data-testid="learn-v2-leave"]')
    expect(leaveBtn.text()).toContain('Leave')
    expect(leaveBtn.classes()).toContain('min-h-11')
    expect(leaveBtn.classes()).toContain('focus-visible:ring-[var(--learn-focus-ring)]')

    // Help drawer -> progressive hint delivery adds neutral Had help marker
    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await wrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-help-hint-content"]').text()).toContain('total initial momentum')
    expect(wrapper.get('[data-testid="learn-session-had-help"]').text()).toContain('Had help')
    await wrapper.get('[data-testid="learn-session-help-close"]').trigger('click')

    // Fill bundle and hit stale_revision conflict -> offers Refresh without sealing
    await wrapper.get('[data-testid="learn-session-answer"]').setValue('p = 20 kg*m/s, m = 8 kg, v = 2.5 m/s.')
    await wrapper.get('[data-testid="learn-session-teach-back"]').setValue('Closed system momentum is conserved.')
    await wrapper.get('[data-testid="learn-session-confidence-3"]').setValue()
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-submit-error"]').text()).toContain('another tab')
    await wrapper.get('[data-testid="learn-session-conflict-refresh"]').trigger('click')
    expect(refreshProjection).toHaveBeenCalledTimes(1)

    // Network error preserves draft and reuses the same idempotencyKey on retry
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-submit-error"]').text()).toContain('still here on this device')
    const failedKey = submitFinalBundle.mock.calls[1]![0].idempotencyKey
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()
    expect(submitFinalBundle.mock.calls[2]![0].idempotencyKey).toBe(failedKey)
    expect(wrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('preserves exact legacy baseline/v1 behavior when teachingProjection is legacy_baseline or absent', async () => {
    const wrapper = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.legacyBaseline },
    })
    expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="learn-v2-start"]').text()).toContain('Start')
    await wrapper.get('[data-testid="learn-v2-start"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-v2-phase-retrieval"]').text()).toContain('Baseline v1 retrieval plain-text')
    wrapper.unmount()
  })

  it('preserves default Convex commands when partial flowCommands are passed and fails closed on TeachingMutationDenied', async () => {
    assistanceMutation.mockResolvedValueOnce({
      admission: {
        version: 'learn-v2.help-admission.v1',
        status: 'denied',
        reasonCode: 'test_open',
      },
      value: null,
    })

    // No flowCommands prop: TodaySession still passes { refreshProjection } which must merge with default Convex commands.
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterPracticeAccepted,
        initialApplicationGrant: openedGrant,
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await wrapper.get('[data-testid="learn-session-help-pick-example"]').trigger('click')
    await flushPromises()

    expect(assistanceMutation).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-session-help-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-session-help-example-content"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('pauses active case and purges Help Drawer when stageState.activeTestOpen becomes true', async () => {
    const requestApplicationHelp = vi.fn().mockResolvedValueOnce({
      result: {
        status: 'delivered',
        version: 'learn-v2.assistance-delivery.v1',
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryExposureId: 'exp_hint_pause_01' as never,
        supportKind: 'progressive_hint',
        assistanceState: 'assisted',
        assistanceRevision: 4,
        deliveredAt: 1_800_000_044_000,
        contaminated: false,
        replayed: false,
      },
      content: { kind: 'progressive_hint', plainText: 'Check the net external force.' },
    })

    const baseProj = fixtures.today.afterPracticeAccepted
    if (baseProj.status !== 'available') throw new Error('Expected available projection')

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: baseProj,
        initialApplicationGrant: openedGrant,
        flowCommands: { requestApplicationHelp },
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    expect(wrapper.get('[data-testid="learn-session-flow-body"]').attributes('inert')).toBeDefined()
    await wrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-help-hint-content"]').text()).toContain('net external force')

    // Flip activeTestOpen = true via canonical D3 projector while in 'case' with Help Drawer open
    const testOpenProjection = projectLearnTeachingForPlayer(createRichT0TeachingCandidateV2(), {
      player: 'today',
      studySessionId: FIXTURE_IDS.studySessionId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 1,
      objectiveMetadata: baseProj.objectiveMetadata,
      scheduleMetadata: baseProj.scheduleMetadata,
      stageState: {
        ...baseProj.stageState,
        activeTestOpen: true,
        stages: {
          retrieval: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.retrievalSlotId },
          prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
          practice: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.practiceSlotId },
          teach_back: { status: 'awaiting_application_seal' },
        },
      },
    })
    await wrapper.setProps({ teachingProjection: testOpenProjection })
    await flushPromises()

    expect(wrapper.get('[data-testid="learn-session-test-open-paused"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-session-case"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-session-help-drawer"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('stays on opening after server grant until async prompt arrives, refuses submit when teachBackSlotId is missing, and maps excluded/unknown/assisted scores honestly', async () => {
    const baseProj = fixtures.today.afterPracticeAccepted
    if (baseProj.status !== 'available') throw new Error('Expected available projection')

    const withoutPrompt: LearnTodayTeachingProjection = {
      ...baseProj,
      surfaces: baseProj.surfaces.filter(s => s.role !== 'independent_application_prompt'),
    }
    const openIndependentApplication = vi.fn().mockResolvedValueOnce(openedGrant)
    const submitFinalBundle = vi.fn()

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: withoutPrompt,
        flowCommands: { openIndependentApplication, submitFinalBundle },
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()

    // Grant succeeded before prompt arrived: must stay on 'opening' (NEVER 'no_case')!
    expect(wrapper.get('[data-testid="learn-session-opening"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-session-no-case"]').exists()).toBe(false)

    // Async projection delivers the prompt -> transitions cleanly into 'case'
    await wrapper.setProps({ teachingProjection: baseProj })
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)

    // teach_back is applicable (awaiting_application_seal) without responseSlotId -> refuses submit and preserves drafts!
    await wrapper.get('[data-testid="learn-session-answer"]').setValue('My conserved momentum calculation')
    await wrapper.get('[data-testid="learn-session-teach-back"]').setValue('Zero external force keeps momentum constant')
    await wrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await wrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(submitFinalBundle).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="learn-session-submit-error"]').text()).toContain('Refresh the session')
    expect((wrapper.get('[data-testid="learn-session-answer"]').element as HTMLTextAreaElement).value).toBe('My conserved momentum calculation')
    expect((wrapper.get('[data-testid="learn-session-teach-back"]').element as HTMLTextAreaElement).value).toBe('Zero external force keeps momentum constant')
    wrapper.unmount()

    // Honest scoring-state mapping via candidate.assessmentOpportunityId fallback on reload (no initialApplicationGrant)
    const oppId = openedGrant.assessmentOpportunityId
    const readResponseState = vi.fn().mockResolvedValue({
      version: 'learn-v2.public-api.v1',
      status: 'available',
      target: { assessmentOpportunityId: oppId },
      revision: 5,
      state: 'accepted',
      work: {
        version: 'learn-v2.assessment-disclosure.v1',
        submissionId: FIXTURE_IDS.applicationSubmissionId,
        acceptedAt: 1_800_000_050_000,
        confidence: 4,
        assistanceSnapshot: { version: 'learn-v2.assessment-disclosure.v1', state: 'unassisted', disclosure: 'disclosed', revision: 4 },
        currentEligibility: 'excluded',
        validitySnapshot: { version: 'learn-v2.assessment-disclosure.v1', status: 'excluded', reasonCodes: ['excluded_result'] },
        body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Reloaded answer.' } },
        result: {
          attemptId: 'att_excluded',
          scorePercent: 95,
          thresholdPercent: 80,
          scoreCommittedAt: 1_800_000_060_000,
          feedbackCodes: ['excluded_result', 'assisted_result'],
        },
      },
    })

    const excludedWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, assessmentOpportunityId: oppId },
        teachingProjection: fixtures.today.afterAllGuidesReleased,
        flowCommands: { readResponseState },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(excludedWrapper.get('[data-testid="learn-session-score-status"]').attributes('data-score-state')).toBe('invalid')
    expect(excludedWrapper.get('[data-testid="learn-session-had-help"]').text()).toContain('Had help')

    // Post-seal example drawer close restores focus to post-seal trigger button
    const postSealBtn = excludedWrapper.get('[data-testid="learn-session-post-seal-example"]')
    await postSealBtn.trigger('click')
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(document.activeElement).toBe(postSealBtn.element)
    excludedWrapper.unmount()

    // Unrecognized feedback codes map to reconciliation_required (not silently 'Not yet')
    const unknownScoreReader = vi.fn().mockResolvedValue({
      version: 'learn-v2.public-api.v1',
      status: 'available',
      target: { assessmentOpportunityId: oppId },
      revision: 5,
      state: 'accepted',
      work: {
        version: 'learn-v2.assessment-disclosure.v1',
        submissionId: FIXTURE_IDS.applicationSubmissionId,
        acceptedAt: 1_800_000_050_000,
        confidence: 4,
        assistanceSnapshot: { version: 'learn-v2.assessment-disclosure.v1', state: 'unassisted', disclosure: 'disclosed', revision: 4 },
        currentEligibility: 'eligible',
        validitySnapshot: { version: 'learn-v2.assessment-disclosure.v1', status: 'valid', reasonCodes: [] },
        body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Reloaded answer.' } },
        result: {
          attemptId: 'att_unknown',
          scorePercent: 50,
          thresholdPercent: 80,
          scoreCommittedAt: 1_800_000_060_000,
          feedbackCodes: ['unrecognized_vendor_code'],
        },
      },
    })
    const unknownWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, assessmentOpportunityId: oppId },
        teachingProjection: fixtures.today.afterAllGuidesReleased,
        flowCommands: { readResponseState: unknownScoreReader },
      },
    })
    await flushPromises()
    expect(unknownWrapper.get('[data-testid="learn-session-score-status"]').attributes('data-score-state')).toBe('reconciliation_required')
    unknownWrapper.unmount()
  })

  it('gates named-slot D16/D17 seams on active=true, preserves legacy view under replacement recovery, omits dangling aria-labelledby, and resets state across studySessionId changes', async () => {
    // Named slots without active=true stay completely inactive
    const inactiveSlots = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.beforeResponses },
      slots: {
        'prerequisite-recovery': () => h('div', { 'data-testid': 'slot-d16' }, 'Inactive D16'),
        'replacement-recovery': () => h('div', { 'data-testid': 'slot-d17' }, 'Inactive D17'),
      },
    })
    expect(inactiveSlots.find('[data-host-seam="prerequisite-recovery"]').exists()).toBe(false)
    expect(inactiveSlots.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(inactiveSlots.get('[data-testid="learn-session-flow"]').exists()).toBe(true)
    inactiveSlots.unmount()

    // Active replacement seam on legacy Today preserves legacy v1 content underneath
    const legacyWithReplacement = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.legacyBaseline,
        replacementRecovery: { active: true, payload: { deferred: true } },
      },
      slots: {
        'replacement-recovery': () => h('div', { 'data-testid': 'slot-d17-legacy' }, 'Replacement banner'),
      },
    })
    expect(legacyWithReplacement.get('[data-host-seam="replacement-recovery"]').text()).toContain('Replacement banner')
    expect(legacyWithReplacement.get('[data-testid="learn-v2-start"]').exists()).toBe(true)
    legacyWithReplacement.unmount()

    // Active prerequisite seam omits dangling aria-labelledby="today-session-title"
    const prereqOnly = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.beforeResponses,
        prerequisiteRecovery: { active: true, payload: {} },
      },
      slots: {
        'prerequisite-recovery': () => h('div', { 'data-testid': 'slot-d16-active' }, 'Prereq screen'),
      },
    })
    const section = prereqOnly.get('[data-testid="learn-v2-session"]')
    expect(section.attributes('aria-labelledby')).toBeUndefined()
    expect(section.attributes('aria-label')).toBe('Session recovery')
    prereqOnly.unmount()

    // Switching candidate.studySessionId remounts SessionFlowPlayer without leaking draft input
    const keyedWrapper = await mountSuspended(TodaySession, {
      props: { candidate, teachingProjection: fixtures.today.beforeResponses },
    })
    await keyedWrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Session 1 draft text')
    await keyedWrapper.setProps({
      candidate: { ...candidate, studySessionId: 'sess_second_99' },
    })
    await flushPromises()
    expect((keyedWrapper.get('[data-testid="learn-session-retrieval-input"]').element as HTMLTextAreaElement).value).toBe('')
    keyedWrapper.unmount()
  })
})
