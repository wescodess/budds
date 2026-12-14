import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { getFunctionName } from 'convex/server'
import { FIXTURE_IDS, buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'
import {
  resolveRevisionReplacementViewModel,
  type RevisionReplacementActionDetail,
  type RevisionReplacementDeferredDecision,
} from '~/components/learn/revision-replacement-recovery-model'

const isOnline = ref(true)
const startMutation = vi.fn()
const meaningfulStartMutation = vi.fn()
const assistanceMutation = vi.fn()
const submitAction = vi.fn()
const stageMutation = vi.fn()
const reportRenderFailureMutation = vi.fn()
const queryContent = ref<unknown>(null)
const queryError = ref<Error | null>(null)
const refreshContentQuery = vi.fn()

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvexMutation', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  if (name.includes('startStudySession')) return { mutate: startMutation }
  if (name.includes('recordMeaningfulActivityStarted')) return { mutate: meaningfulStartMutation }
  if (name.includes('recordAssistanceUse')) return { mutate: assistanceMutation }
  if (name.includes('submitCanvasResponse')) return { mutate: stageMutation }
  if (name.includes('reportRenderFailure')) return { mutate: reportRenderFailureMutation }
  return { mutate: vi.fn() }
})
mockNuxtImport('useConvexAction', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return { mutate: name.includes('submit') ? submitAction : vi.fn() }
})
mockNuxtImport('useConvexQuery', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return name.includes('getSessionContent')
    ? { data: queryContent, error: queryError, status: ref('idle'), refresh: refreshContentQuery }
    : { data: ref(null), error: ref(null), status: ref('idle'), refresh: vi.fn() }
})

let RevisionReplacementRecovery: typeof import('~/components/learn/RevisionReplacementRecovery.vue')['default']
let TodaySession: typeof import('~/components/learn-v2/TodaySession.vue')['default']
let ReadySessionCanvas: typeof import('~/components/learn-adaptive/ReadySessionCanvas.vue')['default']

beforeAll(async () => {
  RevisionReplacementRecovery = (await import('~/components/learn/RevisionReplacementRecovery.vue')).default
  TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
  ReadySessionCanvas = (await import('~/components/learn-adaptive/ReadySessionCanvas.vue')).default
})

const FORBIDDEN_LEARNER_TERMS = [
  /\bscor(?:e|ed|ing)\b/i,
  /\brubric\b/i,
  /\bcriteria\b/i,
  /\bmastery\b/i,
  /\bweights?\b/i,
  /\bunlock\b/i,
  /\belevate\b/i,
  /\bcohort\b/i,
  /\bepoch\b/i,
  /revision_replacement_deferred/i,
  /active_sealed_submission/i,
  /active_retryable_scoring_failure/i,
  /active_ambiguous_scoring_outcome/i,
  /measurement_day30/i,
  /stale_guard_revision/i,
]

const FORBIDDEN_DESTRUCTIVE_LABELS = /\b(cancel|withdraw|abandon|discard|delete|skip|force|override|queue)\b/i

function assertLearnerSafeText(text: string) {
  for (const pattern of FORBIDDEN_LEARNER_TERMS) {
    expect(text).not.toMatch(pattern)
  }
}

function assertNoDestructiveControls(wrapper: { findAll: (selector: string) => Array<{ text: () => string }> }) {
  const controls = wrapper.findAll('button, a')
  for (const control of controls) {
    expect(control.text()).not.toMatch(FORBIDDEN_DESTRUCTIVE_LABELS)
  }
}

function buildOpenSessionDecision(): RevisionReplacementDeferredDecision {
  return {
    status: 'blocked',
    code: 'revision_replacement_deferred',
    policyVersion: 'learn-v2.revision-replacement.v1',
    learningVoidId: 'void_epi_301',
    replacementKind: 'blueprint_replacement',
    guardRevision: 7,
    reasonCodes: ['active_in_progress_session'],
    blockingReferences: [
      {
        kind: 'live_session',
        studySessionId: 'session_blinding_01',
        studyPlanRevisionId: 'plan_rev_4',
        status: 'in_progress',
      },
    ],
  }
}

function buildMultiBlockerPayload() {
  return {
    decision: {
      status: 'blocked',
      code: 'revision_replacement_deferred',
      policyVersion: 'learn-v2.revision-replacement.v1',
      learningVoidId: 'void_epi_301',
      replacementKind: 'blueprint_replacement',
      guardRevision: 9,
      reasonCodes: ['active_in_progress_session', 'active_scoring_pending'],
      blockingReferences: [
        {
          kind: 'live_session',
          studySessionId: 'session_blinding_01',
          studyPlanRevisionId: 'plan_rev_4',
          status: 'in_progress',
        },
        {
          kind: 'assessment_opportunity',
          assessmentOpportunityId: 'opp_randomisation_02',
          blueprintRevisionId: 'bp_rev_2',
          objectiveId: 'obj_randomisation',
          phase: 'scoring_pending',
          purposeKind: 'independent_application',
          studySessionId: 'session_randomisation_02',
          submissionId: 'sub_randomisation_02',
        },
      ],
    },
    displayByReference: [
      {
        studySessionId: 'session_blinding_01',
        title: 'Explain how blinding keeps expectations out of the results',
        startedLabel: 'Monday',
      },
      {
        assessmentOpportunityId: 'opp_randomisation_02',
        title: 'Explain what randomisation protects a trial against',
        startedLabel: 'Tuesday',
      },
    ],
  }
}

const todayCandidate = {
  studySessionId: FIXTURE_IDS.studySessionId,
  status: 'in_progress',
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

const readyCanvas = {
  ownerId: 'owner_1',
  status: 'ready',
  thread: { id: FIXTURE_IDS.threadId, outcome: 'Apply conservation of momentum', intent: 'understand', revision: 2 },
  activity: {
    id: FIXTURE_IDS.activityId,
    status: 'eligible',
    purpose: 'Apply the concept to a new case.',
    reasonCode: 'ready_v2_session',
    planRevision: 1,
    evidenceScope: { version: 'learn-adaptive.canvas-evidence-scope.v1', integrityState: 'accepted', sourceRefs: ['source_1'] },
    primitive: {
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      type: 'cited_explanation',
      action: 'continue',
      testId: 'learn-primitive-cited-explanation',
      props: { heading: 'Momentum', explanation: 'Baseline plain-text explanation.', sourceRefs: ['source_1'] },
    },
    fallback: { testId: 'learn-activity-fallback', title: 'Activity unavailable', body: 'Try later.', primaryAction: { label: 'Continue safely' } },
    requiredAction: { kind: 'continue', label: 'Continue' },
  },
  session: {
    studySessionId: FIXTURE_IDS.studySessionId,
    revision: 2,
    contentRevision: 1,
    planRecordRevision: 5,
    blueprintRecordRevision: 3,
    scheduledStartAt: 0,
    scheduledEndAt: null,
    timezone: 'UTC',
  },
  responsePrompt: 'Baseline plain-text prompt.',
}

describe('RevisionReplacementRecovery view-model parsing (D17 / #466)', () => {
  it('classifies all D6 blocking reference kinds and unwraps ConvexError envelopes cleanly', () => {
    const wrapped = {
      data: {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        policyVersion: 'learn-v2.revision-replacement.v1',
        learningVoidId: 'void_1',
        replacementKind: 'blueprint_replacement',
        guardRevision: 12,
        reasonCodes: [
          'active_in_progress_session',
          'active_scoring_pending',
          'active_retryable_scoring_failure',
          'active_ambiguous_scoring_outcome',
          'outstanding_retained_check',
          'outstanding_measurement_day30',
        ],
        blockingReferences: [
          { kind: 'today_admission', assessmentOpportunityId: 'opp_1', studySessionId: 'sess_1' },
          { kind: 'scoring_job', scoringJobId: 'job_1', jobType: 'mastery_scoring', status: 'running', submissionId: 'sub_1' },
          { kind: 'scoring_job', scoringJobId: 'job_2', jobType: 'sealed_response_scoring', status: 'failed', submissionId: 'sub_2' },
          { kind: 'scoring_job', scoringJobId: 'job_3', jobType: 'calibration_scoring', status: 'blocked', submissionId: 'sub_3' },
          {
            kind: 'earned_obligation',
            obligationId: 'obl_1',
            obligationKind: 'retained_check',
            status: 'earned_unmaterialized',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_1',
          },
          {
            kind: 'measurement_assignment',
            assignmentId: 'asgn_1',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_2',
            horizon: 'day30',
          },
          { kind: 'protected_work', linkId: 'link_1', workKind: 'opened_assessment', assessmentOpportunityId: 'opp_7' },
          { kind: 'plan_work_pin', pinId: 'pin_1', studySessionId: 'sess_9' },
        ],
      },
    }

    const vm = resolveRevisionReplacementViewModel({ payload: wrapped })
    expect(vm.mode).toBe('blocked')
    expect(vm.guardRevision).toBe(12)
    expect(vm.learningVoidId).toBe('void_1')
    expect(vm.blockers.map(item => item.kind)).toEqual([
      'open_session',
      'pending_result',
      'retryable_failure',
      'unconfirmed_outcome',
      'booked_check',
      'booked_check',
      'open_session',
      'open_session',
    ])
    expect(vm.leadIndex).toBe(0)
    expect(vm.eyebrow).toBe('Your new map isn’t in use yet · 1 of 8')
    expect(vm.remainingLine).toBe('7 more things are holding it.')
  })

  it('preserves exact server order when the first actionable blocker is not index 0', () => {
    const vm = resolveRevisionReplacementViewModel({
      payload: {
        decision: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'plan_reflow',
          guardRevision: 4,
          reasonCodes: ['active_scoring_pending', 'active_in_progress_session'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_pending',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'scoring_pending',
              purposeKind: 'independent_application',
              submissionId: 'sub_pending',
            },
            {
              kind: 'live_session',
              studySessionId: 'sess_open',
              studyPlanRevisionId: 'plan_1',
              status: 'in_progress',
            },
          ],
        },
        displayByReference: [
          { assessmentOpportunityId: 'opp_pending', title: 'Pending topic', startedLabel: 'Tuesday' },
          { studySessionId: 'sess_open', title: 'Open topic', startedLabel: 'Monday' },
        ],
      },
    })

    expect(vm.subjectNoun).toBe('plan')
    expect(vm.defaultAcceptLabel).toBe('Accept study plan')
    expect(vm.blockers.map(b => b.listTitle)).toEqual(['Pending topic', 'Open topic'])
    expect(vm.leadIndex).toBe(1)
    expect(vm.leadBlocker?.listTitle).toBe('Open topic')
  })

  it('handles StudySessionReflowResultV2 deferred payload cleanly', () => {
    const vm = resolveRevisionReplacementViewModel({
      payload: {
        version: 'learn-v2.session-reflow.v2',
        status: 'deferred',
        code: 'revision_replacement_deferred',
        reasonCodes: ['in_progress_session_active'],
        blockingSessionIds: ['sess_reflow_1'],
        activePlanPreserved: true,
      },
    })

    expect(vm.mode).toBe('blocked')
    expect(vm.subjectNoun).toBe('plan')
    expect(vm.blockers).toHaveLength(1)
    expect(vm.blockers[0]?.kind).toBe('open_session')
    expect(vm.blockers[0]?.identity.studySessionId).toBe('sess_reflow_1')
  })

  it('resolves P1-2 classification invariants (unresolved reservation, scored/submitted opportunities, no sibling cross-contamination)', () => {
    // scoring_job failed with active_unresolved_provider_reservation and no retryable reason -> unconfirmed_outcome
    const unresolvedReservation = resolveRevisionReplacementViewModel({
      payload: {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_unresolved_provider_reservation'],
        blockingReferences: [
          { kind: 'scoring_job', scoringJobId: 'job_res_1', jobType: 'mastery_scoring', status: 'failed', submissionId: 'sub_res_1' },
          { kind: 'scoring_job', scoringJobId: 'job_can_2', jobType: 'mastery_scoring', status: 'cancelled', submissionId: 'sub_can_2' },
        ],
      },
    })
    expect(unresolvedReservation.blockers.map(b => b.kind)).toEqual(['unconfirmed_outcome', 'unconfirmed_outcome'])
    expect(unresolvedReservation.blockers.every(b => b.actionKind === null)).toBe(true)

    // assessment_opportunity scored_pass / scored_fail / non-open with submissionId -> pending_result (never open_session / Resume)
    const submittedOpps = resolveRevisionReplacementViewModel({
      payload: {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['scored_opportunity_missing_attempt', 'unresolved_submission_without_attempt'],
        blockingReferences: [
          {
            kind: 'assessment_opportunity',
            assessmentOpportunityId: 'opp_pass',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_1',
            phase: 'scored_pass',
            purposeKind: 'independent_application',
            submissionId: 'sub_pass',
          },
          {
            kind: 'assessment_opportunity',
            assessmentOpportunityId: 'opp_fail',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_2',
            phase: 'scored_fail',
            purposeKind: 'independent_application',
          },
          {
            kind: 'assessment_opportunity',
            assessmentOpportunityId: 'opp_sub',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_3',
            phase: 'awaiting_commit',
            purposeKind: 'independent_application',
            submissionId: 'sub_uncommitted',
          },
        ],
      },
    })
    expect(submittedOpps.blockers.map(b => b.kind)).toEqual(['pending_result', 'pending_result', 'pending_result'])
    expect(submittedOpps.blockers.every(b => b.actionKind === null)).toBe(true)

    // Correlated siblings classify accurately without cross-contaminating unrelated siblings
    const mixedSiblings = resolveRevisionReplacementViewModel({
      payload: {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_ambiguous_scoring_outcome', 'active_sealed_submission', 'active_plan_work_pin'],
        blockingReferences: [
          {
            kind: 'assessment_opportunity',
            assessmentOpportunityId: 'opp_reconcile',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_1',
            phase: 'reconciliation_required',
            purposeKind: 'independent_application',
            submissionId: 'sub_reconcile',
          },
          {
            kind: 'scoring_job',
            scoringJobId: 'job_linked_to_reconcile',
            jobType: 'mastery_scoring',
            status: 'failed',
            assessmentOpportunityId: 'opp_reconcile',
            submissionId: 'sub_reconcile',
          },
          {
            kind: 'protected_work',
            linkId: 'link_unrelated_sealed',
            workKind: 'sealed_submission',
            submissionId: 'sub_unrelated_pending',
          },
          {
            kind: 'plan_work_pin',
            pinId: 'pin_session_only',
            studySessionId: 'sess_pinned_open',
          },
        ],
      },
    })
    expect(mixedSiblings.blockers.map(b => b.kind)).toEqual([
      'unconfirmed_outcome',
      'unconfirmed_outcome',
      'pending_result',
      'open_session',
    ])
  })

  it('resolves P2-1 StudySessionReflowResultV2 feasible, partial displayByReference with blockingSessionIds, and protected_work_unresolved', () => {
    const feasible = resolveRevisionReplacementViewModel({
      payload: {
        version: 'learn-v2.session-reflow.v2',
        status: 'feasible',
        retiredSessionIds: [],
        preservedCompletedSessionIds: [],
        workloadPins: [],
      },
    })
    expect(feasible.mode).toBe('ready')
    expect(feasible.subjectNoun).toBe('plan')
    expect(feasible.defaultAcceptLabel).toBe('Accept study plan')

    const partialReflow = resolveRevisionReplacementViewModel({
      payload: {
        decision: {
          version: 'learn-v2.session-reflow.v2',
          status: 'deferred',
          code: 'revision_replacement_deferred',
          reasonCodes: ['in_progress_session_active'],
          blockingSessionIds: ['sess_a', 'sess_b'],
          activePlanPreserved: true,
        },
        displayByReference: [
          { studySessionId: 'sess_a', title: 'Session A title', startedLabel: 'Monday' },
        ],
      },
      hostIdentity: {
        studySessionId: 'host_sess',
        assessmentOpportunityId: 'host_opp',
        submissionId: 'host_sub',
      },
    })
    expect(partialReflow.blockers).toHaveLength(2)
    expect(partialReflow.blockers[0]?.identity.studySessionId).toBe('sess_a')
    expect(partialReflow.blockers[0]?.identity.assessmentOpportunityId).toBeNull()
    expect(partialReflow.blockers[0]?.listTitle).toBe('Session A title')
    expect(partialReflow.blockers[1]?.identity.studySessionId).toBe('sess_b')
    expect(partialReflow.blockers[1]?.identity.submissionId).toBeNull()

    const genericProtected = resolveRevisionReplacementViewModel({
      payload: {
        version: 'learn-v2.session-reflow.v2',
        status: 'deferred',
        code: 'revision_replacement_deferred',
        reasonCodes: ['protected_work_unresolved'],
        blockingSessionIds: [],
        activePlanPreserved: true,
      },
    })
    expect(genericProtected.blockers).toHaveLength(1)
    expect(genericProtected.blockers[0]?.kind).toBe('pending_result')
    expect(genericProtected.blockers[0]?.actionKind).toBeNull()
  })

  it('resolves P3-1 display matching specificity order (referenceIndex first, then narrowest ID before studySessionId)', () => {
    const vm = resolveRevisionReplacementViewModel({
      payload: {
        decision: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          reasonCodes: ['active_in_progress_session', 'active_retryable_scoring_failure'],
          blockingReferences: [
            { kind: 'live_session', studySessionId: 'shared_sess', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_specific',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              studySessionId: 'shared_sess',
              submissionId: 'sub_specific',
            },
          ],
        },
        displayByReference: [
          // Broad studySessionId entry appears first in array
          { studySessionId: 'shared_sess', title: 'Broad session display' },
          // More specific submissionId entry appears later in array
          { submissionId: 'sub_specific', title: 'Specific submission display' },
          // Explicit referenceIndex override for index 0
          { referenceIndex: 0, title: 'Indexed session display' },
        ],
      },
    })

    expect(vm.blockers[0]?.listTitle).toBe('Indexed session display')
    expect(vm.blockers[1]?.listTitle).toBe('Specific submission display')
  })

  it('fails closed for uncorrelated failed scoring jobs with active_unresolved_provider_reservation alongside retryable siblings (Stage B P1-1)', () => {
    const vm = resolveRevisionReplacementViewModel({
      payload: {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_unresolved_provider_reservation', 'active_retryable_scoring_failure'],
        blockingReferences: [
          {
            kind: 'scoring_job',
            scoringJobId: 'job_uncorrelated_failed',
            jobType: 'mastery_scoring',
            status: 'failed',
            submissionId: 'sub_unresolved',
          },
          {
            kind: 'assessment_opportunity',
            assessmentOpportunityId: 'opp_retryable_sibling',
            blueprintRevisionId: 'bp_1',
            objectiveId: 'obj_2',
            phase: 'retryable_failure',
            purposeKind: 'independent_application',
            submissionId: 'sub_retryable_sibling',
          },
        ],
      },
    })

    expect(vm.blockers.map(b => b.kind)).toEqual(['unconfirmed_outcome', 'retryable_failure'])
    expect(vm.blockers[0]?.actionKind).toBeNull()
    expect(vm.blockers[1]?.actionKind).toBe('retry')
  })

  it('maps D6 conflict and booked-check reason codes accurately (Stage B P1-2)', () => {
    for (const conflictCode of ['idempotency_conflict', 'unopened_check_reflow_authority_unavailable']) {
      const vm = resolveRevisionReplacementViewModel({
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'plan_reflow',
          reasonCodes: [conflictCode],
          blockingReferences: [],
        },
      })
      expect(vm.mode, conflictCode).toBe('conflict')
      expect(vm.primaryAction?.kind, conflictCode).toBe('reload')
      expect(vm.primaryAction?.label, conflictCode).toBe('Reload')
    }

    for (const bookedCode of [
      'outstanding_measurement_delayed',
      'obligation_window_violation',
      'obligation_remapping_unavailable',
    ]) {
      const vm = resolveRevisionReplacementViewModel({
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          reasonCodes: [bookedCode],
          blockingReferences: [],
        },
      })
      expect(vm.mode, bookedCode).toBe('blocked')
      expect(vm.blockers.map(b => b.kind), bookedCode).toEqual(['booked_check'])
      expect(vm.blockers[0]?.actionKind, bookedCode).toBeNull()
    }
  })

  it('prevents narrower-scoped display entries from binding onto broader or sibling references sharing studySessionId (Stage B P2-1)', () => {
    const vm = resolveRevisionReplacementViewModel({
      payload: {
        decision: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          reasonCodes: ['active_in_progress_session', 'active_retryable_scoring_failure'],
          blockingReferences: [
            { kind: 'live_session', studySessionId: 'sess_1', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_B',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_B',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              studySessionId: 'sess_1',
              submissionId: 'sub_B',
            },
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_A',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_A',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              studySessionId: 'sess_1',
              submissionId: 'sub_A',
            },
          ],
        },
        displayByReference: [
          {
            studySessionId: 'sess_1',
            assessmentOpportunityId: 'opp_A',
            submissionId: 'sub_A',
            title: 'Opp A',
          },
        ],
      },
    })

    expect(vm.blockers[0]?.title).toBeNull()
    expect(vm.blockers[0]?.listTitle).toBe('Unfinished session')
    expect(vm.blockers[1]?.title).toBeNull()
    expect(vm.blockers[1]?.listTitle).toBe('Saved answer')
    expect(vm.blockers[2]?.title).toBe('Opp A')
    expect(vm.blockers[2]?.listTitle).toBe('Opp A')
  })

  it('validates keepStudyingHref strictly as a safe relative path (Stage B P3-1)', () => {
    const basePayload = {
      status: 'blocked',
      code: 'revision_replacement_deferred',
      reasonCodes: ['active_ambiguous_scoring_outcome'],
      blockingReferences: [{ kind: 'scoring_job', scoringJobId: 'job_ks', jobType: 'mastery_scoring', status: 'blocked' }],
    }

    expect(resolveRevisionReplacementViewModel({
      payload: basePayload,
      keepStudyingHref: '/app/learn/today',
    }).keepStudyingHref).toBe('/app/learn/today')

    for (const unsafeHref of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/x',
      'https://evil.example/x',
      '/foo\\bar',
      '/foo\nbar',
    ]) {
      expect(
        resolveRevisionReplacementViewModel({
          payload: basePayload,
          keepStudyingHref: unsafeHref,
        }).keepStudyingHref,
        unsafeHref,
      ).toBeNull()
    }
  })
})

describe('RevisionReplacementRecovery component (D17 / #466)', () => {
  beforeEach(() => {
    isOnline.value = true
    queryContent.value = null
    queryError.value = null
    refreshContentQuery.mockReset()
    startMutation.mockReset().mockResolvedValue({ sessionContentRevision: 1 })
    meaningfulStartMutation.mockReset().mockResolvedValue({ status: 'recorded', replayed: false })
    assistanceMutation.mockReset()
    submitAction.mockReset()
    stageMutation.mockReset()
    reportRenderFailureMutation.mockReset()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders State 12 (open session), invokes onResume with preserved identity, and locks draft Accept bar', async () => {
    const onResume = vi.fn()
    const onAccept = vi.fn()

    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        host: 'draft',
        studySessionId: 'session_blinding_01',
        sessionRevision: 5,
        contentRevision: 3,
        showDraftBar: true,
        payload: {
          decision: buildOpenSessionDecision(),
          displayByReference: [
            {
              studySessionId: 'session_blinding_01',
              title: 'Explain how blinding keeps expectations out of the results',
              startedLabel: 'Monday',
            },
          ],
        },
        onResume,
        onAccept,
      },
    })

    expect(wrapper.get('[data-testid="learn-replacement-recovery-eyebrow"]').text()).toBe('Your new map isn’t in use yet')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Finish the session you started')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'You started “Explain how blinding keeps expectations out of the results” on Monday. It belongs to your current map, so the new one can’t take over until it’s done. Your changes are kept as a draft.',
    )

    const resumeBtn = wrapper.get('[data-testid="learn-replacement-recovery-action-resume"]')
    expect(resumeBtn.text()).toContain('Resume session')
    expect(resumeBtn.classes()).toContain('min-h-11')
    expect(resumeBtn.attributes('class')).toContain('--learn-focus-ring')

    const lockLine = wrapper.get('[data-testid="learn-replacement-recovery-lock-line"]')
    expect(lockLine.text()).toContain('Can’t accept yet: waiting on 1 session')
    const acceptBtn = wrapper.get('[data-testid="learn-replacement-recovery-accept"]')
    expect(acceptBtn.attributes('disabled')).toBeDefined()
    expect(acceptBtn.attributes('aria-describedby')).toBe(lockLine.attributes('id'))
    expect(acceptBtn.attributes('class')).toContain('border-border')
    expect(acceptBtn.attributes('class')).not.toContain('bg-primary')

    await resumeBtn.trigger('click')
    await flushPromises()
    expect(onResume).toHaveBeenCalledTimes(1)
    const detail = onResume.mock.calls[0]?.[0] as RevisionReplacementActionDetail
    expect(detail.studySessionId).toBe('session_blinding_01')
    expect(detail.sessionRevision).toBe(5)
    expect(detail.contentRevision).toBe(3)
    expect(detail.guardRevision).toBe(7)
    expect(detail.learningVoidId).toBe('void_epi_301')
    expect(onAccept).not.toHaveBeenCalled()

    assertLearnerSafeText(wrapper.text())
    assertNoDestructiveControls(wrapper)
    wrapper.unmount()
  })

  it('renders State 13 & 14 (multi-blocker Count with See all), preserves server order, traps Tab focus, and restores focus on Escape', async () => {
    const onResume = vi.fn()
    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      attachTo: document.body,
      props: {
        showDraftBar: true,
        payload: buildMultiBlockerPayload(),
        onResume,
      },
    })

    expect(wrapper.get('[data-testid="learn-replacement-recovery-eyebrow"]').text()).toBe('Your new map isn’t in use yet · 1 of 2')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-more"]').text()).toContain('1 more thing is holding it.')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-lock-line"]').text()).toContain('Can’t accept yet: waiting on 2 things')

    const seeAllBtn = wrapper.get('[data-testid="learn-replacement-recovery-see-all"]')
    expect(seeAllBtn.attributes('aria-expanded')).toBe('false')
    await seeAllBtn.trigger('click')
    await nextTick()

    const dialog = wrapper.get('[data-testid="learn-replacement-recovery-dialog"]')
    expect(dialog.attributes('role')).toBe('dialog')
    expect(dialog.attributes('aria-modal')).toBe('true')
    expect(dialog.attributes('aria-labelledby')).toBe(wrapper.get('[data-testid="learn-replacement-recovery-dialog-title"]').attributes('id'))
    expect(wrapper.get('[data-testid="learn-replacement-recovery-backdrop"]').attributes('class')).toContain('bg-black/80')
    expect(dialog.attributes('class')).toContain('shadow-lg')
    expect(dialog.attributes('class')).toContain('rounded-t-2xl')
    expect(dialog.attributes('class')).toContain('sm:rounded-2xl')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-dialog-title"]').text()).toBe('What’s holding your new map')

    const item0 = wrapper.get('[data-testid="learn-replacement-recovery-item-0"]')
    const item1 = wrapper.get('[data-testid="learn-replacement-recovery-item-1"]')
    expect(item0.attributes('data-blocker-lead')).toBe('true')
    expect(item0.text()).toContain('Explain how blinding keeps expectations out of the results')
    expect(item0.text()).toContain('Up next. Started Monday, not finished.')
    expect(item0.find('[data-testid="learn-replacement-recovery-item-action-0"]').text()).toBe('Resume')

    expect(item1.attributes('data-blocker-lead')).toBe('false')
    expect(item1.text()).toContain('Explain what randomisation protects a trial against')
    expect(item1.text()).toContain('Your answer from Tuesday is saved. Its result isn’t in yet. Nothing to do.')
    expect(item1.find('[data-testid="learn-replacement-recovery-item-action-1"]').exists()).toBe(false)

    // Keyboard Tab wrap inside focus trap
    const closeBtn = wrapper.get('[data-testid="learn-replacement-recovery-dialog-close"]').element as HTMLElement
    const doneBtn = wrapper.get('[data-testid="learn-replacement-recovery-dialog-done"]').element as HTMLElement
    expect(document.activeElement).toBe(closeBtn)

    doneBtn.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.activeElement).toBe(closeBtn)

    closeBtn.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    expect(document.activeElement).toBe(doneBtn)

    // Escape closes dialog and restores focus to See all trigger
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(wrapper.find('[data-testid="learn-replacement-recovery-dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(seeAllBtn.element)

    // Reopen and invoke row action directly
    await seeAllBtn.trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="learn-replacement-recovery-item-action-0"]').trigger('click')
    await flushPromises()
    expect(onResume).toHaveBeenCalledTimes(1)
    expect((onResume.mock.calls[0]?.[0] as RevisionReplacementActionDetail).studySessionId).toBe('session_blinding_01')

    assertLearnerSafeText(wrapper.text())
    assertNoDestructiveControls(wrapper)
    wrapper.unmount()
  })

  it('renders State 15 (pending result) with server date and cleanly without date, with zero action controls', async () => {
    const withDate = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 3,
            reasonCodes: ['active_scoring_pending'],
            blockingReferences: [
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_pend_1',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_1',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_pend_1',
              },
            ],
          },
          displayByReference: [
            {
              assessmentOpportunityId: 'opp_pend_1',
              title: 'Explain what randomisation protects a trial against',
              startedLabel: 'Tuesday',
            },
          ],
        },
      },
    })

    expect(withDate.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Your answer from Tuesday is saved')
    expect(withDate.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'It’s from “Explain what randomisation protects a trial against”. Its result isn’t in yet. Once it is, accept your map again.',
    )
    expect(withDate.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    expect(withDate.get('[data-testid="learn-replacement-recovery-lock-line"]').text()).toContain('Can’t accept yet: waiting on a result')
    expect(withDate.html()).toContain('text-[var(--learn-attention)]')
    expect(withDate.html()).toContain('motion-reduce:animate-none')
    assertLearnerSafeText(withDate.text())
    withDate.unmount()

    const withoutDate = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 3,
          reasonCodes: ['active_sealed_submission'],
          blockingReferences: [
            {
              kind: 'protected_work',
              linkId: 'link_sealed_1',
              workKind: 'sealed_submission',
              submissionId: 'sub_pend_2',
            },
          ],
        },
      },
    })
    expect(withoutDate.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Your answer is saved')
    expect(withoutDate.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'Its result isn’t in yet. Once it is, accept your map again.',
    )
    expect(withoutDate.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    assertLearnerSafeText(withoutDate.text())
    withoutDate.unmount()
  })

  it('renders State 16 (retryable failure), fires onRetry for same saved answer, and adapts copy honestly offline', async () => {
    const onRetry = vi.fn()
    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 6,
            reasonCodes: ['active_retryable_scoring_failure'],
            blockingReferences: [
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_slow_1',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_1',
                phase: 'retryable_failure',
                purposeKind: 'independent_application',
                submissionId: 'sub_slow_1',
              },
            ],
          },
          displayByReference: [
            {
              assessmentOpportunityId: 'opp_slow_1',
              startedLabel: 'Tuesday',
            },
          ],
        },
        onRetry,
      },
    })

    expect(wrapper.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('The result is taking longer than usual')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'Your answer from Tuesday is saved. Try again to fetch its result.',
    )

    const retryBtn = wrapper.get('[data-testid="learn-replacement-recovery-action-retry"]')
    expect(retryBtn.attributes('disabled')).toBeUndefined()
    await retryBtn.trigger('click')
    await flushPromises()

    expect(onRetry).toHaveBeenCalledTimes(1)
    const detail = onRetry.mock.calls[0]?.[0] as RevisionReplacementActionDetail
    expect(detail.assessmentOpportunityId).toBe('opp_slow_1')
    expect(detail.submissionId).toBe('sub_slow_1')

    // Go offline: Learn Standard #18 honest copy + disabled control with aria-describedby
    isOnline.value = false
    await nextTick()
    const offlineNotice = wrapper.get('[data-testid="learn-replacement-recovery-offline"]')
    expect(offlineNotice.text()).toContain('You’re offline.')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'Your answer from Tuesday is saved. Reconnect to check for its result.',
    )
    expect(retryBtn.attributes('disabled')).toBeDefined()
    expect(retryBtn.attributes('aria-describedby')).toBe(offlineNotice.attributes('id'))

    assertLearnerSafeText(wrapper.text())
    assertNoDestructiveControls(wrapper)
    wrapper.unmount()
  })

  it('renders State 17 (unconfirmed outcome) with no learner action, no guess, and optional server recheck time', async () => {
    const defaultTomorrow = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 8,
          reasonCodes: ['active_ambiguous_scoring_outcome'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_amb_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'reconciliation_required',
              purposeKind: 'independent_application',
              submissionId: 'sub_amb_1',
            },
          ],
        },
      },
    })

    expect(defaultTomorrow.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Budds couldn’t confirm your result')
    expect(defaultTomorrow.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'Your answer is saved and Budds won’t guess. Your current map stays in use until it’s settled. You don’t need to do anything.',
    )
    expect(defaultTomorrow.get('[data-testid="learn-replacement-recovery-followup"]').text()).toBe(
      'Look again tomorrow. Nothing is lost while you wait.',
    )
    expect(defaultTomorrow.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    expect(defaultTomorrow.find('[data-testid="learn-replacement-recovery-keep-studying"]').exists()).toBe(false)
    assertLearnerSafeText(defaultTomorrow.text())
    assertNoDestructiveControls(defaultTomorrow)
    defaultTomorrow.unmount()

    const withServerTime = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 8,
            reasonCodes: ['active_unresolved_provider_reservation'],
            blockingReferences: [
              {
                kind: 'scoring_job',
                scoringJobId: 'job_amb_2',
                jobType: 'mastery_scoring',
                status: 'blocked',
                submissionId: 'sub_amb_2',
              },
            ],
          },
          recheckLabel: 'after 6 pm',
        },
      },
    })
    expect(withServerTime.get('[data-testid="learn-replacement-recovery-followup"]').text()).toBe(
      'Look again after 6 pm. Nothing is lost while you wait.',
    )
    expect(withServerTime.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    withServerTime.unmount()
  })

  it('renders State 18 (booked check) with server date when supplied and omits date cleanly when absent', async () => {
    const withDate = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 10,
            reasonCodes: ['outstanding_retained_check'],
            blockingReferences: [
              {
                kind: 'earned_obligation',
                obligationId: 'obl_rand_1',
                obligationKind: 'retained_check',
                status: 'materialized',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_rand',
              },
            ],
          },
          displayByReference: [
            {
              obligationId: 'obl_rand_1',
              topicLabel: 'randomisation',
              scheduledDateLabel: '31 December',
              scheduledDateShortLabel: '31 Dec',
            },
          ],
        },
      },
    })

    expect(withDate.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe(
      'A check on randomisation is booked for 31 December',
    )
    expect(withDate.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe(
      'It’s part of your current map, so your new map can start after it. Keep studying as planned until then.',
    )
    expect(withDate.get('[data-testid="learn-replacement-recovery-lock-line"]').text()).toContain(
      'Can’t accept yet: waiting until 31 Dec',
    )
    expect(withDate.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    assertLearnerSafeText(withDate.text())
    assertNoDestructiveControls(withDate)
    withDate.unmount()

    const withoutDate = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 10,
            reasonCodes: ['unmaterialized_measurement_day30'],
            blockingReferences: [
              {
                kind: 'earned_obligation',
                obligationId: 'obl_rand_2',
                obligationKind: 'measurement_day30',
                status: 'earned_unmaterialized',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_rand',
              },
            ],
          },
          displayByReference: [
            {
              obligationId: 'obl_rand_2',
              topicLabel: 'randomisation',
            },
          ],
        },
      },
    })

    expect(withoutDate.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe(
      'A check on randomisation is booked',
    )
    expect(withoutDate.get('[data-testid="learn-replacement-recovery-heading"]').text()).not.toContain('for')
    expect(withoutDate.get('[data-testid="learn-replacement-recovery-lock-line"]').text()).toContain(
      'Can’t accept yet: waiting on a booked check',
    )
    assertLearnerSafeText(withoutDate.text())
    assertNoDestructiveControls(withoutDate)
    withoutDate.unmount()
  })

  it('transitions from deferred to State 19 (ready), re-enables filled Accept button, and asks server afresh without queueing', async () => {
    const onAccept = vi.fn()
    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: buildOpenSessionDecision(),
        onAccept,
      },
    })

    expect(wrapper.get('[data-testid="learn-replacement-recovery-accept"]').attributes('disabled')).toBeDefined()

    await wrapper.setProps({
      payload: {
        status: 'allowed',
        policyVersion: 'learn-v2.revision-replacement.v1',
        learningVoidId: 'void_epi_301',
        replacementKind: 'blueprint_replacement',
        guardRevision: 8,
        reasonCodes: [],
        blockingReferences: [],
      },
    })
    await nextTick()

    expect(wrapper.get('[data-testid="learn-replacement-recovery-eyebrow"]').text()).toBe('Ready')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Nothing is holding your new map now')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe('Accept it to start using it.')
    expect(wrapper.html()).toContain('text-green-700')
    expect(wrapper.find('[data-testid="learn-replacement-recovery-lock-line"]').exists()).toBe(false)

    const acceptBtn = wrapper.get('[data-testid="learn-replacement-recovery-accept"]')
    expect(acceptBtn.attributes('disabled')).toBeUndefined()
    expect(acceptBtn.attributes('class')).toContain('bg-primary')
    expect(acceptBtn.attributes('class')).toContain('text-primary-foreground')

    await acceptBtn.trigger('click')
    await flushPromises()
    expect(onAccept).toHaveBeenCalledTimes(1)
    expect((onAccept.mock.calls[0]?.[0] as RevisionReplacementActionDetail).guardRevision).toBe(8)
    wrapper.unmount()
  })

  it('renders conflict (stale guard revision), read error, and rejected action error cleanly without losing draft state', async () => {
    const onReload = vi.fn()
    const conflict = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'plan_reflow',
          guardRevision: 4,
          reasonCodes: ['stale_guard_revision'],
          blockingReferences: [],
        },
        onReload,
      },
    })

    expect(conflict.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Your plan changed while this page was open')
    expect(conflict.get('[data-testid="learn-replacement-recovery-body"]').text()).toBe('Reload to see what’s next.')
    await conflict.get('[data-testid="learn-replacement-recovery-action-reload"]').trigger('click')
    await flushPromises()
    expect(onReload).toHaveBeenCalledTimes(1)
    assertLearnerSafeText(conflict.text())
    conflict.unmount()

    const failingRetry = vi.fn().mockRejectedValueOnce(new Error('network_timeout_500'))
    const errored = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        payload: { status: 'error', replacementKind: 'blueprint_replacement' },
        onRetry: failingRetry,
      },
    })

    expect(errored.get('[data-testid="learn-replacement-recovery-card"]').attributes('role')).toBe('alert')
    expect(errored.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Couldn’t check what’s holding your new map')
    await errored.get('[data-testid="learn-replacement-recovery-action-retry"]').trigger('click')
    await flushPromises()
    expect(failingRetry).toHaveBeenCalledTimes(1)
    const alert = errored.get('[data-testid="learn-replacement-recovery-action-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toBe('Couldn’t check right now. Your saved work is safe. Try again.')
    expect(alert.text()).not.toContain('network_timeout_500')
    assertLearnerSafeText(errored.text())
    errored.unmount()
  })

  it('prevents duplicate concurrent action calls while in flight, supports plan_reflow copy, and shows offline notice inside See all dialog', async () => {
    let resolveResume!: () => void
    const onResume = vi.fn(() => new Promise<void>((resolve) => {
      resolveResume = resolve
    }))

    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      attachTo: document.body,
      props: {
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'plan_reflow',
            guardRevision: 15,
            reasonCodes: ['active_in_progress_session', 'active_scoring_pending'],
            blockingReferences: [
              { kind: 'live_session', studySessionId: 'sess_plan_1', studyPlanRevisionId: 'plan_5', status: 'in_progress' },
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_plan_2',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_2',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_plan_2',
              },
            ],
          },
          displayByReference: [
            { studySessionId: 'sess_plan_1', title: 'Compare trial allocation methods', startedLabel: 'Thursday' },
            { assessmentOpportunityId: 'opp_plan_2', title: 'Evaluate attrition bias', startedLabel: 'Friday' },
          ],
        },
        onResume,
      },
    })

    expect(wrapper.get('[data-testid="learn-replacement-recovery-eyebrow"]').text()).toBe('Your new plan isn’t in use yet · 1 of 2')
    expect(wrapper.get('[data-testid="learn-replacement-recovery-accept"]').text()).toBe('Accept study plan')

    const resumeBtn = wrapper.get('[data-testid="learn-replacement-recovery-action-resume"]')
    await resumeBtn.trigger('click')
    await resumeBtn.trigger('click')
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(resumeBtn.attributes('disabled')).toBeDefined()
    expect(resumeBtn.text()).toContain('Opening…')

    resolveResume()
    await flushPromises()
    expect(resumeBtn.attributes('disabled')).toBeUndefined()

    // Open See all and switch offline: dialog shows offline status and disables row actions
    await wrapper.get('[data-testid="learn-replacement-recovery-see-all"]').trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="learn-replacement-recovery-dialog-title"]').text()).toBe('What’s holding your new plan')

    isOnline.value = false
    await nextTick()
    const dialogOffline = wrapper.get('[data-testid="learn-replacement-recovery-dialog-offline"]')
    expect(dialogOffline.text()).toContain('You’re offline.')
    const rowAction = wrapper.get('[data-testid="learn-replacement-recovery-item-action-0"]')
    expect(rowAction.attributes('disabled')).toBeDefined()
    expect(rowAction.attributes('aria-describedby')).toBe(dialogOffline.attributes('id'))

    assertLearnerSafeText(wrapper.text())
    assertNoDestructiveControls(wrapper)
    wrapper.unmount()
  })

  it('isolates foreign blocker entity identity and host revisions in multi-blocker callbacks (P1-1)', async () => {
    const onResume = vi.fn()
    const onRetry = vi.fn()

    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      attachTo: document.body,
      props: {
        host: 'today',
        studySessionId: 'host_sess_99',
        sessionRevision: 11,
        contentRevision: 6,
        assessmentOpportunityId: 'host_opp_99',
        submissionId: 'host_sub_99',
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 20,
          reasonCodes: ['active_in_progress_session', 'active_retryable_scoring_failure'],
          blockingReferences: [
            { kind: 'live_session', studySessionId: 'foreign_sess_1', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'foreign_opp_2',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_2',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'foreign_sub_2',
            },
            { kind: 'live_session', studySessionId: 'host_sess_99', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
          ],
        },
        onResume,
        onRetry,
      },
    })

    // Lead blocker is foreign_sess_1 -> must NOT inherit host opp/sub or host sessionRevision/contentRevision
    await wrapper.get('[data-testid="learn-replacement-recovery-action-resume"]').trigger('click')
    await flushPromises()
    expect(onResume).toHaveBeenCalledTimes(1)
    const foreignSessionDetail = onResume.mock.calls[0]?.[0] as RevisionReplacementActionDetail
    expect(foreignSessionDetail.studySessionId).toBe('foreign_sess_1')
    expect(foreignSessionDetail.assessmentOpportunityId).toBeNull()
    expect(foreignSessionDetail.submissionId).toBeNull()
    expect(foreignSessionDetail.sessionRevision).toBeNull()
    expect(foreignSessionDetail.contentRevision).toBeNull()

    // Open See all -> test foreign retryable opportunity and matching host session
    await wrapper.get('[data-testid="learn-replacement-recovery-see-all"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="learn-replacement-recovery-item-action-1"]').trigger('click')
    await flushPromises()
    expect(onRetry).toHaveBeenCalledTimes(1)
    const foreignRetryDetail = onRetry.mock.calls[0]?.[0] as RevisionReplacementActionDetail
    expect(foreignRetryDetail.studySessionId).toBeNull()
    expect(foreignRetryDetail.assessmentOpportunityId).toBe('foreign_opp_2')
    expect(foreignRetryDetail.submissionId).toBe('foreign_sub_2')
    expect(foreignRetryDetail.sessionRevision).toBeNull()
    expect(foreignRetryDetail.contentRevision).toBeNull()

    await wrapper.get('[data-testid="learn-replacement-recovery-see-all"]').trigger('click')
    await nextTick()
    await wrapper.get('[data-testid="learn-replacement-recovery-item-action-2"]').trigger('click')
    await flushPromises()
    expect(onResume).toHaveBeenCalledTimes(2)
    const hostSessionDetail = onResume.mock.calls[1]?.[0] as RevisionReplacementActionDetail
    expect(hostSessionDetail.studySessionId).toBe('host_sess_99')
    expect(hostSessionDetail.sessionRevision).toBe(11)
    expect(hostSessionDetail.contentRevision).toBe(6)
    expect(hostSessionDetail.assessmentOpportunityId).toBeNull()
    expect(hostSessionDetail.submissionId).toBeNull()

    wrapper.unmount()
  })

  it('suppresses false offline "try again" banner in non-actionable draft-bar states and shows it when ready (P1-3)', async () => {
    isOnline.value = false

    for (const payload of [
      {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_scoring_pending'],
        blockingReferences: [{ kind: 'scoring_job', scoringJobId: 'job_p1', jobType: 'mastery_scoring', status: 'running' }],
      },
      {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_ambiguous_scoring_outcome'],
        blockingReferences: [{ kind: 'scoring_job', scoringJobId: 'job_u1', jobType: 'mastery_scoring', status: 'blocked' }],
      },
      {
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['outstanding_retained_check'],
        blockingReferences: [{ kind: 'earned_obligation', obligationId: 'obl_b1', obligationKind: 'retained_check', status: 'materialized', blueprintRevisionId: 'bp_1', objectiveId: 'obj_1' }],
      },
    ]) {
      const wrapper = await mountSuspended(RevisionReplacementRecovery, {
        props: { showDraftBar: true, payload },
      })
      expect(wrapper.find('[data-testid="learn-replacement-recovery-offline"]').exists()).toBe(false)
      const lockLineId = wrapper.get('[data-testid="learn-replacement-recovery-lock-line"]').attributes('id')
      expect(wrapper.get('[data-testid="learn-replacement-recovery-accept"]').attributes('aria-describedby')).toBe(lockLineId)
      wrapper.unmount()
    }

    const readyOffline = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: { status: 'allowed', replacementKind: 'blueprint_replacement', guardRevision: 12, reasonCodes: [], blockingReferences: [] },
      },
    })
    const offlineNotice = readyOffline.get('[data-testid="learn-replacement-recovery-offline"]')
    expect(offlineNotice.text()).toContain('You’re offline. Reconnect to accept your new map.')
    expect(readyOffline.get('[data-testid="learn-replacement-recovery-accept"]').attributes('aria-describedby')).toBe(offlineNotice.attributes('id'))
    readyOffline.unmount()
  })

  it('renders dialog row-action errors visibly inside See all, clears them offline, restores focus on settlement/retry, supports State 17 Keep studying, and respects headingTag (P1-4, P2-2, P3-1)', async () => {
    const onRetry = vi.fn().mockRejectedValueOnce(new Error('temporary_failure')).mockResolvedValueOnce(undefined)

    const wrapper = await mountSuspended(RevisionReplacementRecovery, {
      attachTo: document.body,
      props: {
        headingTag: 'h4',
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 9,
            reasonCodes: ['active_retryable_scoring_failure', 'active_scoring_pending'],
            blockingReferences: [
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_r1',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_1',
                phase: 'retryable_failure',
                purposeKind: 'independent_application',
                submissionId: 'sub_r1',
              },
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_p2',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_2',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_p2',
              },
            ],
          },
          displayByReference: [
            { assessmentOpportunityId: 'opp_r1', title: 'Retryable topic', startedLabel: 'Tuesday' },
            { assessmentOpportunityId: 'opp_p2', title: 'Pending topic', startedLabel: 'Wednesday' },
          ],
        },
        onRetry,
      },
    })

    // P3-1: headingTag applies to both card heading and dialog heading
    expect(wrapper.get('[data-testid="learn-replacement-recovery-heading"]').element.tagName).toBe('H4')

    const seeAllBtn = wrapper.get('[data-testid="learn-replacement-recovery-see-all"]')
    await seeAllBtn.trigger('click')
    await nextTick()
    expect(wrapper.get('[data-testid="learn-replacement-recovery-dialog-title"]').element.tagName).toBe('H4')

    // P1-4: Row action rejection renders error alert inside dialog (not hidden behind backdrop)
    const rowRetryBtn = wrapper.get('[data-testid="learn-replacement-recovery-item-action-0"]')
    await rowRetryBtn.trigger('click')
    await flushPromises()
    const dialogErr = wrapper.get('[data-testid="learn-replacement-recovery-dialog-action-error"]')
    expect(dialogErr.attributes('role')).toBe('alert')
    expect(dialogErr.text()).toBe('Couldn’t check right now. Your saved work is safe. Try again.')
    expect(rowRetryBtn.attributes('aria-describedby')).toBe(dialogErr.attributes('id'))
    expect(wrapper.find('[data-testid="learn-replacement-recovery-action-error"]').exists()).toBe(false)

    // P1-4: Going offline clears/suppresses the "Try again." error banner (Learn Standard #18)
    isOnline.value = false
    await nextTick()
    expect(wrapper.find('[data-testid="learn-replacement-recovery-dialog-action-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-replacement-recovery-dialog-offline"]').exists()).toBe(true)

    // Back online -> second retry succeeds in-place -> closes dialog and restores focus to See all trigger (P2-2)
    isOnline.value = true
    await nextTick()
    ;(rowRetryBtn.element as HTMLElement).focus()
    await rowRetryBtn.trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="learn-replacement-recovery-dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(seeAllBtn.element)

    // P2-2: Open See all again, then payload settles to allowed (See all trigger unmounts) -> focus falls back to card section, not body
    await seeAllBtn.trigger('click')
    await nextTick()
    await wrapper.setProps({
      payload: { status: 'allowed', replacementKind: 'blueprint_replacement', guardRevision: 10, reasonCodes: [], blockingReferences: [] },
    })
    await nextTick()
    await nextTick()
    expect(wrapper.find('[data-testid="learn-replacement-recovery-dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="learn-replacement-recovery-card"]').element)
    wrapper.unmount()

    // P2-2: State 17 (unconfirmed outcome) renders host-supplied Keep studying link (approved.html:897, 921)
    const state17WithKeepStudying = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        keepStudyingHref: '/app/learn/today',
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          reasonCodes: ['active_ambiguous_scoring_outcome'],
          blockingReferences: [{ kind: 'scoring_job', scoringJobId: 'job_amb_ks', jobType: 'mastery_scoring', status: 'blocked' }],
        },
      },
    })
    const keepStudying = state17WithKeepStudying.get('[data-testid="learn-replacement-recovery-keep-studying"]')
    expect(keepStudying.attributes('href')).toBe('/app/learn/today')
    expect(keepStudying.text()).toBe('Keep studying')
    expect(state17WithKeepStudying.find('[data-testid^="learn-replacement-recovery-action-"]').exists()).toBe(false)
    state17WithKeepStudying.unmount()
  })

  it('scopes action errors across dialog open/close, wires draft-bar Accept aria-describedby, rejects unsafe keepStudyingHref, and resets polite live announcements on repeated actions (Stage B P3-1, P3-2)', async () => {
    // P3-1: Unsafe keepStudyingHref renders no link in DOM
    const unsafeHrefWrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        keepStudyingHref: 'javascript:alert(1)',
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          reasonCodes: ['active_ambiguous_scoring_outcome'],
          blockingReferences: [{ kind: 'scoring_job', scoringJobId: 'job_unsafe', jobType: 'mastery_scoring', status: 'blocked' }],
        },
      },
    })
    expect(unsafeHrefWrapper.find('[data-testid="learn-replacement-recovery-keep-studying"]').exists()).toBe(false)
    unsafeHrefWrapper.unmount()

    // P3-2a: Opening/closing See all clears card/dialog action errors so they never migrate across surfaces
    const onRetry = vi.fn().mockRejectedValue(new Error('temporary_failure'))
    const scopedWrapper = await mountSuspended(RevisionReplacementRecovery, {
      attachTo: document.body,
      props: {
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            reasonCodes: ['active_retryable_scoring_failure', 'active_scoring_pending'],
            blockingReferences: [
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_scope_1',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_1',
                phase: 'retryable_failure',
                purposeKind: 'independent_application',
                submissionId: 'sub_scope_1',
              },
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_scope_2',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_2',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_scope_2',
              },
            ],
          },
        },
        onRetry,
      },
    })

    // Trigger card failure -> open See all -> dialog must NOT show leaked card error
    await scopedWrapper.get('[data-testid="learn-replacement-recovery-action-retry"]').trigger('click')
    await flushPromises()
    expect(scopedWrapper.find('[data-testid="learn-replacement-recovery-action-error"]').exists()).toBe(true)

    await scopedWrapper.get('[data-testid="learn-replacement-recovery-see-all"]').trigger('click')
    await nextTick()
    expect(scopedWrapper.find('[data-testid="learn-replacement-recovery-dialog-action-error"]').exists()).toBe(false)

    // Trigger dialog row failure -> close See all -> card must NOT show leaked dialog error
    await scopedWrapper.get('[data-testid="learn-replacement-recovery-item-action-0"]').trigger('click')
    await flushPromises()
    expect(scopedWrapper.find('[data-testid="learn-replacement-recovery-dialog-action-error"]').exists()).toBe(true)

    await scopedWrapper.get('[data-testid="learn-replacement-recovery-dialog-close"]').trigger('click')
    await nextTick()
    expect(scopedWrapper.find('[data-testid="learn-replacement-recovery-action-error"]').exists()).toBe(false)
    scopedWrapper.unmount()

    // P3-2b: Draft-bar Accept includes actionErrorId in aria-describedby when ready accept fails
    const onAcceptFail = vi.fn().mockRejectedValueOnce(new Error('accept_failed'))
    const draftAcceptWrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        showDraftBar: true,
        payload: {
          status: 'allowed',
          replacementKind: 'blueprint_replacement',
          guardRevision: 12,
          reasonCodes: [],
          blockingReferences: [],
        },
        onAccept: onAcceptFail,
      },
    })
    const draftAcceptBtn = draftAcceptWrapper.get('[data-testid="learn-replacement-recovery-accept"]')
    await draftAcceptBtn.trigger('click')
    await flushPromises()
    const cardAlert = draftAcceptWrapper.get('[data-testid="learn-replacement-recovery-action-error"]')
    expect(draftAcceptBtn.attributes('aria-describedby')).toBe(cardAlert.attributes('id'))
    draftAcceptWrapper.unmount()

    // P3-2c: Repeated identical actions reset and re-announce polite live region
    let rejectFirst!: (err: Error) => void
    let resolveSecond!: () => void
    const stagedRetry = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_, reject) => {
        rejectFirst = reject
      }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveSecond = resolve
      }))

    const liveWrapper = await mountSuspended(RevisionReplacementRecovery, {
      props: {
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          reasonCodes: ['active_retryable_scoring_failure'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_live_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'sub_live_1',
            },
          ],
        },
        onRetry: stagedRetry,
      },
    })

    const liveRegion = liveWrapper.get('[data-testid="learn-replacement-recovery-live"]')
    await liveWrapper.get('[data-testid="learn-replacement-recovery-action-retry"]').trigger('click')
    await nextTick()
    await nextTick()
    expect(liveRegion.text()).toBe('Checking status.')

    rejectFirst(new Error('retry_1_failed'))
    await flushPromises()
    await nextTick()
    expect(liveRegion.text()).toBe('')

    await liveWrapper.get('[data-testid="learn-replacement-recovery-action-retry"]').trigger('click')
    await nextTick()
    await nextTick()
    expect(liveRegion.text()).toBe('Checking status.')

    resolveSecond()
    await flushPromises()
    await nextTick()
    expect(liveRegion.text()).toBe('')
    liveWrapper.unmount()
  })
})

describe('D14 host seam integration with RevisionReplacementRecovery (Today & Canvas)', () => {
  let fixtures: ReturnType<typeof buildAllTeachingApiFixtures>

  beforeEach(() => {
    fixtures = buildAllTeachingApiFixtures()
    isOnline.value = true
    queryContent.value = null
    queryError.value = null
    refreshContentQuery.mockReset()
    sessionStorage.clear()
  })

  it('mounts cleanly through TodaySession replacementRecovery seam while preserving mounted session and inactive parity', async () => {
    const inactive = await mountSuspended(TodaySession, {
      props: {
        candidate: todayCandidate,
        teachingProjection: fixtures.today.beforeResponses,
      },
    })
    expect(inactive.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(inactive.find('[data-testid="learn-replacement-recovery"]').exists()).toBe(false)
    inactive.unmount()

    const wrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: todayCandidate,
        teachingProjection: fixtures.today.beforeResponses,
        replacementRecovery: {
          active: false,
          payload: buildMultiBlockerPayload(),
          component: RevisionReplacementRecovery,
        },
      },
    })

    // Type a learner draft in the mounted session player before activating the D17 seam
    const textarea = wrapper.get('textarea')
    await textarea.setValue('My in-progress retrieval draft')
    expect(wrapper.find('[data-testid="learn-replacement-recovery"]').exists()).toBe(false)

    // Activate D17 seam at runtime: recovery mounts above player without remounting or losing draft
    await wrapper.setProps({
      replacementRecovery: {
        active: true,
        payload: buildMultiBlockerPayload(),
        component: RevisionReplacementRecovery,
      },
    })
    await nextTick()

    expect(wrapper.get('[data-host-seam="replacement-recovery"]').find('[data-testid="learn-replacement-recovery"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-replacement-recovery-eyebrow"]').text()).toBe('Your new map isn’t in use yet · 1 of 2')
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('My in-progress retrieval draft')

    // Triggering Resume calls TodaySession's host onResume (which refreshes projection) without errors
    await wrapper.get('[data-testid="learn-replacement-recovery-action-resume"]').trigger('click')
    await flushPromises()
    expect(refreshContentQuery).toHaveBeenCalledTimes(1)
    assertLearnerSafeText(wrapper.get('[data-testid="learn-replacement-recovery"]').text())
    wrapper.unmount()
  })

  it('mounts cleanly through ReadySessionCanvas replacementRecovery seam while preserving Canvas player and inactive parity', async () => {
    const refreshProjection = vi.fn()

    const inactive = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: readyCanvas,
        teachingProjection: fixtures.canvas.beforeResponses,
        flowCommands: { refreshProjection },
      },
    })
    expect(inactive.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(inactive.find('[data-testid="learn-replacement-recovery"]').exists()).toBe(false)
    inactive.unmount()

    const wrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: readyCanvas,
        teachingProjection: fixtures.canvas.beforeResponses,
        flowCommands: { refreshProjection },
        replacementRecovery: {
          active: true,
          payload: buildMultiBlockerPayload(),
          component: RevisionReplacementRecovery,
        },
      },
    })

    expect(wrapper.get('[data-host-seam="replacement-recovery"]').find('[data-testid="learn-replacement-recovery"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="learn-replacement-recovery-heading"]').text()).toBe('Finish the session you started')

    await wrapper.get('[data-testid="learn-replacement-recovery-action-resume"]').trigger('click')
    await flushPromises()
    expect(refreshProjection).toHaveBeenCalledTimes(1)

    // Deactivating seam cleanly removes recovery while keeping Canvas player intact
    await wrapper.setProps({
      replacementRecovery: {
        active: false,
        payload: buildMultiBlockerPayload(),
        component: RevisionReplacementRecovery,
      },
    })
    await nextTick()
    expect(wrapper.find('[data-host-seam="replacement-recovery"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="learn-session-flow"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
