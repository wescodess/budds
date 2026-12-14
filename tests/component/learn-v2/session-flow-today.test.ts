import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref, watch } from 'vue'
import { getFunctionName } from 'convex/server'
import {
  FIXTURE_IDS,
  buildAllTeachingApiFixtures,
  createRichT0TeachingCandidateV2,
} from '../../fixtures/learn-v2-teaching-contracts'
import { projectLearnTeachingForPlayer, type LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import {
  LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '#shared/learn-v2-assistance'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '#shared/learn-v2-responses'
import { LEARN_V2_FORMATIVE_FEEDBACK_VERSION, LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '#shared/learn-v2-formative'
import type { LearnSessionApplicationGrant, LearnSessionFlowCommands } from '~/components/learn-v2/session-flow-seams'

const startMutation = vi.fn()
const meaningfulStartMutation = vi.fn()
const assistanceMutation = vi.fn()
const deliverAssistanceMutation = vi.fn()
const acceptResponseMutation = vi.fn()
const deliverFormativeFeedbackMutation = vi.fn()
const acceptMasterySubmissionMutation = vi.fn()
const openIndependentApplicationMutation = vi.fn()
const convexQueryMock = vi.fn()
const submitAction = vi.fn()
const queryContent = ref<unknown>(null)
const queryError = ref<Error | null>(null)
const queryPending = ref(false)
const queryStatus = ref<'idle' | 'pending' | 'success' | 'error'>('idle')
const refreshQueryMock = vi.fn()
const isOnline = ref(true)

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: ref(true), checkingAccess: ref(false), treatmentContract: ref(null) }))
const justStoppedSessionContent = new Set<string>()
mockNuxtImport('useConvex', () => () => ({
  query: convexQueryMock,
  mutation: vi.fn(),
  onUpdate: (reference: unknown, _args: unknown, onValue: (value: unknown) => void, onError?: (cause: Error) => void) => {
    const name = getFunctionName(reference as never) ?? ''
    if (!name.includes('getSessionContent')) {
      onValue(null)
      return () => {}
    }
    if (justStoppedSessionContent.delete(name)) {
      void refreshQueryMock()
    }
    const emit = () => {
      if (queryError.value) onError?.(queryError.value)
      else if (!queryPending.value && (queryContent.value !== null || queryStatus.value === 'success')) onValue(queryContent.value)
    }
    emit()
    const stopWatch = watch([queryContent, queryError, queryPending, queryStatus], emit)
    return () => {
      justStoppedSessionContent.add(name)
      queueMicrotask(() => justStoppedSessionContent.delete(name))
      stopWatch()
    }
  },
}))
mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  if (name.includes('startStudySession')) return { mutate: startMutation }
  if (name.includes('recordMeaningfulActivityStarted')) return { mutate: meaningfulStartMutation }
  if (name.includes('recordAssistanceUse')) return { mutate: assistanceMutation }
  if (name.includes('deliverOpportunityAssistance')) return { mutate: deliverAssistanceMutation }
  if (name.includes('acceptResponse')) return { mutate: acceptResponseMutation }
  if (name.includes('deliverFormativeFeedback')) return { mutate: deliverFormativeFeedbackMutation }
  if (name.includes('acceptMasterySubmission')) return { mutate: acceptMasterySubmissionMutation }
  if (name.includes('openIndependentApplication')) return { mutate: openIndependentApplicationMutation }
  return { mutate: vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return { mutate: name.includes('submitMasteryAttempt') ? submitAction : vi.fn() }
})
mockNuxtImport('useConvexQuery', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return name.includes('getSessionContent')
    ? { data: queryContent, error: queryError, pending: queryPending, status: queryStatus, refresh: refreshQueryMock }
    : { data: ref(null), error: ref(null), pending: ref(false), status: ref('idle'), refresh: vi.fn() }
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
    queryPending.value = false
    queryStatus.value = 'idle'
    refreshQueryMock.mockReset()
    startMutation.mockReset().mockResolvedValue({ sessionContentRevision: 1 })
    meaningfulStartMutation.mockReset().mockResolvedValue({ status: 'recorded', replayed: false })
    assistanceMutation.mockReset()
    deliverAssistanceMutation.mockReset()
    acceptResponseMutation.mockReset()
    deliverFormativeFeedbackMutation.mockReset()
    acceptMasterySubmissionMutation.mockReset()
    openIndependentApplicationMutation.mockReset()
    convexQueryMock.mockReset().mockImplementation(async (ref: unknown, args: { target?: { responseSlotId?: string } }) => {
      const name = getFunctionName(ref as never) ?? ''
      if (name.includes('getResponseState') && args?.target?.responseSlotId) {
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target: { responseSlotId: args.target.responseSlotId },
          revision: 1,
          state: 'open',
          work: null,
        }
      }
      return { status: 'unavailable', reasonCode: 'not_found' }
    })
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

  it('preserves default Convex commands when partial flowCommands are passed, calls deliverOpportunityAssistance instead of legacy recordAssistanceUse, and fails closed on TeachingMutationDenied', async () => {
    deliverAssistanceMutation.mockResolvedValueOnce({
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

    expect(deliverAssistanceMutation).toHaveBeenCalledTimes(1)
    expect(deliverAssistanceMutation).toHaveBeenCalledWith(expect.objectContaining({
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      studySessionId: candidate.studySessionId,
      assessmentOpportunityId: openedGrant.assessmentOpportunityId,
      supportKind: 'worked_example',
      flow: 'today',
    }))
    expect(assistanceMutation).not.toHaveBeenCalled()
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
      teachingProjection: { ...fixtures.today.beforeResponses, studySessionId: 'sess_second_99' as never },
    })
    await flushPromises()
    expect((keyedWrapper.get('[data-testid="learn-session-retrieval-input"]').element as HTMLTextAreaElement).value).toBe('')
    keyedWrapper.unmount()
  })

  it('drops in-flight help resolution when projection becomes unavailable (P1-1), preserves player instance across replacementRecovery toggles (P1-2), and refreshes expectedApplicationRevision + host sessionRevision (P1-3)', async () => {
    // P1-1: In-flight help request resolves AFTER projection becomes unavailable (test_open)
    let resolveHelp!: (value: unknown) => void
    const requestApplicationHelp = vi.fn().mockImplementation(() => new Promise((resolve) => {
      resolveHelp = resolve
    }))

    const helpRaceWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterPracticeAccepted,
        initialApplicationGrant: openedGrant,
        flowCommands: { requestApplicationHelp },
      },
      attachTo: document.body,
    })

    await helpRaceWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await helpRaceWrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    expect(requestApplicationHelp).toHaveBeenCalledTimes(1)

    // Projection flips to unavailable (test_open) while help is still in flight
    await helpRaceWrapper.setProps({
      teachingProjection: fixtures.today.unavailableByReason.test_open,
    })
    await flushPromises()

    // Now the stale in-flight help response resolves: MUST NOT set Had help or re-open drawer
    resolveHelp({
      result: {
        status: 'delivered',
        version: 'learn-v2.assistance-delivery.v1',
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryExposureId: 'exp_stale_01',
        supportKind: 'progressive_hint',
        assistanceState: 'assisted',
        assistanceRevision: 9,
        deliveredAt: 1_800_000_090_000,
        contaminated: false,
        replayed: false,
      },
      content: { kind: 'progressive_hint', plainText: 'Stale hint text' },
    })
    await flushPromises()

    // Restore available projection -> Had help must remain absent and drawer closed
    await helpRaceWrapper.setProps({
      teachingProjection: fixtures.today.afterPracticeAccepted,
    })
    await flushPromises()
    expect(helpRaceWrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(false)
    expect(helpRaceWrapper.find('[data-testid="learn-session-help-drawer"]').exists()).toBe(false)
    helpRaceWrapper.unmount()

    // P1-2: Runtime toggle of replacementRecovery.active preserves mounted player & learner draft (zero remount)
    const FakeBanner = defineComponent({
      setup() {
        return () => h('div', { 'data-testid': 'toggle-d17-banner' }, 'Deferred replacement notice')
      },
    })
    const toggleWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.beforeResponses,
        replacementRecovery: { active: false, payload: {}, component: FakeBanner },
      },
    })
    const flowElBefore = toggleWrapper.get('[data-testid="learn-session-flow"]').element
    await toggleWrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Keep this draft across D17 toggle')
    await toggleWrapper.setProps({
      replacementRecovery: { active: true, payload: {}, component: FakeBanner },
    })
    await flushPromises()
    expect(toggleWrapper.get('[data-host-seam="replacement-recovery"]').text()).toContain('Deferred replacement notice')
    expect(toggleWrapper.get('[data-testid="learn-session-flow"]').element).toBe(flowElBefore)
    expect((toggleWrapper.get('[data-testid="learn-session-retrieval-input"]').element as HTMLTextAreaElement).value).toBe('Keep this draft across D17 toggle')

    await toggleWrapper.setProps({
      replacementRecovery: { active: false, payload: {}, component: FakeBanner },
    })
    await flushPromises()
    expect(toggleWrapper.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(toggleWrapper.get('[data-testid="learn-session-flow"]').element).toBe(flowElBefore)
    expect((toggleWrapper.get('[data-testid="learn-session-retrieval-input"]').element as HTMLTextAreaElement).value).toBe('Keep this draft across D17 toggle')
    toggleWrapper.unmount()

    // P1-3: expectedApplicationRevision updates from readResponseState (even with work: null) after help & conflict refresh,
    // and host sessionRevision resets cleanly when studySessionId changes to a lower revision
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    const withTeachBackSlot: LearnTodayTeachingProjection = baseAfterPractice.status === 'available'
      ? {
          ...baseAfterPractice,
          stageState: {
            ...baseAfterPractice.stageState,
            stages: {
              ...baseAfterPractice.stageState.stages,
              teach_back: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.teachBackSlotId },
            },
          },
        }
      : baseAfterPractice

    const readResponseState = vi.fn().mockResolvedValue({
      version: 'learn-v2.public-api.v1',
      status: 'available',
      target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
      revision: 7,
      state: 'open',
      work: null,
    })
    const submitFinalBundle = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      acceptedAt: 1_800_000_099_000,
      revision: 8,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })
    const deliverHelp = vi.fn().mockResolvedValue({
      result: {
        status: 'delivered',
        version: 'learn-v2.assistance-delivery.v1',
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryExposureId: 'exp_rev_01',
        supportKind: 'progressive_hint',
        assistanceState: 'assisted',
        assistanceRevision: 4,
        deliveredAt: 1_800_000_091_000,
        contaminated: false,
        replayed: false,
      },
      content: { kind: 'progressive_hint', plainText: 'Use p = m*v.' },
    })

    const revWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, sessionRevision: 5 },
        teachingProjection: withTeachBackSlot,
        initialApplicationGrant: openedGrant,
        flowCommands: { readResponseState, submitFinalBundle, requestApplicationHelp: deliverHelp },
      },
    })
    await flushPromises()
    await revWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await revWrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    await revWrapper.get('[data-testid="learn-session-help-close"]').trigger('click')

    await revWrapper.get('[data-testid="learn-session-answer"]').setValue('Momentum is 20 kg m/s.')
    await revWrapper.get('[data-testid="learn-session-teach-back"]').setValue('No net external force.')
    await revWrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await revWrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(submitFinalBundle).toHaveBeenCalledWith(expect.objectContaining({
      application: expect.objectContaining({
        expectedRevision: 7,
      }),
    }))

    // Switching studySessionId resets sessionRevision cleanly instead of retaining higher revision from previous session
    const commitSecondSession = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
      submissionId: FIXTURE_IDS.retrievalSubmissionId,
      acceptedAt: 1_800_000_100_000,
      revision: 2,
      phase: 'accepted',
      bodyAvailability: 'available',
    })
    await revWrapper.setProps({
      candidate: { ...candidate, studySessionId: 'sess_fresh_low_rev', sessionRevision: 1 },
      teachingProjection: { ...fixtures.today.beforeResponses, studySessionId: 'sess_fresh_low_rev' as never },
      initialApplicationGrant: null,
      flowCommands: { commitFormativeResponse: commitSecondSession },
    })
    await flushPromises()
    await revWrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Fresh session answer')
    await revWrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()
    expect(commitSecondSession).toHaveBeenCalledWith(expect.objectContaining({
      response: expect.objectContaining({ expectedRevision: 1 }),
    }))
    revWrapper.unmount()
  })

  it('still runs scoring if post-seal refreshProjection throws (P2-1), shows Refresh session on missing-slot error & non-invalidating unavailable score (P2-3), and enforces explanation h2 + drawer aria-labelledby/summary focus trap (P2-4)', async () => {
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    if (baseAfterPractice.status !== 'available') throw new Error('Expected available projection')

    // P2-3a: Missing teachBackSlotId error banner renders enabled Refresh session button when online
    const missingSlotRefresh = vi.fn()
    const missingSlotWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: baseAfterPractice,
        initialApplicationGrant: openedGrant,
        flowCommands: { submitFinalBundle: vi.fn(), refreshProjection: missingSlotRefresh },
      },
    })
    await missingSlotWrapper.get('[data-testid="learn-session-answer"]').setValue('Answer text')
    await missingSlotWrapper.get('[data-testid="learn-session-teach-back"]').setValue('Teach-back text')
    await missingSlotWrapper.get('[data-testid="learn-session-confidence-3"]').setValue()
    await missingSlotWrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()
    const refreshBtn = missingSlotWrapper.get('[data-testid="learn-session-conflict-refresh"]')
    expect(refreshBtn.text()).toContain('Refresh session')
    await refreshBtn.trigger('click')
    expect(missingSlotRefresh).toHaveBeenCalledTimes(1)
    missingSlotWrapper.unmount()

    // P2-1 + P2-3b: refreshProjection rejection after seal does NOT skip runScoring, and status 'unavailable' does NOT claim invalid
    const withTeachBackSlot: LearnTodayTeachingProjection = {
      ...baseAfterPractice,
      stageState: {
        ...baseAfterPractice.stageState,
        stages: {
          ...baseAfterPractice.stageState.stages,
          teach_back: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.teachBackSlotId },
        },
      },
    }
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
    const scoreSubmission = vi.fn().mockResolvedValue({
      status: 'unavailable',
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      reasonCodes: ['scoring_paused'],
    })
    const failingRefresh = vi.fn().mockRejectedValue(new Error('transient refresh error'))

    const postSealWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: withTeachBackSlot,
        initialApplicationGrant: openedGrant,
        flowCommands: { submitFinalBundle, scoreSubmission, refreshProjection: failingRefresh },
      },
    })
    await postSealWrapper.get('[data-testid="learn-session-answer"]').setValue('Shared velocity is 2.5 m/s.')
    await postSealWrapper.get('[data-testid="learn-session-teach-back"]').setValue('Closed system momentum is conserved.')
    await postSealWrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await postSealWrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(postSealWrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    expect(scoreSubmission).toHaveBeenCalledTimes(1)
    const statusEl = postSealWrapper.get('[data-testid="learn-session-score-status"]')
    expect(statusEl.attributes('data-score-state')).toBe('unavailable')
    expect(statusEl.text()).toContain('hasn’t been excluded')
    postSealWrapper.unmount()

    // P2-4a: Explanation card has an <h2> heading (no skipped heading level)
    const afterPred = fixtures.today.afterPredictionAccepted
    if (afterPred.status !== 'available') throw new Error('Expected available projection')
    const explanationWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: {
          ...afterPred,
          stageState: { ...afterPred.stageState, currentStage: 'explanation' },
        },
      },
    })
    const explanationCard = explanationWrapper.get('[data-testid="learn-session-stage-explanation"]')
    expect(explanationCard.get('h2').text().trim().length).toBeGreaterThan(0)
    explanationWrapper.unmount()

    // P2-4b: Help Drawer heading is an <h2> wired via aria-labelledby and traps Tab including <summary> while skipping closed <details> descendants
    const drawerWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate,
        teachingProjection: fixtures.today.afterPracticeAccepted,
        initialApplicationGrant: openedGrant,
      },
      attachTo: document.body,
    })
    await drawerWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()
    const drawer = drawerWrapper.get('[data-testid="learn-session-help-drawer"]')
    const heading = drawerWrapper.get('[data-testid="learn-session-help-heading"]')
    expect(heading.element.tagName).toBe('H2')
    expect(drawer.attributes('aria-labelledby')).toBe(heading.attributes('id'))

    // Inject a closed <details><summary> + inner <button> into drawer to verify Tab focus trap includes <summary> and skips hidden inner button
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = 'Source details'
    const hiddenBtn = document.createElement('button')
    hiddenBtn.textContent = 'Hidden inside closed details'
    details.append(summary, hiddenBtn)
    drawer.element.appendChild(details)

    summary.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    await flushPromises()
    // Wrapping from last focusable (<summary>) must jump to first focusable (Close button), never into hiddenBtn!
    expect(document.activeElement).toBe(drawerWrapper.get('[data-testid="learn-session-help-close"]').element)
    drawerWrapper.unmount()
  })

  it('does not double-increment sessionRevision when reactive candidate.sessionRevision advances while startStudySession is in flight', async () => {
    let resolveStart!: (value: { sessionContentRevision: number }) => void
    startMutation.mockImplementationOnce(() => new Promise((resolve) => {
      resolveStart = resolve
    }))
    submitAction.mockResolvedValueOnce({
      status: 'completed',
      scorePercent: 90,
      state: 'independent',
      nextReviewAt: null,
      feedback: {
        criterionResults: [{ key: 'c1', label: 'Core idea', awarded: true, message: 'Clear explanation.' }],
        misconceptionFeedback: [],
      },
    })
    queryContent.value = {
      revision: 1,
      blocks: [
        { kind: 'retrieval', content: 'Recall prior idea.', order: 1 },
        { kind: 'cold_attempt', content: 'Predict what happens.', order: 2 },
        { kind: 'explanation', content: 'Here is the explanation.', order: 3 },
        { kind: 'independent_application', content: 'Apply to a new case.', order: 4 },
        { kind: 'confidence_teach_back', content: 'Explain it in your own words.', order: 5 },
      ],
    }

    const legacyCandidate = { ...candidate, sessionRevision: 1 }
    const wrapper = await mountSuspended(TodaySession, {
      props: { candidate: legacyCandidate },
    })

    await wrapper.get('[data-testid="learn-v2-start"]').trigger('click')
    expect(startMutation).toHaveBeenCalledWith(expect.objectContaining({ expectedSessionRevision: 1 }))

    // Simulate live reactive Convex query pushing candidate.sessionRevision = 2 BEFORE startStudySession resolves
    await wrapper.setProps({ candidate: { ...legacyCandidate, sessionRevision: 2 } })
    resolveStart({ sessionContentRevision: 1 })
    await flushPromises()

    // Advance through legacy flow: retrieval -> prediction -> teaching -> fading -> transfer -> confidence
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('textarea[aria-label="Your prediction"]').setValue('My prediction')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('textarea[aria-label="Your faded-practice response"]').setValue('My faded practice')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('textarea[aria-label="Your transfer response"]').setValue('My transfer answer')
    await wrapper.get('[data-testid="learn-v2-continue"]').trigger('click')
    await wrapper.get('textarea[aria-label="Teach it back"]').setValue('My teach-back')
    await wrapper.get('[data-testid="learn-v2-confidence-4"] input').setValue()
    await wrapper.get('[data-testid="learn-v2-submit"]').trigger('click')
    await flushPromises()

    expect(submitAction).toHaveBeenCalledWith(expect.objectContaining({ expectedSessionRevision: 2 }))
    const feedbackCard = wrapper.get('[data-testid="learn-v2-feedback"]')
    expect(feedbackCard.text()).toContain('Score: 90%')
    expect(feedbackCard.text()).not.toContain('Core idea')
    expect(feedbackCard.text()).not.toContain('Clear explanation.')
    wrapper.unmount()
  })

  it('Bug 1b: opens and renders a D12-withheld independent_application_prompt via getIndependentApplicationPrompt and recovers an already-open prompt on reload without pre-grant leakage', async () => {
    const baseProj = fixtures.today.afterPracticeAccepted
    if (baseProj.status !== 'available') throw new Error('Expected available projection')

    const d12WithheldPromptProj: LearnTodayTeachingProjection = {
      ...baseProj,
      surfaces: baseProj.surfaces.filter(s => s.role !== 'independent_application_prompt'),
      withheldSurfaces: [
        ...baseProj.withheldSurfaces.filter(s => s.role !== 'independent_application_prompt'),
        { role: 'independent_application_prompt', releaseBoundary: 'after_practice_response', reasonCode: 'not_delivered' },
      ],
    }
    const secretPrompt = 'Orbital docking pod of 500 kg drifting at 1.6 m/s latches onto a 300 kg satellite at rest.'

    let caseOpened = false
    const openIndependentApplication = vi.fn().mockImplementation(async () => {
      caseOpened = true
      return {
        ...openedGrant,
        revision: 1,
      }
    })
    const readIndependentApplicationPrompt = vi.fn().mockImplementation(async () => {
      if (!caseOpened) {
        return { status: 'withheld', reasonCode: 'delivery_grant_required' }
      }
      return {
        status: 'available',
        studySessionId: FIXTURE_IDS.studySessionId,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryGrantId: openedGrant.deliveryGrantId,
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        phase: 'test_open',
        revision: 1,
        caseId: 'case_b_orbital',
        prompt: secretPrompt,
        promptDigest: 'sha256:prompt_digest_orbital_01',
      }
    })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: d12WithheldPromptProj,
        flowCommands: { openIndependentApplication, readIndependentApplicationPrompt },
      },
      attachTo: document.body,
    })
    await flushPromises()

    // Before clicking start: stays on threshold, zero prompt text leaked!
    expect(wrapper.get('[data-testid="learn-session-threshold"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain(secretPrompt)

    // Click Start -> sends canonical session case ref, loads granted prompt, enters 'case' cleanly!
    await wrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()

    expect(openIndependentApplication).toHaveBeenCalledWith(expect.objectContaining({
      expectedSessionRevision: 2,
      candidateCaseRef: `case:${baseProj.sessionContentId}:${baseProj.contentRevision}`,
      flow: 'today',
    }))
    expect(readIndependentApplicationPrompt).toHaveBeenLastCalledWith({
      studySessionId: FIXTURE_IDS.studySessionId,
      assessmentOpportunityId: openedGrant.assessmentOpportunityId,
      flow: 'today',
    })
    expect(wrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(secretPrompt)
    wrapper.unmount()

    // Reload / re-entry with no initialApplicationGrant: hydrateCanonicalResponses recovers active open case!
    const reloadPromptReader = vi.fn().mockResolvedValue({
      status: 'available',
      studySessionId: FIXTURE_IDS.studySessionId,
      assessmentOpportunityId: openedGrant.assessmentOpportunityId,
      deliveryGrantId: openedGrant.deliveryGrantId,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      phase: 'test_open',
      revision: 1,
      caseId: 'case_b_orbital',
      prompt: secretPrompt,
      promptDigest: 'sha256:prompt_digest_orbital_01',
    })
    const reloadWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 3 },
        teachingProjection: d12WithheldPromptProj,
        flowCommands: { readIndependentApplicationPrompt: reloadPromptReader },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(reloadWrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)
    expect(reloadWrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(secretPrompt)
    reloadWrapper.unmount()
  })

  it('Bug 2a & 2b: uses per-slot revisions from getResponseState for formative and teach-back commits, calls deliverFormativeFeedback via default commands, and propagates feedback denial honestly', async () => {
    const baseProj = fixtures.today.beforeResponses
    if (baseProj.status !== 'available') throw new Error('Expected available projection')

    // Mock getResponseState returning slot revision 1 even though sessionRevision is 5!
    convexQueryMock.mockImplementation(async (ref: unknown, args: { target?: { responseSlotId?: string, assessmentOpportunityId?: string } }) => {
      const name = getFunctionName(ref as never) ?? ''
      if (name.includes('getResponseState') && args.target?.responseSlotId) {
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target: { responseSlotId: args.target.responseSlotId },
          revision: 1,
          state: 'open',
          work: null,
        }
      }
      if (name.includes('getIndependentApplicationPrompt')) {
        return { status: 'withheld', reasonCode: 'delivery_grant_required' }
      }
      return { status: 'unavailable', reasonCode: 'not_found' }
    })

    // First attempt: acceptResponse succeeds (slot revision 1 -> 2), but deliverFormativeFeedback denies -> must NOT mark accepted or fabricate grant!
    acceptResponseMutation.mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
      submissionId: FIXTURE_IDS.retrievalSubmissionId,
      acceptedAt: 1_800_000_010_000,
      revision: 2,
      phase: 'accepted',
      bodyAvailability: 'available',
    })
    deliverFormativeFeedbackMutation
      .mockResolvedValueOnce({ status: 'denied', reasonCode: 'evidence_unavailable' })
      .mockResolvedValueOnce({ status: 'granted', replayed: false, receipt: { deliveryExposureId: 'exp_fb_01' } })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 5 },
        teachingProjection: baseProj,
      },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Inertia resists velocity changes without net force.')
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()

    // Sent slot revision 1 (NOT sessionRevision 5!)
    expect(acceptResponseMutation).toHaveBeenCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
        expectedRevision: 1,
      }),
    }))
    // Default command called deliverFormativeFeedback with authoritative slot revision 2 and flow 'today'!
    expect(deliverFormativeFeedbackMutation).toHaveBeenCalledWith(expect.objectContaining({
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: FIXTURE_IDS.retrievalSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }))
    // Feedback delivery failure propagated honestly: error shown, accepted text locked readonly, NOT marked accepted!
    expect(wrapper.get('[data-testid="learn-session-retrieval-save-error"]').text()).toContain('guide couldn’t load')
    expect(wrapper.get('[data-testid="learn-session-retrieval-input"]').attributes('readonly')).toBeDefined()
    expect(wrapper.get('[data-testid="learn-session-retrieval-commit"]').text()).toContain('Load guide again')
    expect(wrapper.find('[data-testid="learn-session-continue"]').exists()).toBe(false)

    // P1-2: Retry calls ONLY deliverFormativeFeedback directly with the same idempotencyKey and accepted slot revision (2), NEVER re-calling acceptResponse!
    const firstFeedbackKey = deliverFormativeFeedbackMutation.mock.calls[0]![0].idempotencyKey
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()

    expect(acceptResponseMutation).toHaveBeenCalledTimes(1)
    expect(deliverFormativeFeedbackMutation).toHaveBeenCalledTimes(2)
    expect(deliverFormativeFeedbackMutation.mock.calls[1]![0]).toMatchObject({
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      idempotencyKey: firstFeedbackKey,
      responseSlotId: FIXTURE_IDS.retrievalSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(wrapper.get('[data-testid="learn-session-continue"]').exists()).toBe(true)
    wrapper.unmount()

    // Verify teachBack inside final bundle ALSO sends teach_back slot revision (1), NOT sessionRevision (6)!
    const afterPractice = fixtures.today.afterPracticeAccepted
    if (afterPractice.status !== 'available') throw new Error('Expected available')
    const withTeachBack: LearnTodayTeachingProjection = {
      ...afterPractice,
      stageState: {
        ...afterPractice.stageState,
        stages: {
          ...afterPractice.stageState.stages,
          teach_back: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.teachBackSlotId },
        },
      },
    }
    acceptMasterySubmissionMutation.mockResolvedValueOnce({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      acceptedAt: 1_800_000_050_000,
      revision: 2,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })
    deliverFormativeFeedbackMutation.mockResolvedValueOnce({ status: 'granted', replayed: false })

    const bundleWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 6 },
        teachingProjection: withTeachBack,
        initialApplicationGrant: { ...openedGrant, revision: 1 },
      },
      attachTo: document.body,
    })
    await flushPromises()

    await bundleWrapper.get('[data-testid="learn-session-answer"]').setValue('Final velocity is 2.5 m/s.')
    await bundleWrapper.get('[data-testid="learn-session-teach-back"]').setValue('Momentum stays constant with zero net external force.')
    await bundleWrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await bundleWrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(acceptMasterySubmissionMutation).toHaveBeenCalledWith({
      submission: expect.objectContaining({
        teachBack: expect.objectContaining({
          target: { responseSlotId: FIXTURE_IDS.teachBackSlotId },
          expectedRevision: 1,
        }),
        application: expect.objectContaining({
          target: { assessmentOpportunityId: openedGrant.assessmentOpportunityId },
          expectedRevision: 1,
        }),
      }),
    })
    // Post-seal teach-back feedback delivery invoked automatically with slot revision 2
    expect(deliverFormativeFeedbackMutation).toHaveBeenLastCalledWith(expect.objectContaining({
      responseSlotId: FIXTURE_IDS.teachBackSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }))
    bundleWrapper.unmount()
  })

  it('Bug 3a, 3b & 6: shows worked example option in Help drawer while withheld with reasonCode test_open, delivers via deliverOpportunityAssistance + refresh, and applies dark-mode group-hover contrast classes', async () => {
    const baseProj = fixtures.today.afterPracticeAccepted
    if (baseProj.status !== 'available') throw new Error('Expected available projection')

    const withheldDuringOpenCase: LearnTodayTeachingProjection = {
      ...baseProj,
      surfaces: baseProj.surfaces.filter(s => s.role !== 'worked_example_body'),
      withheldSurfaces: [
        ...baseProj.withheldSurfaces.filter(s => s.role !== 'worked_example_body'),
        { role: 'worked_example_body', releaseBoundary: 'after_prediction_response', reasonCode: 'test_open' },
      ],
    }

    deliverAssistanceMutation.mockResolvedValueOnce({
      status: 'delivered',
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      assessmentOpportunityId: openedGrant.assessmentOpportunityId,
      deliveryExposureId: 'exp_server_real_01',
      supportKind: 'worked_example',
      assistanceState: 'assisted',
      assistanceRevision: 1,
      deliveredAt: 1_800_000_045_000,
      contaminated: false,
      replayed: false,
    })

    const refreshProjection = vi.fn()
    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 3 },
        teachingProjection: withheldDuringOpenCase,
        initialApplicationGrant: { ...openedGrant, revision: 1 },
        flowCommands: { refreshProjection },
      },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()

    // Bug 3a: worked example option IS visible even though worked_example_body is currently in withheldSurfaces (test_open)!
    const exampleBtn = wrapper.get('[data-testid="learn-session-help-pick-example"]')
    const hintBtn = wrapper.get('[data-testid="learn-session-help-pick-hint"]')
    expect(exampleBtn.exists()).toBe(true)
    expect(hintBtn.exists()).toBe(true)

    // Bug 6 (WCAG 2.1 AA dark-mode hover contrast): both buttons have 'group' and inner icon/title/subtitle have 'group-hover:text-accent-foreground'!
    for (const btn of [exampleBtn, hintBtn]) {
      expect(btn.classes()).toContain('group')
      expect(btn.classes().some(cls => cls.startsWith('bg-input/'))).toBe(false)
      expect(btn.get('svg').classes()).toContain('group-hover:text-accent-foreground')
      const leafSpans = btn.findAll('span').filter(span => span.classes().includes('block'))
      expect(leafSpans.length).toBe(2)
      for (const span of leafSpans) {
        expect(span.classes()).toContain('group-hover:text-accent-foreground')
      }
    }

    // Bug 3b: picking worked example calls deliverOpportunityAssistance (NOT legacy recordAssistanceUse) and refreshes projection to render newly released worked_example_body!
    await exampleBtn.trigger('click')
    await flushPromises()

    expect(deliverAssistanceMutation).toHaveBeenCalledTimes(1)
    expect(deliverAssistanceMutation).toHaveBeenCalledWith(expect.objectContaining({
      version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
      studySessionId: candidate.studySessionId,
      expectedSessionRevision: 3,
      assessmentOpportunityId: openedGrant.assessmentOpportunityId,
      supportKind: 'worked_example',
      flow: 'today',
    }))
    expect(assistanceMutation).not.toHaveBeenCalled()
    expect(refreshProjection).toHaveBeenCalledTimes(1)

    // Simulate reactive projection update releasing worked_example_body after assistance
    await wrapper.setProps({ teachingProjection: baseProj })
    await flushPromises()
    expect(wrapper.get('[data-testid="learn-session-help-example-content"]').text()).toContain('2 kg glider')
    wrapper.unmount()
  })

  it('Bug 4 & 5 (Today): auto-starts ready Phase D sessions via startStudySession and reactively parses teachingProjection from getSessionContent on /app/learn/today', async () => {
    const startedEvents: number[] = []
    const openIndependentApplication = vi.fn().mockResolvedValue(openedGrant)

    // Bug 4: ready Phase D session on deep-link route auto-starts via startStudySession and advances sessionRevision 1 -> 2
    const readyWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'ready', sessionRevision: 1 },
        teachingProjection: fixtures.today.afterPracticeAccepted,
        flowCommands: { openIndependentApplication },
        onStarted: () => { startedEvents.push(1) },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(startMutation).toHaveBeenCalledTimes(1)
    expect(startMutation).toHaveBeenCalledWith(expect.objectContaining({
      studySessionId: candidate.studySessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
    }))
    expect(startedEvents).toHaveLength(1)

    // Subsequent openIndependentApplication uses post-start sessionRevision (2)!
    await readyWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(openIndependentApplication).toHaveBeenCalledWith(expect.objectContaining({
      expectedSessionRevision: 2,
    }))
    readyWrapper.unmount()

    // Bug 5: /app/learn/today passes no :teaching-projection prop; TodaySession reactively parses teachingProjection from getSessionContent!
    startMutation.mockClear()
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: fixtures.today.beforeResponses,
    }
    const todayRouteWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(startMutation).not.toHaveBeenCalled()
    expect(todayRouteWrapper.get('[data-testid="learn-session-flow"]').exists()).toBe(true)
    expect(todayRouteWrapper.get('[data-testid="learn-session-stage-retrieval"]').exists()).toBe(true)
    todayRouteWrapper.unmount()
  })

  it('P0-1: retains live query projection across contentQuery refresh nulls and post-completion nulls so SessionFlowPlayer stays mounted for scoring, and prefers live query updates over stale initial props', async () => {
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    if (baseAfterPractice.status !== 'available') throw new Error('Expected available projection')
    const withTeachBack: LearnTodayTeachingProjection = {
      ...baseAfterPractice,
      stageState: {
        ...baseAfterPractice.stageState,
        stages: {
          ...baseAfterPractice.stageState.stages,
          teach_back: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.teachBackSlotId },
        },
      },
    }

    // 1. Live /app/learn/today mode (no :teaching-projection prop): submit seals session, refreshProjection transitions through pending null
    //    into live post-seal completed projection (so player stays mounted, scoring completes, and teach_back_guide appears),
    //    and a subsequent settled null revocation IMMEDIATELY drops the Submitted projection!
    queryPending.value = false
    queryStatus.value = 'success'
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: withTeachBack,
    }
    refreshQueryMock.mockImplementation(async () => {
      queryPending.value = true
      queryStatus.value = 'pending'
      queryContent.value = null
      await Promise.resolve()
      queryPending.value = false
      queryStatus.value = 'success'
      queryContent.value = {
        revision: 1,
        blocks: [],
        teachingProjection: fixtures.today.afterAllGuidesReleased,
      }
    })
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
    const scoreSubmission = vi.fn().mockResolvedValue({
      status: 'scored',
      submissionId: FIXTURE_IDS.applicationSubmissionId,
      result: {
        attemptId: 'att_p0_01',
        scorePercent: 92,
        thresholdPercent: 80,
        scoreCommittedAt: 1_800_000_060_000,
        feedbackCodes: ['pass'],
      },
    })

    const liveWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 3 },
        initialApplicationGrant: openedGrant,
        flowCommands: { submitFinalBundle, scoreSubmission },
      },
      attachTo: document.body,
    })
    await flushPromises()

    await liveWrapper.get('[data-testid="learn-session-answer"]').setValue('Momentum stays invariant in isolated collisions.')
    await liveWrapper.get('[data-testid="learn-session-teach-back"]').setValue('Zero net external impulse keeps total momentum constant.')
    await liveWrapper.get('[data-testid="learn-session-confidence-4"]').setValue()
    await liveWrapper.get('[data-testid="learn-session-submit"]').trigger('click')
    await flushPromises()

    expect(refreshQueryMock).toHaveBeenCalledTimes(1)
    // Player did NOT unmount during pending refresh; post-seal teach_back_guide loaded and scoring rendered the passed result!
    expect(liveWrapper.get('[data-testid="learn-session-flow"]').exists()).toBe(true)
    expect(liveWrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)
    expect(liveWrapper.get('[data-testid="learn-session-teach-back-guide"]').exists()).toBe(true)
    expect(scoreSubmission).toHaveBeenCalledTimes(1)
    expect(liveWrapper.get('[data-testid="learn-session-score-status"]').attributes('data-score-state')).toBe('scored')

    // Stage B P0-1: Post-seal settled null (e.g. source deleted/purged or void archived after @completed) MUST immediately drop retained projection!
    queryPending.value = false
    queryStatus.value = 'success'
    queryContent.value = null
    await flushPromises()
    expect(liveWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    liveWrapper.unmount()

    // 2. Live contentQuery update overrides a stale initial :teaching-projection prop, and survives a pending refresh without regressing to the stale prop!
    queryContent.value = null
    queryPending.value = false
    queryStatus.value = 'idle'
    const overrideWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: fixtures.today.beforeResponses,
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(overrideWrapper.find('[data-testid="learn-session-retrieval-guide"]').exists()).toBe(false)

    // Live query pushes updated projection with retrieval guide released
    const afterRetrieval = fixtures.today.afterRetrievalAccepted
    if (afterRetrieval.status !== 'available') throw new Error('Expected available')
    queryStatus.value = 'success'
    queryPending.value = false
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: {
        ...afterRetrieval,
        stageState: { ...afterRetrieval.stageState, currentStage: 'retrieval' },
      },
    }
    await flushPromises()
    expect(overrideWrapper.get('[data-testid="learn-session-retrieval-guide"]').exists()).toBe(true)

    // In-flight refresh clears queryContent to null while pending -> retains live afterRetrieval (no unmount, no regression to stale beforeResponses prop!)
    queryPending.value = true
    queryStatus.value = 'pending'
    queryContent.value = null
    await flushPromises()
    expect(overrideWrapper.get('[data-testid="learn-session-retrieval-guide"]').exists()).toBe(true)
    overrideWrapper.unmount()
  })

  it('P1-2 (transport throw): wraps deliverFormativeFeedback transport errors after acceptResponse succeeds and retries feedback directly without re-calling acceptResponse', async () => {
    const baseProj = fixtures.today.beforeResponses
    if (baseProj.status !== 'available') throw new Error('Expected available')

    convexQueryMock.mockImplementation(async (ref: unknown, args: { target?: { responseSlotId?: string } }) => {
      const name = getFunctionName(ref as never) ?? ''
      if (name.includes('getResponseState') && args.target?.responseSlotId) {
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target: { responseSlotId: args.target.responseSlotId },
          revision: 1,
          state: 'open',
          work: null,
        }
      }
      return { status: 'unavailable', reasonCode: 'not_found' }
    })

    acceptResponseMutation.mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
      submissionId: FIXTURE_IDS.retrievalSubmissionId,
      acceptedAt: 1_800_000_010_000,
      revision: 2,
      phase: 'accepted',
      bodyAvailability: 'available',
    })
    deliverFormativeFeedbackMutation
      .mockRejectedValueOnce(new Error('transient socket disconnect'))
      .mockResolvedValueOnce({ status: 'granted', replayed: false, receipt: { deliveryExposureId: 'exp_fb_02' } })

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: baseProj,
      },
      attachTo: document.body,
    })
    await flushPromises()

    await wrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Closed system preserves momentum.')
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()

    expect(acceptResponseMutation).toHaveBeenCalledTimes(1)
    expect(deliverFormativeFeedbackMutation).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="learn-session-retrieval-save-error"]').text()).toContain('guide couldn’t load')
    expect(wrapper.get('[data-testid="learn-session-retrieval-input"]').attributes('readonly')).toBeDefined()

    const firstFeedbackKey = deliverFormativeFeedbackMutation.mock.calls[0]![0].idempotencyKey
    await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()

    expect(acceptResponseMutation).toHaveBeenCalledTimes(1)
    expect(deliverFormativeFeedbackMutation).toHaveBeenCalledTimes(2)
    expect(deliverFormativeFeedbackMutation.mock.calls[1]![0]).toMatchObject({
      idempotencyKey: firstFeedbackKey,
      responseSlotId: FIXTURE_IDS.retrievalSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    expect(wrapper.get('[data-testid="learn-session-continue"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('P1-3 & P1-4: hides worked example help when withheld with reasonCode unavailable, and advances localSessionRevision unconditionally on replayed open and assistance results', async () => {
    const baseProj = fixtures.today.afterPracticeAccepted
    if (baseProj.status !== 'available') throw new Error('Expected available')

    // P1-3: worked_example_body withheld with reasonCode: 'unavailable' MUST hide the worked example option
    const unavailableExampleProj: LearnTodayTeachingProjection = {
      ...baseProj,
      surfaces: baseProj.surfaces.filter(s => s.role !== 'worked_example_body'),
      withheldSurfaces: [
        ...baseProj.withheldSurfaces.filter(s => s.role !== 'worked_example_body'),
        { role: 'worked_example_body', releaseBoundary: 'after_prediction_response', reasonCode: 'unavailable' },
      ],
    }
    const unavailableWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 3 },
        teachingProjection: unavailableExampleProj,
        initialApplicationGrant: openedGrant,
      },
      attachTo: document.body,
    })
    await flushPromises()
    await unavailableWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()
    expect(unavailableWrapper.find('[data-testid="learn-session-help-pick-example"]').exists()).toBe(false)
    expect(unavailableWrapper.get('[data-testid="learn-session-help-pick-hint"]').exists()).toBe(true)
    unavailableWrapper.unmount()

    // P1-4: replayed openIndependentApplication (revision=1, replayed=true) from sessionRevision=2 advances localSessionRevision to 3,
    // and replayed deliverOpportunityAssistance (assistanceRevision=1, replayed=true) advances localSessionRevision 3 -> 4!
    const openIndependentApplication = vi.fn().mockResolvedValue({
      ...openedGrant,
      revision: 1,
      replayed: true,
    })
    const requestApplicationHelp = vi.fn()
      .mockResolvedValueOnce({
        result: {
          status: 'delivered',
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          deliveryExposureId: 'exp_help_replay_1',
          supportKind: 'progressive_hint',
          assistanceState: 'assisted',
          assistanceRevision: 1,
          deliveredAt: 1_800_000_045_000,
          contaminated: false,
          replayed: true,
        },
        content: { kind: 'progressive_hint', plainText: 'Check the total mass before dividing.' },
      })
      .mockResolvedValueOnce({
        result: {
          status: 'delivered',
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          deliveryExposureId: 'exp_help_replay_2',
          supportKind: 'worked_example',
          assistanceState: 'assisted',
          assistanceRevision: 2,
          deliveredAt: 1_800_000_046_000,
          contaminated: false,
          replayed: false,
        },
        content: null,
      })

    const replayWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: baseProj,
        flowCommands: { openIndependentApplication, requestApplicationHelp },
      },
      attachTo: document.body,
    })
    await flushPromises()

    await replayWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(openIndependentApplication).toHaveBeenCalledWith(expect.objectContaining({ expectedSessionRevision: 2 }))

    // First help call after replayed open must send expectedSessionRevision: 3 (NOT 2!)
    await replayWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()
    await replayWrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    expect(requestApplicationHelp).toHaveBeenNthCalledWith(1, expect.objectContaining({ expectedSessionRevision: 3 }))

    // Second help call after replayed assistance must send expectedSessionRevision: 4 (NOT 3!)
    await replayWrapper.get('[data-testid="learn-session-help-switch-example"]').trigger('click')
    await flushPromises()
    expect(requestApplicationHelp).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedSessionRevision: 4 }))
    replayWrapper.unmount()
  })

  it('P2-6, P2-7, P3-8 & P3-9: retries transient readResponseState misses, drops stale out-of-order prompt reads, guards unmounted startStudySession, and skips prompt reads on early study steps', async () => {
    // P2-6 + P3-9: On early retrieval stage, readIndependentApplicationPrompt is NOT called, and an initial unavailable readResponseState does NOT poison hydratedSlotIds!
    const beforeProj = fixtures.today.beforeResponses
    if (beforeProj.status !== 'available') throw new Error('Expected available')

    let responseReadCount = 0
    const readResponseState = vi.fn().mockImplementation(async (input: { target: { responseSlotId?: string } }) => {
      responseReadCount++
      if (responseReadCount === 1) {
        return { version: 'learn-v2.public-api.v1', status: 'unavailable', reasonCode: 'transient' }
      }
      return {
        version: 'learn-v2.public-api.v1',
        status: 'available',
        target: { responseSlotId: input.target.responseSlotId! },
        revision: 3,
        state: 'open',
        work: null,
      }
    })
    const earlyPromptReader = vi.fn()
    const commitFormativeResponse = vi.fn().mockResolvedValue({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
      submissionId: FIXTURE_IDS.retrievalSubmissionId,
      acceptedAt: 1_800_000_010_000,
      revision: 4,
      phase: 'accepted',
      bodyAvailability: 'available',
    })

    const earlyWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: beforeProj,
        flowCommands: {
          readResponseState,
          readIndependentApplicationPrompt: earlyPromptReader,
          commitFormativeResponse,
        },
      },
      attachTo: document.body,
    })
    await flushPromises()

    // P3-9: Early study step does NOT call readIndependentApplicationPrompt!
    expect(earlyPromptReader).not.toHaveBeenCalled()

    // P2-6: Initial unavailable readResponseState did NOT poison hydratedSlotIds; commit re-reads and sends authoritative slot revision 3!
    await earlyWrapper.get('[data-testid="learn-session-retrieval-input"]').setValue('Momentum stays conserved.')
    await earlyWrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
    await flushPromises()
    expect(commitFormativeResponse).toHaveBeenCalledWith(expect.objectContaining({
      response: expect.objectContaining({
        target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
        expectedRevision: 3,
      }),
    }))
    earlyWrapper.unmount()

    // P2-7: Slow out-of-order prompt read #1 does NOT clobber newer opened case prompt #2!
    const afterPractice = fixtures.today.afterPracticeAccepted
    if (afterPractice.status !== 'available') throw new Error('Expected available')
    const withheldAtThreshold: LearnTodayTeachingProjection = {
      ...afterPractice,
      surfaces: afterPractice.surfaces.filter(s => s.role !== 'independent_application_prompt'),
      withheldSurfaces: [
        ...afterPractice.withheldSurfaces.filter(s => s.role !== 'independent_application_prompt'),
        { role: 'independent_application_prompt', releaseBoundary: 'after_practice_response', reasonCode: 'not_delivered' },
      ],
    }

    let resolveStalePrompt!: (value: unknown) => void
    const freshPromptText = 'Fresh case prompt for opp_fresh_02.'
    const stalePromptText = 'Stale case prompt for opp_stale_01.'
    const orderedPromptReader = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStalePrompt = resolve }))
      .mockResolvedValueOnce({
        status: 'available',
        studySessionId: FIXTURE_IDS.studySessionId,
        assessmentOpportunityId: 'opp_fresh_02',
        deliveryGrantId: 'grant_fresh_02',
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        phase: 'test_open',
        revision: 1,
        caseId: 'case_fresh_02',
        prompt: freshPromptText,
        promptDigest: 'sha256:fresh_02',
      })
    const openFreshCase = vi.fn().mockResolvedValue({
      ...openedGrant,
      assessmentOpportunityId: 'opp_fresh_02' as never,
      deliveryGrantId: 'grant_fresh_02' as never,
      revision: 1,
    })

    const raceWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: withheldAtThreshold,
        flowCommands: {
          openIndependentApplication: openFreshCase,
          readIndependentApplicationPrompt: orderedPromptReader,
        },
      },
      attachTo: document.body,
    })
    await flushPromises()
    // First (mount) prompt read is still pending; learner clicks Start to open fresh case #2
    await raceWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(raceWrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(freshPromptText)

    // Now the stale slower prompt read #1 resolves AFTER #2 -> must be ignored!
    resolveStalePrompt({
      status: 'available',
      studySessionId: FIXTURE_IDS.studySessionId,
      assessmentOpportunityId: 'opp_stale_01',
      deliveryGrantId: 'grant_stale_01',
      policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
      phase: 'test_open',
      revision: 1,
      caseId: 'case_stale_01',
      prompt: stalePromptText,
      promptDigest: 'sha256:stale_01',
    })
    await flushPromises()
    expect(raceWrapper.get('[data-testid="learn-session-case-prompt"]').text()).toContain(freshPromptText)
    expect(raceWrapper.text()).not.toContain(stalePromptText)
    raceWrapper.unmount()

    // P3-8 (Today): Unmounting TodaySession while startStudySession is in-flight does NOT emit 'started'!
    let resolveDeferredStart!: (value: { sessionContentRevision: number }) => void
    startMutation.mockImplementationOnce(() => new Promise((resolve) => { resolveDeferredStart = resolve }))
    const startedEvents: number[] = []
    const unmountWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'ready', sessionRevision: 1 },
        teachingProjection: fixtures.today.beforeResponses,
        onStarted: () => { startedEvents.push(1) },
      },
      attachTo: document.body,
    })
    expect(startMutation).toHaveBeenCalledTimes(1)
    unmountWrapper.unmount()
    resolveDeferredStart({ sessionContentRevision: 1 })
    await flushPromises()
    expect(startedEvents).toHaveLength(0)
  })

  it('Stage A Round 2 P1: fails closed on raw blocked/unavailable envelopes, active settled null, non-playable candidate.status, parent prop revocation, and cross-session prop lag while preserving completed Submitted view', async () => {
    // 1. Raw { status: 'blocked' } and { status: 'unavailable' } envelopes clear BOTH retained query projection AND stale prop projection immediately!
    for (const rawEnvelope of [
      { status: 'blocked', code: 'prerequisite_required', blocks: [] },
      { status: 'unavailable', reasonCode: 'evidence_unavailable' },
    ]) {
      queryStatus.value = 'success'
      queryPending.value = false
      queryContent.value = {
        revision: 1,
        blocks: [],
        teachingProjection: fixtures.today.beforeResponses,
      }
      const envWrapper = await mountSuspended(TodaySession, {
        props: {
          candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
          teachingProjection: fixtures.today.beforeResponses,
        },
        attachTo: document.body,
      })
      await flushPromises()
      expect(envWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

      queryContent.value = rawEnvelope
      await flushPromises()
      expect(envWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
      envWrapper.unmount()
    }

    // 2. Settled null from contentQuery while active (in_progress) clears BOTH retained query projection AND stale prop;
    //    when candidate.status === 'completed', settled null preserves the Submitted view (unless hard-revoked)!
    queryStatus.value = 'success'
    queryPending.value = false
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: fixtures.today.beforeResponses,
    }
    const activeNullWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: fixtures.today.beforeResponses,
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(activeNullWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

    // In-flight refresh keeps mounted
    queryPending.value = true
    queryStatus.value = 'pending'
    queryContent.value = null
    await flushPromises()
    expect(activeNullWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

    // Settled null on active session fails closed immediately (no stale retained or prop surfaces!)
    queryPending.value = false
    queryStatus.value = 'success'
    queryContent.value = null
    await flushPromises()
    expect(activeNullWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    activeNullWrapper.unmount()

    // Completed session stays mounted while refresh is pending, and fails closed IMMEDIATELY on settled null (post-seal revocation)!
    queryStatus.value = 'success'
    queryPending.value = false
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: fixtures.today.afterAllGuidesReleased,
    }
    const completedWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'completed', sessionRevision: 4 },
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(completedWrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)

    queryPending.value = true
    queryStatus.value = 'pending'
    queryContent.value = null
    await flushPromises()
    expect(completedWrapper.get('[data-testid="learn-session-submitted"]').exists()).toBe(true)

    queryPending.value = false
    queryStatus.value = 'success'
    queryContent.value = null
    await flushPromises()
    expect(completedWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    completedWrapper.unmount()

    // 3a. candidate.status changing to 'blocked' or 'archived' clears retained projection immediately
    for (const nonPlayableStatus of ['blocked', 'archived'] as const) {
      queryStatus.value = 'success'
      queryPending.value = false
      queryContent.value = {
        revision: 1,
        blocks: [],
        teachingProjection: fixtures.today.beforeResponses,
      }
      const statusWrapper = await mountSuspended(TodaySession, {
        props: {
          candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        },
        attachTo: document.body,
      })
      await flushPromises()
      expect(statusWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

      await statusWrapper.setProps({
        candidate: { ...candidate, status: nonPlayableStatus, sessionRevision: 3 },
      })
      await flushPromises()
      expect(statusWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
      statusWrapper.unmount()
    }

    // 3b. Parent revoking :teaching-projection back to null while !started & queryTodayProjection is null clears player immediately
    queryContent.value = null
    queryPending.value = false
    queryStatus.value = 'idle'
    const propRevokeWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'ready', sessionRevision: 1 },
        teachingProjection: fixtures.today.beforeResponses,
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(propRevokeWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

    await propRevokeWrapper.setProps({ teachingProjection: null })
    await flushPromises()
    expect(propRevokeWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    propRevokeWrapper.unmount()

    // 4. Cross-session :teaching-projection prop lag rejected by studySessionId guard
    queryContent.value = null
    queryPending.value = false
    queryStatus.value = 'idle'
    const lagWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: fixtures.today.beforeResponses,
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(lagWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)

    // Switch candidate.studySessionId WITHOUT updating :teaching-projection prop (still stamped with old sessionId!)
    await lagWrapper.setProps({
      candidate: { ...candidate, studySessionId: 'sess_new_lag_target_02', status: 'in_progress', sessionRevision: 1 },
    })
    await flushPromises()
    expect(lagWrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(false)
    lagWrapper.unmount()
  })

  it('Stage A Round 2 P3: preserves purged/unavailable bodyAvailability when deliverFormativeFeedback retries after reload recovery', async () => {
    for (const availability of ['purged', 'unavailable'] as const) {
      acceptResponseMutation.mockReset()
      deliverFormativeFeedbackMutation.mockReset().mockResolvedValueOnce({
        status: 'granted',
        replayed: false,
        receipt: { deliveryExposureId: `exp_fb_recover_${availability}` },
      })
      convexQueryMock.mockImplementation(async (ref: unknown, args: { target?: { responseSlotId?: string } }) => {
        const name = getFunctionName(ref as never) ?? ''
        if (name.includes('getResponseState') && args?.target?.responseSlotId === FIXTURE_IDS.retrievalSlotId) {
          return {
            version: 'learn-v2.public-api.v1',
            status: 'available',
            target: { responseSlotId: FIXTURE_IDS.retrievalSlotId },
            revision: 2,
            state: 'accepted',
            work: {
              submissionId: FIXTURE_IDS.retrievalSubmissionId,
              acceptedAt: 1_800_000_010_000,
              body: { bodyAvailability: availability },
            },
          }
        }
        return { status: 'unavailable', reasonCode: 'not_found' }
      })

      const wrapper = await mountSuspended(TodaySession, {
        props: {
          candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
          teachingProjection: fixtures.today.beforeResponses,
        },
        attachTo: document.body,
      })
      await flushPromises()

      expect(wrapper.get('[data-testid="learn-session-retrieval-input"]').attributes('readonly')).toBeDefined()
      expect(wrapper.get('[data-testid="learn-session-retrieval-commit"]').text()).toContain('Load guide again')

      await wrapper.get('[data-testid="learn-session-retrieval-commit"]').trigger('click')
      await flushPromises()

      expect(acceptResponseMutation).not.toHaveBeenCalled()
      expect(deliverFormativeFeedbackMutation).toHaveBeenCalledTimes(1)
      const savedFigure = wrapper.get('[data-testid="learn-session-retrieval-saved"]')
      expect(savedFigure.find('blockquote').exists()).toBe(false)
      expect(savedFigure.text()).toContain('Your saved answer isn’t available to display right now.')
      wrapper.unmount()
    }
  })

  it('Stage B P1-3, P2-4, P2-5 & P3-6: refuses startStudySession assessment results, binds retry revisions to idempotency keys, recovers pre-seal assistance state on reload, and recovers missing post-seal teach_back_guide', async () => {
    // P1-3 (Today): startStudySession returning { status: 'assessment', assessment: { kind: 'blocked', reasonCode: 'check_required' } }
    // MUST NOT emit 'started', MUST NOT set started=true, and MUST NOT fabricate sessionRevision + 1!
    const startedEvents: number[] = []
    startMutation.mockResolvedValueOnce({
      status: 'assessment',
      assessment: { kind: 'blocked', reasonCode: 'check_required' },
      deliveryGrant: null,
    })
    const openOnBlockedStart = vi.fn()
    const assessWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'ready', sessionRevision: 1 },
        teachingProjection: fixtures.today.afterPracticeAccepted,
        flowCommands: { openIndependentApplication: openOnBlockedStart },
        onStarted: () => { startedEvents.push(1) },
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(startMutation).toHaveBeenCalledTimes(1)
    expect(startedEvents).toHaveLength(0)

    // Clicking Start Case retries startStudySession with the original revision (1, NOT fabricated 2!) and refuses opening while still blocked
    startMutation.mockResolvedValueOnce({
      status: 'assessment',
      assessment: { kind: 'unprepared', reasonCode: 'check_unprepared' },
      deliveryGrant: null,
    })
    await assessWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    expect(startMutation).toHaveBeenCalledTimes(2)
    expect(startMutation).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedSessionRevision: 1 }))
    expect(openOnBlockedStart).not.toHaveBeenCalled()
    expect(startedEvents).toHaveLength(0)
    assessWrapper.unmount()

    // P2-4a & P2-4b: Bound { key, expectedSessionRevision } prevents idempotency_conflict AND revision overshoot when reactive props.sessionRevision updates before retry!
    const baseAfterPractice = fixtures.today.afterPracticeAccepted
    if (baseAfterPractice.status !== 'available') throw new Error('Expected available')
    const openWithDrop = vi.fn()
      .mockRejectedValueOnce(new Error('response dropped after commit'))
      .mockResolvedValueOnce({ ...openedGrant, revision: 1, replayed: true })
    const helpWithDrop = vi.fn()
      .mockRejectedValueOnce(new Error('help response dropped after commit'))
      .mockResolvedValueOnce({
        result: {
          status: 'delivered',
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          deliveryExposureId: 'exp_help_bound_1',
          supportKind: 'progressive_hint',
          assistanceState: 'assisted',
          assistanceRevision: 1,
          deliveredAt: 1_800_000_045_000,
          contaminated: false,
          replayed: true,
        },
        content: { kind: 'progressive_hint', plainText: 'Check total momentum before dividing.' },
      })
      .mockResolvedValueOnce({
        result: {
          status: 'delivered',
          version: LEARN_V2_ASSISTANCE_DELIVERY_VERSION,
          policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
          assessmentOpportunityId: openedGrant.assessmentOpportunityId,
          deliveryExposureId: 'exp_help_bound_2',
          supportKind: 'worked_example',
          assistanceState: 'assisted',
          assistanceRevision: 2,
          deliveredAt: 1_800_000_046_000,
          contaminated: false,
          replayed: false,
        },
        content: null,
      })

    const boundWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'in_progress', sessionRevision: 2 },
        teachingProjection: baseAfterPractice,
        flowCommands: {
          openIndependentApplication: openWithDrop,
          requestApplicationHelp: helpWithDrop,
        },
      },
      attachTo: document.body,
    })
    await flushPromises()

    // Attempt 1 of openIndependentApplication drops after server bumped sessionRevision 2 -> 3
    await boundWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    const firstOpenCall = openWithDrop.mock.calls[0]![0]
    expect(firstOpenCall.expectedSessionRevision).toBe(2)

    // Reactive props.sessionRevision syncs to 3 BEFORE user clicks retry!
    await boundWrapper.setProps({
      candidate: { ...candidate, status: 'in_progress', sessionRevision: 3 },
    })
    await boundWrapper.get('[data-testid="learn-session-start-case"]').trigger('click')
    await flushPromises()
    // Retry MUST reuse exact bound idempotencyKey AND bound expectedSessionRevision (2), and leave localSessionRevision at 3 (NO overshoot to 4!)
    const secondOpenCall = openWithDrop.mock.calls[1]![0]
    expect(secondOpenCall.idempotencyKey).toBe(firstOpenCall.idempotencyKey)
    expect(secondOpenCall.expectedSessionRevision).toBe(2)

    // Now open Help -> pick hint: Attempt 1 sends expectedSessionRevision: 3 (proving open did NOT overshoot to 4!) and drops after commit (3 -> 4)
    await boundWrapper.get('[data-testid="learn-session-help-button"]').trigger('click')
    await flushPromises()
    await boundWrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    const firstHelpCall = helpWithDrop.mock.calls[0]![0]
    expect(firstHelpCall.expectedSessionRevision).toBe(3)

    // Reactive props.sessionRevision syncs to 4 BEFORE user clicks retry!
    await boundWrapper.setProps({
      candidate: { ...candidate, status: 'in_progress', sessionRevision: 4 },
    })
    await boundWrapper.get('[data-testid="learn-session-help-pick-hint"]').trigger('click')
    await flushPromises()
    const secondHelpCall = helpWithDrop.mock.calls[1]![0]
    expect(secondHelpCall.idempotencyKey).toBe(firstHelpCall.idempotencyKey)
    expect(secondHelpCall.expectedSessionRevision).toBe(3)

    // Switching to worked_example after synced replayed hint sends expectedSessionRevision: 4 (NO overshoot to 5!)
    await boundWrapper.get('[data-testid="learn-session-help-switch-example"]').trigger('click')
    await flushPromises()
    expect(helpWithDrop.mock.calls[2]![0].expectedSessionRevision).toBe(4)
    boundWrapper.unmount()

    // P2-5: Reloading during an open unsealed case after assistance recovers "Had help" from getIndependentApplicationPrompt.assistanceState!
    const withheldAtThreshold: LearnTodayTeachingProjection = {
      ...baseAfterPractice,
      surfaces: baseAfterPractice.surfaces.filter(s => s.role !== 'independent_application_prompt'),
      withheldSurfaces: [
        ...baseAfterPractice.withheldSurfaces.filter(s => s.role !== 'independent_application_prompt'),
        { role: 'independent_application_prompt', releaseBoundary: 'after_practice_response', reasonCode: 'not_delivered' },
      ],
    }
    for (const [serverAssistance, expectPill] of [['assisted', true], ['unassisted', false]] as const) {
      const reloadPrompt = vi.fn().mockResolvedValueOnce({
        status: 'available',
        studySessionId: FIXTURE_IDS.studySessionId,
        assessmentOpportunityId: openedGrant.assessmentOpportunityId,
        deliveryGrantId: openedGrant.deliveryGrantId,
        policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
        phase: 'test_open',
        revision: 2,
        caseId: 'case_reload_assist',
        prompt: 'Reloaded independent case prompt.',
        promptDigest: 'sha256:reload_assist_01',
        assistanceState: serverAssistance,
      })
      const assistReloadWrapper = await mountSuspended(TodaySession, {
        props: {
          candidate: { ...candidate, status: 'in_progress', sessionRevision: 4 },
          teachingProjection: withheldAtThreshold,
          flowCommands: { readIndependentApplicationPrompt: reloadPrompt },
        },
        attachTo: document.body,
      })
      await flushPromises()
      expect(assistReloadWrapper.get('[data-testid="learn-session-case"]').exists()).toBe(true)
      expect(assistReloadWrapper.find('[data-testid="learn-session-had-help"]').exists()).toBe(expectPill)
      assistReloadWrapper.unmount()
    }

    // P3-6: Sealed session missing teach_back_guide recovers it via bounded idempotent deliverFormativeFeedback retry + refresh!
    const sealedAllGuides = fixtures.today.afterAllGuidesReleased
    if (sealedAllGuides.status !== 'available') throw new Error('Expected available')
    const sealedMissingTeachBackGuide: LearnTodayTeachingProjection = {
      ...sealedAllGuides,
      stageState: {
        ...sealedAllGuides.stageState,
        stages: {
          ...sealedAllGuides.stageState.stages,
          teach_back: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.teachBackSlotId },
        },
      },
      surfaces: sealedAllGuides.surfaces.filter(s => s.role !== 'teach_back_guide'),
      withheldSurfaces: [
        ...sealedAllGuides.withheldSurfaces.filter(s => s.role !== 'teach_back_guide'),
        { role: 'teach_back_guide', releaseBoundary: 'after_application_sealed_and_teach_back_response', reasonCode: 'not_delivered' },
      ],
    }
    const recoverTeachBackFeedback = vi.fn().mockResolvedValue({ status: 'granted', replayed: false })
    const recoverReadState = vi.fn().mockImplementation(async (input: { target: { responseSlotId?: string } }) => {
      if (input.target.responseSlotId === FIXTURE_IDS.teachBackSlotId) {
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target: { responseSlotId: FIXTURE_IDS.teachBackSlotId },
          revision: 2,
          state: 'accepted',
          work: {
            submissionId: 'sub_tb_recover_01',
            acceptedAt: 1_800_000_055_000,
            body: { bodyAvailability: 'available', payload: { kind: 'text', text: 'Momentum is conserved in closed systems.' } },
          },
        }
      }
      return { status: 'unavailable', reasonCode: 'not_found' }
    })
    queryStatus.value = 'success'
    queryPending.value = false
    queryContent.value = {
      revision: 1,
      blocks: [],
      teachingProjection: sealedMissingTeachBackGuide,
    }
    const recoverRefresh = vi.fn().mockImplementation(async () => {
      queryContent.value = {
        revision: 1,
        blocks: [],
        teachingProjection: sealedAllGuides,
      }
    })
    const tbRecoverWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: { ...candidate, status: 'completed', sessionRevision: 5 },
        flowCommands: {
          readResponseState: recoverReadState,
          deliverFormativeFeedback: recoverTeachBackFeedback,
          refreshProjection: recoverRefresh,
        },
      },
      attachTo: document.body,
    })
    await flushPromises()

    expect(recoverTeachBackFeedback).toHaveBeenCalledTimes(1)
    expect(recoverTeachBackFeedback).toHaveBeenCalledWith(expect.objectContaining({
      version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
      responseSlotId: FIXTURE_IDS.teachBackSlotId,
      expectedSlotRevision: 2,
      flow: 'today',
    }))
    expect(recoverRefresh).toHaveBeenCalledTimes(1)
    expect(tbRecoverWrapper.get('[data-testid="learn-session-teach-back-guide"]').exists()).toBe(true)
    tbRecoverWrapper.unmount()
  })
})
