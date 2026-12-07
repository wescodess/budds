import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { getFunctionName } from 'convex/server'
import {
  LEARN_V2_PREREQUISITE_LIMITS,
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
} from '#shared/learn-v2-prerequisites'
import {
  parsePrerequisiteRecoveryModel,
  safePrerequisiteRecoveryHref,
  type PrerequisiteSkipAheadController,
} from '~/components/learn/prerequisite-recovery-model'
import { FIXTURE_IDS, buildAllTeachingApiFixtures } from '../../fixtures/learn-v2-teaching-contracts'

const isOnline = ref(true)

mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvexMutation', () => () => ({ mutate: vi.fn() }))
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn() }))
mockNuxtImport('useConvexQuery', () => (reference: unknown) => {
  const name = getFunctionName(reference as never) ?? ''
  return name.includes('getSessionContent')
    ? { data: ref(null), error: ref(null), refresh: vi.fn() }
    : { data: ref(null), error: ref(null), refresh: vi.fn() }
})

let PrerequisiteRecovery: typeof import('~/components/learn/PrerequisiteRecovery.vue')['default']
let TodaySession: typeof import('~/components/learn-v2/TodaySession.vue')['default']
let ReadySessionCanvas: typeof import('~/components/learn-adaptive/ReadySessionCanvas.vue')['default']

beforeAll(async () => {
  PrerequisiteRecovery = (await import('~/components/learn/PrerequisiteRecovery.vue')).default
  TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
  ReadySessionCanvas = (await import('~/components/learn-adaptive/ReadySessionCanvas.vue')).default
})

const makeBlockedD5Payload = (
  blockers: Array<{
    objectiveId: string
    state: 'unseen' | 'learning' | 'guided' | 'independent' | 'retained' | 'needs_review' | 'blocked' | 'provisionally_known'
    reason: 'state_insufficient' | 'proof_unavailable' | 'evidence_unavailable'
  }>,
) => ({
  status: 'blocked' as const,
  code: 'prerequisites_not_ready' as const,
  predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
  studySessionId: 'study_session_d16_1',
  blueprintRevisionId: 'blueprint_rev_d16_1',
  blockingPrerequisites: blockers,
  canRetryGeneration: false as const,
})

describe('prerequisite-recovery-model', () => {
  it('validates relative hrefs strictly and rejects unsafe or external schemes to null', () => {
    expect(safePrerequisiteRecoveryHref('/app/learn/void-1/session-2')).toBe('/app/learn/void-1/session-2')
    expect(safePrerequisiteRecoveryHref('/app/learn?tab=sources#section-1')).toBe('/app/learn?tab=sources#section-1')
    expect(safePrerequisiteRecoveryHref('javascript:alert(1)')).toBeNull()
    expect(safePrerequisiteRecoveryHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(safePrerequisiteRecoveryHref('https://evil.example/app/learn')).toBeNull()
    expect(safePrerequisiteRecoveryHref('//evil.example/app/learn')).toBeNull()
    expect(safePrerequisiteRecoveryHref('/\\evil.example/app/learn')).toBeNull()
    expect(safePrerequisiteRecoveryHref('/app/learn/../../etc/passwd')).toBeNull()
    expect(safePrerequisiteRecoveryHref('/app/learn/%2f..')).toBeNull()
    expect(safePrerequisiteRecoveryHref('/app/learn\nInjected')).toBeNull()
    expect(safePrerequisiteRecoveryHref('app/learn')).toBeNull()
    expect(safePrerequisiteRecoveryHref('')).toBeNull()
    expect(safePrerequisiteRecoveryHref(null)).toBeNull()
  })

  it('preserves exact server order, bounds blockers to D5 limit, and never leaks raw IDs or internal codes', () => {
    const serverOrder = [
      { objectiveId: 'obj_z_last_alpha', state: 'needs_review' as const, reason: 'state_insufficient' as const },
      { objectiveId: 'obj_a_first_alpha', state: 'learning' as const, reason: 'state_insufficient' as const },
      { objectiveId: 'obj_m_mid_alpha', state: 'independent' as const, reason: 'proof_unavailable' as const },
    ]
    const parsed = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: makeBlockedD5Payload(serverOrder),
      objectiveTitles: {
        obj_z_last_alpha: 'Explain what randomisation protects a trial against',
        obj_a_first_alpha: 'Explain relative and absolute risk',
        // Deliberately omit obj_m_mid_alpha title so we verify no raw objectiveId leaks.
      },
      studyTargets: {
        obj_z_last_alpha: '/app/learn/void-1/session-rand',
        obj_a_first_alpha: 'javascript:alert(1)',
      },
    })

    expect(parsed.kind).toBe('blocked')
    if (parsed.kind !== 'blocked') return
    expect(parsed.blockers.map(item => item.objectiveId)).toEqual([
      'obj_z_last_alpha',
      'obj_a_first_alpha',
      'obj_m_mid_alpha',
    ])
    expect(parsed.blockers[0]!.stateLabel).toBe('Slipped in your last check.')
    expect(parsed.blockers[0]!.studyHref).toBe('/app/learn/void-1/session-rand')
    expect(parsed.blockers[0]!.canStudy).toBe(true)
    expect(parsed.blockers[0]!.canCheck).toBe(false)
    expect(parsed.blockers[1]!.stateLabel).toBe('Not shown on your own yet.')
    expect(parsed.blockers[1]!.studyHref).toBeNull()
    expect(parsed.blockers[1]!.canStudy).toBe(false)
    expect(parsed.blockers[2]!.title).not.toContain('obj_m_mid_alpha')
    expect(parsed.blockers[2]!.title).toBe('Earlier topic 3')

    // Bounds check: overflow array is capped at D5 maximumAncestors
    const oversized = Array.from({ length: LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors + 5 }, (_, index) => ({
      objectiveId: `obj_${index}`,
      state: 'unseen' as const,
      reason: 'state_insufficient' as const,
    }))
    const bounded = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'prerequisites_not_ready',
        blockingPrerequisites: oversized,
      },
    })
    expect(bounded.kind).toBe('blocked')
    if (bounded.kind === 'blocked') {
      expect(bounded.blockers).toHaveLength(LEARN_V2_PREREQUISITE_LIMITS.maximumAncestors)
    }
  })

  it('keeps already-admitted pinned work resumable even if blockers are present', () => {
    const parsed = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        alreadyAdmitted: true,
        sessionTitle: 'Interpret a hazard ratio',
        resumeHref: '/app/learn/void-1/session-active',
        admission: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
        ]),
      },
    })
    expect(parsed.kind).toBe('already_admitted')
    if (parsed.kind === 'already_admitted') {
      expect(parsed.resumeHref).toBe('/app/learn/void-1/session-active')
      expect(parsed.canResume).toBe(true)
    }
  })

  it('maps D5 admission block codes to stale_conflict, source_loss, and read_error fail-closed states', () => {
    const stale = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'stale_brief_input',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        staleReasonCodes: ['source_dependency_changed'],
        canRetryGeneration: false,
      },
    })
    expect(stale.kind).toBe('stale_conflict')

    const sourceLoss = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'admission_authority_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        authorityReasonCodes: ['own_evidence_unavailable'],
        canRetryGeneration: false,
      },
    })
    expect(sourceLoss.kind).toBe('source_loss')

    const graphInvalid = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'prerequisite_graph_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        graphReasonCodes: ['cycle_detected'],
        canRetryGeneration: false,
      },
    })
    expect(graphInvalid.kind).toBe('read_error')
  })

  it('unwraps live learnV2Journey, learnAdaptiveCanvas, and ConvexError envelopes without failing open to ready (P0-1)', () => {
    const blockedD5 = makeBlockedD5Payload([
      { objectiveId: 'obj_ci', state: 'needs_review', reason: 'state_insufficient' },
    ])

    // Live convex/learnV2Journey.ts shape: { status: 'ready', ..., readiness: readinessBlock }
    const liveJourneyBlocked = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'ready',
        studySessionId: 'study_session_d16_1',
        sessionRevision: 3,
        objective: { title: 'Interpret a hazard ratio', estimatedMinutes: 25 },
        readiness: blockedD5,
      },
      objectiveTitles: { obj_ci: 'Read a confidence interval' },
    })
    expect(liveJourneyBlocked.kind).toBe('blocked')
    if (liveJourneyBlocked.kind === 'blocked') {
      expect(liveJourneyBlocked.lead.title).toBe('Read a confidence interval')
      expect(liveJourneyBlocked.header.sessionTitle).toBe('Interpret a hazard ratio')
    }

    // Live learnV2Journey shape with status: 'ready' and NO D5 ready proof must fail closed, never open to ready
    const looseReadyWithoutProof = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'ready',
        studySessionId: 'study_session_d16_1',
        sessionRevision: 3,
        objective: { title: 'Interpret a hazard ratio', estimatedMinutes: 25 },
      },
    })
    expect(looseReadyWithoutProof.kind).toBe('read_error')

    // Live convex/learnAdaptiveCanvas.ts shape: { status: 'blocked', ..., readiness: readinessBlock }
    const liveCanvasBlocked = parsePrerequisiteRecoveryModel({
      host: 'canvas',
      payload: {
        status: 'blocked',
        ownerId: 'owner_1',
        thread: { outcome: 'Interpret a hazard ratio' },
        readiness: blockedD5,
      },
      objectiveTitles: { obj_ci: 'Read a confidence interval' },
    })
    expect(liveCanvasBlocked.kind).toBe('blocked')

    // ConvexError-shaped payload carrying D5 block under .data
    const convexErr = Object.assign(new Error('Admission blocked'), { data: blockedD5 })
    const fromConvexError = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: convexErr,
      objectiveTitles: { obj_ci: 'Read a confidence interval' },
    })
    expect(fromConvexError.kind).toBe('blocked')

    // Valid D5 ready schema payload resolves to ready
    const validReady = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'ready',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_d16_1',
        blueprintRevisionId: 'blueprint_rev_d16_1',
        primaryObjectiveId: 'obj_primary',
        ancestorObjectiveIds: [],
        observedAncestors: [],
        sourceSnapshotIds: [],
      },
    })
    expect(validReady.kind).toBe('ready')
  })

  it('routes live Convex spread admission_authority_invalid and evidence_unavailable envelopes to source_loss / stale_conflict (P1-2)', () => {
    const spreadSourceLoss = parsePrerequisiteRecoveryModel({
      host: 'canvas',
      payload: {
        kind: 'blocked',
        status: 'blocked',
        code: 'admission_authority_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        authorityReasonCodes: ['own_evidence_unavailable'],
        canRetryGeneration: false,
      },
      reviewSourcesHref: '/app/learn/void-1/sources',
    })
    expect(spreadSourceLoss.kind).toBe('source_loss')

    const spreadFolderUnavailable = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'admission_authority_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        authorityReasonCodes: ['folder_unavailable'],
        canRetryGeneration: false,
        reason: 'admission_authority_invalid',
        sessionId: 'study_session_1',
        sessionRevision: 2,
        nextScheduledAt: 1_800_000_000_000,
      },
    })
    expect(spreadFolderUnavailable.kind).toBe('source_loss')

    const spreadStaleAuthority = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'admission_authority_invalid',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        studySessionId: 'study_session_1',
        blueprintRevisionId: 'blueprint_rev_1',
        blockingPrerequisites: [],
        authorityReasonCodes: ['blueprint_inactive'],
        canRetryGeneration: false,
        reason: 'admission_authority_invalid',
        sessionId: 'study_session_1',
        sessionRevision: 2,
      },
    })
    expect(spreadStaleAuthority.kind).toBe('stale_conflict')

    const contentEvidenceUnavailable = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        reason: 'content_evidence_unavailable',
        sessionId: 'study_session_1',
        sessionRevision: 2,
        canRetryGeneration: false,
      },
    })
    expect(contentEvidenceUnavailable.kind).toBe('source_loss')

    const codeEvidenceUnavailable = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: {
        status: 'blocked',
        code: 'evidence_unavailable',
      },
    })
    expect(codeEvidenceUnavailable.kind).toBe('source_loss')
  })

  it('ignores prototype keys in metadata maps and deduplicates blockingPrerequisites in server order (P2-8)', () => {
    const parsed = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: makeBlockedD5Payload([
        { objectiveId: 'toString', state: 'needs_review', reason: 'state_insufficient' },
        { objectiveId: 'constructor', state: 'learning', reason: 'state_insufficient' },
        { objectiveId: 'toString', state: 'unseen', reason: 'state_insufficient' },
      ]),
      objectiveTitles: {},
      studyTargets: {},
    })
    expect(parsed.kind).toBe('blocked')
    if (parsed.kind !== 'blocked') return
    expect(parsed.blockers.map(b => b.objectiveId)).toEqual(['toString', 'constructor'])
    expect(parsed.blockers[0]!.title).toBe('Earlier topic 1')
    expect(parsed.blockers[0]!.studyHref).toBeNull()
    expect(parsed.blockers[1]!.title).toBe('Earlier topic 2')
    expect(parsed.blockers[1]!.studyHref).toBeNull()
  })
})

describe('PrerequisiteRecovery.vue', () => {
  beforeEach(() => {
    isOnline.value = true
    vi.useRealTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('fails closed when no authorized skip-ahead controller or study target is provided', async () => {
    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        sessionTitle: 'Interpret a hazard ratio and its confidence interval',
        voidTitle: 'Read and interpret clinical trial results',
        estimatedMinutes: 25,
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_ci_99', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_ci_99: 'Read a confidence interval' },
        studyTargets: { obj_ci_99: 'https://evil.example/session' },
      },
      attachTo: document.body,
    })

    expect(wrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review')
    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Read a confidence interval')
    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-reason"]').text()).toBe(
      'Today’s session builds on this, and it slipped in your last check.',
    )
    expect(wrapper.find('[data-testid="prerequisite-recovery-study-lead"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="prerequisite-recovery-check-lead"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('obj_ci_99')
    expect(wrapper.text()).not.toContain('state_insufficient')
    expect(wrapper.text()).not.toContain('needs_review')
    expect(wrapper.text()).not.toContain('prerequisites_not_ready')
    wrapper.unmount()
  })

  it('renders multi-blocker count, See all dialog in exact server order, scoped errors, and focus restoration', async () => {
    const onStudy = vi.fn().mockRejectedValueOnce(new Error('network'))
    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        sessionTitle: 'Interpret a hazard ratio and its confidence interval',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_rand', state: 'needs_review', reason: 'state_insufficient' },
          { objectiveId: 'obj_risk', state: 'learning', reason: 'state_insufficient' },
          { objectiveId: 'obj_ci', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: {
          obj_rand: 'Explain what randomisation protects a trial against',
          obj_risk: 'Explain relative and absolute risk',
          obj_ci: 'Read a confidence interval',
        },
        throughTitles: {
          obj_rand: 'relative and absolute risk',
        },
        onStudyPrerequisite: onStudy,
      },
      attachTo: document.body,
    })

    expect(wrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review · 1 of 3')
    expect(wrapper.get('[data-testid="prerequisite-recovery-see-all-row"]').text()).toContain(
      'Start with this one. You can do the other 2 in any order.',
    )

    const seeAllButton = wrapper.get('[data-testid="prerequisite-recovery-see-all"]')
    ;(seeAllButton.element as HTMLButtonElement).focus()
    await seeAllButton.trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-see-all-dialog"]').attributes('role')).toBe('dialog')
    expect(wrapper.get('[data-testid="prerequisite-see-all-item-0"]').text()).toContain('Up next. Slipped in your last check.')
    expect(wrapper.get('[data-testid="prerequisite-see-all-item-1"]').text()).toContain('Explain relative and absolute risk')
    expect(wrapper.get('[data-testid="prerequisite-see-all-item-2"]').text()).toContain('Read a confidence interval')

    // Trigger failing row action inside dialog: error must stay scoped inside dialog and never bleed onto card
    const rowStudy = wrapper.get('[data-testid="prerequisite-see-all-study-1"]')
    ;(rowStudy.element as HTMLButtonElement).focus()
    await rowStudy.trigger('click')
    await flushPromises()

    expect(onStudy).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="prerequisite-see-all-error"]').attributes('role')).toBe('alert')
    expect(wrapper.find('[data-testid="prerequisite-recovery-card-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-see-all-dialog"]').element.contains(document.activeElement)).toBe(true)

    // Close dialog via Done: dialog error clears and focus restores to See all trigger
    await wrapper.get('[data-testid="prerequisite-see-all-done"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="prerequisite-see-all-dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="prerequisite-recovery-card-error"]').exists()).toBe(false)
    expect(document.activeElement).toBe(seeAllButton.element)

    // Re-open dialog: previous error stays cleared
    await seeAllButton.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="prerequisite-see-all-error"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('offers ONLY Review sources on evidence_unavailable and never offers a check', async () => {
    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: vi.fn(),
      submitCheck: vi.fn(),
    }
    const onReviewSources = vi.fn()
    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_ci', state: 'independent', reason: 'evidence_unavailable' },
        ]),
        objectiveTitles: { obj_ci: 'Read a confidence interval' },
        skipAheadCheck: controller,
        onReviewSources,
      },
      attachTo: document.body,
    })

    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-reason"]').text()).toContain('removed from your Void')
    expect(wrapper.get('[data-testid="prerequisite-recovery-review-sources"]').text()).toContain('Review sources')
    expect(wrapper.find('[data-testid="prerequisite-recovery-check-lead"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="prerequisite-recovery-study-lead"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-lock-line"]').text()).toBe(
      'Today’s session opens once this has a source again.',
    )

    await wrapper.get('[data-testid="prerequisite-recovery-review-sources"]').trigger('click')
    await flushPromises()
    expect(onReviewSources).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('runs the full authorized skip-ahead check flow including pending, retryable, unconfirmed, pass-to-next, pass-to-ready, and fail states', async () => {
    const loadQuestion = vi.fn().mockImplementation((objectiveId: string) => ({
      objectiveId,
      checkId: `chk_${objectiveId}`,
      prompt: `Explain ${objectiveId === 'obj_1' ? 'randomisation' : 'confidence intervals'} in your own words.`,
    }))
    const submitCheck = vi.fn()
      // 1st submit on obj_1 -> retryable failure
      .mockResolvedValueOnce({
        status: 'retryable_failure',
        submissionId: 'sub_1',
        savedWhenLabel: 'Tuesday',
      })
      // 2nd submit on obj_2 -> failed ("Not yet")
      .mockResolvedValueOnce({
        status: 'failed',
        submissionId: 'sub_2',
        feedback: 'The interval gives a range of likely effects, not certainty.',
        sourceLine: 'Source 1 · Trial statistics primer',
      })
    const retryResult = vi.fn()
      // Retry saved sub_1 -> passed with remaining blocker obj_2
      .mockResolvedValueOnce({
        status: 'passed',
        submissionId: 'sub_1',
        nextBlock: makeBlockedD5Payload([
          { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
        ]),
      })

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion,
      submitCheck,
      retryResult,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        sessionTitle: 'Interpret a hazard ratio and its confidence interval',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
          { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
        ]),
        objectiveTitles: {
          obj_1: 'Randomisation',
          obj_2: 'Read a confidence interval',
        },
        studyTargets: {
          obj_1: '/app/learn/void-1/rand',
          obj_2: '/app/learn/void-1/ci',
        },
        skipAheadCheck: controller,
      },
      attachTo: document.body,
    })

    // Start check on obj_1
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-check-card"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="prerequisite-check-answer"]').classes()).toContain('field-sizing-content')
    expect(wrapper.text()).toContain('How sure are you of this answer?')
    expect(wrapper.text()).toContain('1 · Not sure')
    expect(wrapper.text()).toContain('5 · Very sure')

    // Blank submission validates locally and does not call submitCheck
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    expect(wrapper.get('[data-testid="prerequisite-check-validation-error"]').text()).toContain('Write your answer')
    expect(submitCheck).not.toHaveBeenCalled()

    // Answer without confidence validates locally
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Randomisation balances known and unknown confounders.')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    expect(wrapper.get('[data-testid="prerequisite-check-validation-error"]').text()).toContain('Choose how sure')
    expect(submitCheck).not.toHaveBeenCalled()

    // Select confidence 4 and submit -> retryable failure
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    expect(submitCheck).toHaveBeenCalledTimes(1)
    expect(submitCheck.mock.calls[0]![0]).toMatchObject({
      objectiveId: 'obj_1',
      checkId: 'chk_obj_1',
      confidence: 4,
    })
    // Never emits skip/bypass booleans
    expect('skip' in submitCheck.mock.calls[0]![0]).toBe(false)
    expect('bypass' in submitCheck.mock.calls[0]![0]).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-check-retryable"]').text()).toContain('The result is taking longer than usual')

    // Retry saved result -> passes obj_1 and moves automatically to obj_2 (State 7)
    await wrapper.get('[data-testid="prerequisite-check-retry-result"]').trigger('click')
    await flushPromises()
    expect(retryResult).toHaveBeenCalledWith({ objectiveId: 'obj_1', submissionId: 'sub_1' })
    expect(wrapper.get('[data-testid="prerequisite-recovery-passed-banner"]').text()).toContain('Randomisation held in today’s check.')
    expect(wrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review · 2 of 2')
    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Read a confidence interval')

    // Check obj_2 -> fails ("Not yet", State 8)
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('It works for 82% of patients.')
    await wrapper.get('[data-testid="prerequisite-check-confidence-2"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-check-failed"]').text()).toContain('Not yet')
    expect(wrapper.get('[data-testid="prerequisite-check-failed"]').text()).toContain('range of likely effects')
    expect(wrapper.get('[data-testid="prerequisite-recovery-study-lead"]').attributes('href')).toBe('/app/learn/void-1/ci')
    expect(wrapper.find('[data-testid="prerequisite-recovery-check-lead"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('handles pending, unconfirmed, and passed-ready check outcomes without client-inferred readiness', async () => {
    const onStartSession = vi.fn()
    const submitCheck = vi.fn()
      .mockResolvedValueOnce({ status: 'pending', submissionId: 'sub_p', savedWhenLabel: 'Monday' })
    const retryResult = vi.fn()
      .mockResolvedValueOnce({ status: 'unconfirmed', submissionId: 'sub_p', recheckAtLabel: 'Friday at 9:00' })
    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: 'chk_1', prompt: 'Explain the interval.' }),
      submitCheck,
      retryResult,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'canvas',
        payload: makeBlockedD5Payload([{ objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' }]),
        objectiveTitles: { obj_1: 'Read a confidence interval' },
        skipAheadCheck: controller,
        onStartSession,
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Range of plausible effects.')
    await wrapper.get('[data-testid="prerequisite-check-confidence-5"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-check-pending"]').text()).toContain('Your answer from Monday is saved')
    expect(wrapper.get('[data-testid="prerequisite-check-pending"]').text()).toContain('Its result isn’t in yet.')

    await wrapper.get('[data-testid="prerequisite-check-retry-result"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-check-unconfirmed"]').text()).toContain('Budds couldn’t confirm your result')
    expect(wrapper.get('[data-testid="prerequisite-check-unconfirmed"]').text()).toContain('Look again Friday at 9:00.')
    expect(wrapper.find('[data-testid="prerequisite-check-retry-result"]').exists()).toBe(false)
    wrapper.unmount()

    // Separate passed-ready flow -> calls onStartSession (asks server again)
    const readyController: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: 'chk_2', prompt: 'Explain the interval.' }),
      submitCheck: vi.fn().mockResolvedValue({
        status: 'passed',
        submissionId: 'sub_ok',
        feedback: 'You read the interval as a range of likely effects.',
        admissionReady: true,
        readySummary: 'Six short parts on hazard ratios.',
      }),
    }
    const readyWrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([{ objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' }]),
        objectiveTitles: { obj_1: 'Read a confidence interval' },
        skipAheadCheck: readyController,
        onStartSession,
      },
      attachTo: document.body,
    })
    await readyWrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await readyWrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Interval stays below 1.')
    await readyWrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await readyWrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(readyWrapper.get('[data-testid="prerequisite-check-passed"]').text()).toContain('That holds')
    expect(readyWrapper.get('[data-testid="prerequisite-check-ready-card"]').text()).toContain('Today’s session is ready')
    await readyWrapper.get('[data-testid="prerequisite-recovery-start-session"]').trigger('click')
    await flushPromises()
    expect(onStartSession).toHaveBeenCalledTimes(1)
    readyWrapper.unmount()
  })

  it('resets polite live region after settlement so repeated actions re-announce cleanly (Learn Standard #16) and respects dynamic headingTag', async () => {
    vi.useFakeTimers()
    const onRetry = vi.fn().mockResolvedValue(undefined)
    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        headingTag: 'h3',
        payload: { status: 'error' },
        onRetry,
      },
      attachTo: document.body,
    })

    expect(wrapper.find('h3').exists()).toBe(true)
    expect(wrapper.get('[data-testid="prerequisite-recovery-error"]').text()).toContain(
      'Couldn’t check what this session builds on',
    )

    const retryBtn = wrapper.get('[data-testid="prerequisite-recovery-retry"]')
    await retryBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-recovery-live"]').text()).toBe('Checked what this session builds on.')

    // Settle timer resets live region to empty string
    vi.advanceTimersByTime(1_050)
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-recovery-live"]').text()).toBe('')

    // Second click re-announces cleanly
    await retryBtn.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-recovery-live"]').text()).toBe('Checked what this session builds on.')
    expect(onRetry).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('mounts identically through D14 TodaySession and ReadySessionCanvas host seams', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    const sharedPayload = {
      admission: makeBlockedD5Payload([
        { objectiveId: 'obj_risk', state: 'learning', reason: 'state_insufficient' },
        { objectiveId: 'obj_ci', state: 'needs_review', reason: 'state_insufficient' },
      ]),
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      voidTitle: 'Read and interpret clinical trial results',
      estimatedMinutes: 25,
      objectiveTitles: {
        obj_risk: 'Explain relative and absolute risk',
        obj_ci: 'Read a confidence interval',
      },
      studyTargets: {
        obj_risk: '/app/learn/void-1/risk',
        obj_ci: '/app/learn/void-1/ci',
      },
    }

    const todayWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: FIXTURE_IDS.studySessionId,
          sessionRevision: 2,
          contentRevision: 1,
          planRecordRevision: 3,
          blueprintRecordRevision: 4,
          objectiveTitle: 'Interpret a hazard ratio and its confidence interval',
          estimatedMinutes: 25,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'due',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: fixtures.today.beforeResponses,
        prerequisiteRecovery: {
          active: true,
          payload: sharedPayload,
          component: PrerequisiteRecovery,
        },
      },
      attachTo: document.body,
    })

    const canvasWrapper = await mountSuspended(ReadySessionCanvas, {
      props: {
        canvas: {
          ownerId: 'owner_1',
          status: 'ready',
          thread: { id: 'thread_1', outcome: 'Interpret a hazard ratio', intent: 'understand', revision: 1 },
          activity: {
            id: 'act_1',
            status: 'ready',
            purpose: 'Understand hazard ratios',
            reasonCode: 'next_step',
            primitive: null,
            fallback: { title: 'Fallback', body: 'Body', testId: 'fallback', primaryAction: { label: 'Leave' } },
            requiredAction: { kind: 'continue', label: 'Continue' },
          },
          session: {
            studySessionId: FIXTURE_IDS.studySessionId,
            revision: 2,
            contentRevision: 1,
            planRecordRevision: 3,
            blueprintRecordRevision: 4,
            scheduledStartAt: 0,
            scheduledEndAt: null,
            timezone: 'UTC',
          },
          responsePrompt: null,
        },
        teachingProjection: fixtures.canvas.directIndependentApplication,
        prerequisiteRecovery: {
          active: true,
          payload: sharedPayload,
          component: PrerequisiteRecovery,
        },
      },
      attachTo: document.body,
    })

    expect(todayWrapper.get('[data-testid="prerequisite-recovery"]').attributes('data-recovery-host')).toBe('today')
    expect(canvasWrapper.get('[data-testid="prerequisite-recovery"]').attributes('data-recovery-host')).toBe('canvas')
    expect(todayWrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review · 1 of 2')
    expect(canvasWrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review · 1 of 2')
    expect(todayWrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Explain relative and absolute risk')
    expect(canvasWrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Explain relative and absolute risk')

    todayWrapper.unmount()
    canvasWrapper.unmount()
  })

  it('does not steal external focus on async settlement and closes See all when active becomes false (P1-4)', async () => {
    let resolveRetry: (() => void) | null = null
    const onRetry = vi.fn(() => new Promise<void>((resolve) => { resolveRetry = resolve }))
    const externalButton = document.createElement('button')
    externalButton.type = 'button'
    externalButton.textContent = 'External control'
    document.body.appendChild(externalButton)

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        active: true,
        payload: { status: 'error' },
        onRetry,
      },
      attachTo: document.body,
    })

    const retryBtn = wrapper.get('[data-testid="prerequisite-recovery-retry"]')
    ;(retryBtn.element as HTMLButtonElement).focus()
    await retryBtn.trigger('click')
    // User moves focus outside component while retry is in flight
    externalButton.focus()
    expect(document.activeElement).toBe(externalButton)

    resolveRetry!()
    await flushPromises()
    expect(document.activeElement).toBe(externalButton)
    wrapper.unmount()
    externalButton.remove()

    // Deactivating component closes open See all modal and ignores Escape while inactive
    const modalWrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        active: true,
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
          { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1', obj_2: 'Topic 2' },
      },
      attachTo: document.body,
    })
    await modalWrapper.get('[data-testid="prerequisite-recovery-see-all"]').trigger('click')
    await flushPromises()
    expect(modalWrapper.find('[data-testid="prerequisite-see-all-dialog"]').exists()).toBe(true)

    await modalWrapper.setProps({ active: false })
    await flushPromises()
    expect(modalWrapper.find('[data-testid="prerequisite-see-all-dialog"]').exists()).toBe(false)
    modalWrapper.unmount()
  })

  it('handles non-blocked outcome.nextBlock states and prioritizes fresh serverOverridePayload metadata over stale props.payload (P1-5)', async () => {
    const submitCheck = vi.fn()
      .mockResolvedValueOnce({
        status: 'passed',
        submissionId: 'sub_next_meta',
        nextBlock: {
          admission: makeBlockedD5Payload([
            { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
          ]),
          objectiveTitles: { obj_2: 'Fresh Server Title' },
          studyTargets: { obj_2: '/app/learn/void-1/fresh-study' },
        },
      })
      .mockResolvedValueOnce({
        status: 'passed',
        submissionId: 'sub_next_stale',
        nextBlock: {
          status: 'blocked',
          code: 'stale_brief_input',
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          studySessionId: 'study_session_1',
          blueprintRevisionId: 'blueprint_rev_1',
          blockingPrerequisites: [],
          staleReasonCodes: ['source_dependency_changed'],
          canRetryGeneration: false,
        },
      })

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Explain this.' }),
      submitCheck,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: {
          admission: makeBlockedD5Payload([
            { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
            { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
          ]),
          objectiveTitles: { obj_1: 'Topic 1', obj_2: 'Stale Payload Title' },
          studyTargets: { obj_1: '/app/learn/void-1/t1', obj_2: '/app/learn/void-1/stale-study' },
        },
        skipAheadCheck: controller,
        onReload: vi.fn(),
      },
      attachTo: document.body,
    })

    // First pass returns nextBlock with fresher objectiveTitles & studyTargets than initial props.payload
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Answer 1')
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Fresh Server Title')
    expect(wrapper.get('[data-testid="prerequisite-recovery-study-lead"]').attributes('href')).toBe('/app/learn/void-1/fresh-study')

    // Second pass returns non-blocked nextBlock (stale_brief_input) -> transitions to stale_conflict Reload card
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Answer 2')
    await wrapper.get('[data-testid="prerequisite-check-confidence-5"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-recovery-stale"]').text()).toContain('Your plan changed while this page was open')
    expect(wrapper.get('[data-testid="prerequisite-recovery-reload"]').text()).toContain('Reload')
    wrapper.unmount()

    // Non-blocked nextBlock with D5 ready schema transitions to passed_ready
    const readyNextWrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([{ objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' }]),
        objectiveTitles: { obj_1: 'Topic 1' },
        skipAheadCheck: {
          authorized: true,
          loadQuestion: objectiveId => ({ objectiveId, checkId: 'chk_r', prompt: 'Explain this.' }),
          submitCheck: vi.fn().mockResolvedValue({
            status: 'passed',
            submissionId: 'sub_r',
            nextBlock: {
              status: 'ready',
              predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
              studySessionId: 'study_session_1',
              blueprintRevisionId: 'blueprint_rev_1',
              primaryObjectiveId: 'obj_primary',
              ancestorObjectiveIds: [],
              observedAncestors: [],
              sourceSnapshotIds: [],
            },
          }),
        },
        onStartSession: vi.fn(),
      },
      attachTo: document.body,
    })
    await readyNextWrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await readyNextWrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Answer')
    await readyNextWrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await readyNextWrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    expect(readyNextWrapper.get('[data-testid="prerequisite-check-passed"]').text()).toContain('That holds')
    readyNextWrapper.unmount()
  })

  it('preserves resumeHref link inside TodaySession when onRetry is present without explicit onResumeSession (P2-6)', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    const todayWrapper = await mountSuspended(TodaySession, {
      props: {
        candidate: {
          studySessionId: FIXTURE_IDS.studySessionId,
          sessionRevision: 2,
          contentRevision: 1,
          planRecordRevision: 3,
          blueprintRecordRevision: 4,
          objectiveTitle: 'Interpret a hazard ratio',
          estimatedMinutes: 25,
          scheduledStartAt: 0,
          timezone: 'UTC',
          reason: 'due',
          progress: { retained: 0, independent: 0, total: 1 },
        },
        teachingProjection: fixtures.today.beforeResponses,
        prerequisiteRecovery: {
          active: true,
          payload: {
            alreadyAdmitted: true,
            sessionTitle: 'Interpret a hazard ratio',
            resumeHref: '/app/learn/void-1/session-pinned',
          },
          component: PrerequisiteRecovery,
        },
      },
      attachTo: document.body,
    })

    const resumeEl = todayWrapper.get('[data-testid="prerequisite-recovery-resume"]')
    expect(resumeEl.element.tagName).toBe('A')
    expect(resumeEl.attributes('href')).toBe('/app/learn/void-1/session-pinned')
    todayWrapper.unmount()
  })

  it('clears multi-blocker step counter on evidence_unavailable check outcome (P2-7) and rotates idempotencyKey on draft edit (P2-9)', async () => {
    const submitCheck = vi.fn()
      .mockRejectedValueOnce(new Error('transient'))
      .mockRejectedValueOnce(new Error('transient-2'))
      .mockResolvedValueOnce({ status: 'evidence_unavailable' })

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Explain this.' }),
      submitCheck,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
          { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
          { objectiveId: 'obj_3', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1', obj_2: 'Topic 2', obj_3: 'Topic 3' },
        reviewSourcesHref: '/app/learn/void-1/sources',
        skipAheadCheck: controller,
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Initial answer')
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')

    // 1st submit fails transiently
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    const key1 = submitCheck.mock.calls[0]![0].idempotencyKey

    // Retry unchanged draft -> preserves exact same idempotencyKey
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    const key2 = submitCheck.mock.calls[1]![0].idempotencyKey
    expect(key2).toBe(key1)

    // Edit draft -> rotates idempotencyKey before submitting again, returns evidence_unavailable
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Revised answer')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    const key3 = submitCheck.mock.calls[2]![0].idempotencyKey
    expect(key3).not.toBe(key1)

    // evidence_unavailable replacement must NOT display contradictory "Next topic to review · 1 of 3"
    expect(wrapper.get('[data-testid="prerequisite-recovery-caption"]').text()).toBe('Next topic to review')
    expect(wrapper.find('[data-testid="prerequisite-recovery-see-all"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-review-sources"]').attributes('href')).toBe('/app/learn/void-1/sources')
    wrapper.unmount()
  })

  it('never fails open to ready on readinessReady: false or contradictory wrapper envelopes (P1-1)', () => {
    const validD5Ready = {
      status: 'ready',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      studySessionId: FIXTURE_IDS.studySessionId,
      blueprintRevisionId: FIXTURE_IDS.blueprintRevisionId,
      primaryObjectiveId: 'obj_target',
      ancestorObjectiveIds: [],
      observedAncestors: [],
      sourceSnapshotIds: [],
    }

    const shouldFailClosed = [
      { status: 'ready', readinessReady: false },
      { status: 'ready', readySummary: 42 },
      { status: 'blocked', result: { status: 'ready' } },
      { kind: 'not_admitted', reasonCode: 'disabled', result: { status: 'ready' } },
      { status: 'blocked', readiness: validD5Ready },
      { status: 'ready', readinessReady: false, readiness: validD5Ready },
      { status: 'unavailable', data: validD5Ready },
      { kind: 'blocked', data: { status: 'ready' } },
    ]
    for (const payload of shouldFailClosed) {
      const parsed = parsePrerequisiteRecoveryModel({ host: 'today', payload })
      expect(parsed.kind, JSON.stringify(payload)).toBe('read_error')
    }

    // Valid outer D5 blocked payload with contradictory nested data: { status: 'ready' } parses outer block, not ready.
    const contradictoryBlocked = {
      ...makeBlockedD5Payload([
        { objectiveId: 'obj_a', state: 'learning', reason: 'state_insufficient' },
      ]),
      data: { status: 'ready' },
    }
    const parsedBlocked = parsePrerequisiteRecoveryModel({
      host: 'today',
      payload: contradictoryBlocked,
      objectiveTitles: { obj_a: 'Topic A' },
    })
    expect(parsedBlocked.kind).toBe('blocked')
    if (parsedBlocked.kind === 'blocked') {
      expect(parsedBlocked.lead.objectiveId).toBe('obj_a')
    }
  })

  it('routes live Convex Canvas evidence_unavailable envelopes without status: blocked to source_loss (P2-1)', () => {
    const resumeThreadPayload = {
      kind: 'blocked',
      code: 'evidence_unavailable',
      message: 'This source is no longer available.',
      retryable: false,
    }
    const canvasUnavailablePayload = {
      kind: 'not_admitted',
      reasonCode: 'evidence_unavailable',
      observations: 'no_observations',
    }

    for (const payload of [resumeThreadPayload, canvasUnavailablePayload]) {
      const parsed = parsePrerequisiteRecoveryModel({
        host: 'canvas',
        payload,
        reviewSourcesHref: '/app/learn/void-1/sources',
      })
      expect(parsed.kind).toBe('source_loss')
      if (parsed.kind === 'source_loss') {
        expect(parsed.canReviewSources).toBe(true)
        expect(parsed.reviewSourcesHref).toBe('/app/learn/void-1/sources')
      }
    }
  })

  it('bounds fallback onRetry after passed check without nextBlock, surfacing cardActionError and keeping focus safe (P2-2)', async () => {
    let rejectRefresh!: (error: Error) => void
    const onRetry = vi.fn(() => new Promise<void>((_, reject) => {
      rejectRefresh = reject
    }))
    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Explain this.' }),
      submitCheck: vi.fn().mockResolvedValue({
        status: 'passed',
        submissionId: 'sub_no_next',
      }),
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1' },
        studyTargets: { obj_1: '/app/learn/void-1/topic-1' },
        skipAheadCheck: controller,
        onRetry,
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('My answer')
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    const submitBtn = wrapper.get('[data-testid="prerequisite-check-submit"]')
    ;(submitBtn.element as HTMLElement).focus()
    await submitBtn.trigger('click')
    await flushPromises()

    expect(onRetry).toHaveBeenCalledTimes(1)
    // While fallback onRetry is in flight, busy is held true on the returned blocker card
    expect(wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').attributes('disabled')).toBeDefined()

    rejectRefresh(new Error('network'))
    await flushPromises()

    // Rejection is caught and surfaced as cardActionError; focus settles inside component (not document.body)
    expect(wrapper.get('[data-testid="prerequisite-recovery-card-error"]').text()).toContain('Couldn’t refresh this session right now')
    expect(wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })

  it('fences stale loadQuestion/submitCheck responses when payload or studySessionId changes and handles post-unmount settlement (P2-3)', async () => {
    let resolveLoad!: (q: { objectiveId: string, checkId: string, prompt: string }) => void
    let resolveSubmit!: (outcome: { status: 'passed', submissionId: string, admissionReady: true }) => void

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: vi.fn(() => new Promise(resolve => {
        resolveLoad = resolve
      })),
      submitCheck: vi.fn(() => new Promise(resolve => {
        resolveSubmit = resolve
      })),
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        studySessionId: 'sess_1',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1' },
        skipAheadCheck: controller,
      },
      attachTo: document.body,
    })

    // Start loadQuestion, then live server updates props.payload before it resolves
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await wrapper.setProps({
      payload: makeBlockedD5Payload([
        { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
      ]),
      objectiveTitles: { obj_2: 'Topic 2' },
    })
    await flushPromises()

    resolveLoad({ objectiveId: 'obj_1', checkId: 'chk_stale', prompt: 'Stale prompt' })
    await flushPromises()

    // Stale loadQuestion MUST NOT open the check card over the fresh blocker
    expect(wrapper.find('[data-testid="prerequisite-check-card"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-lead-title"]').text()).toBe('Topic 2')

    // Now test stale submitCheck when studySessionId changes mid-flight
    const fastController: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Current prompt' }),
      submitCheck: vi.fn(() => new Promise(resolve => {
        resolveSubmit = resolve
      })),
    }
    await wrapper.setProps({ skipAheadCheck: fastController })
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Answer')
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')

    // Parent switches studySessionId before submitCheck resolves
    await wrapper.setProps({ studySessionId: 'sess_2' })
    await flushPromises()
    resolveSubmit({ status: 'passed', submissionId: 'sub_stale', admissionReady: true })
    await flushPromises()

    expect(wrapper.find('[data-testid="prerequisite-check-passed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-card"]').exists()).toBe(true)

    // Unmount while submitCheck is pending -> settles silently without error
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Answer 2')
    await wrapper.get('[data-testid="prerequisite-check-confidence-5"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    wrapper.unmount()
    resolveSubmit({ status: 'passed', submissionId: 'sub_unmounted', admissionReady: true })
    await flushPromises()
  })

  it('closes See all dialog and restores focus to card heading when live server update shrinks blockers to one (P2-4)', async () => {
    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
          { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1', obj_2: 'Topic 2' },
        studyTargets: { obj_1: '/app/learn/void-1/t1', obj_2: '/app/learn/void-1/t2' },
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="prerequisite-recovery-see-all"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="prerequisite-see-all-dialog"]').exists()).toBe(true)
    ;(wrapper.get('[data-testid="prerequisite-see-all-close"]').element as HTMLElement).focus()

    await wrapper.setProps({
      payload: makeBlockedD5Payload([
        { objectiveId: 'obj_2', state: 'learning', reason: 'state_insufficient' },
      ]),
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="prerequisite-see-all-dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="prerequisite-recovery-see-all"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="prerequisite-recovery-lead-title"]').element)
    wrapper.unmount()
  })

  it('handles non-blocked nextBlock on failed check and provides Back button on single-blocker Canvas failed check without studyHref (P2-5)', async () => {
    const submitCheck = vi.fn()
      .mockResolvedValueOnce({
        status: 'failed',
        submissionId: 'sub_fail_1',
        feedback: 'Missing key relationship.',
      })
      .mockResolvedValueOnce({
        status: 'failed',
        submissionId: 'sub_fail_stale',
        feedback: 'Stale.',
        nextBlock: {
          status: 'blocked',
          code: 'stale_brief_input',
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          studySessionId: FIXTURE_IDS.studySessionId,
          blueprintRevisionId: FIXTURE_IDS.blueprintRevisionId,
          blockingPrerequisites: [],
          canRetryGeneration: false,
          staleReasonCodes: ['brief_outdated'],
        },
      })

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Explain this.' }),
      submitCheck,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'canvas',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_solo', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_solo: 'Solo Canvas Topic' },
        skipAheadCheck: controller,
        onReload: vi.fn(),
      },
      attachTo: document.body,
    })

    // Single-blocker Canvas without studyHref or onStudyPrerequisite -> failed check MUST offer Back button
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Guess')
    await wrapper.get('[data-testid="prerequisite-check-confidence-2"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="prerequisite-check-failed"]').text()).toContain('Not yet')
    const backBtn = wrapper.get('[data-testid="prerequisite-check-back"]')
    expect(backBtn.text()).toBe('Back')
    await backBtn.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="prerequisite-check-failed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-card"]').exists()).toBe(true)

    // Failed outcome carrying stale_brief_input nextBlock -> exits failed card into stale_conflict Reload state
    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Guess 2')
    await wrapper.get('[data-testid="prerequisite-check-confidence-2"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="prerequisite-check-failed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="prerequisite-recovery-stale"]').text()).toContain('Your plan changed while this page was open')
    wrapper.unmount()
  })

  it('gates retryable_failure Try again on submissionId (P3-1), omits absent action copy on read_error/stale_conflict (P3-2), and avoids duplicate alert announcements & silent invalid check outcomes (P3-3)', async () => {
    // P3-2: read_error without onRetry & stale_conflict without onReload/onRetry omit action-naming sentences
    const readErrorNoCallback = await mountSuspended(PrerequisiteRecovery, {
      props: { host: 'today', payload: { status: 'error' } },
      attachTo: document.body,
    })
    expect(readErrorNoCallback.get('[data-testid="prerequisite-recovery-error"]').text()).not.toContain('Try again')
    expect(readErrorNoCallback.find('[data-testid="prerequisite-recovery-retry"]').exists()).toBe(false)
    readErrorNoCallback.unmount()

    const staleNoCallback = await mountSuspended(PrerequisiteRecovery, {
      props: { host: 'today', payload: { status: 'stale_conflict' } },
      attachTo: document.body,
    })
    expect(staleNoCallback.get('[data-testid="prerequisite-recovery-stale"]').text()).not.toContain('Reload')
    expect(staleNoCallback.find('[data-testid="prerequisite-recovery-reload"]').exists()).toBe(false)
    staleNoCallback.unmount()

    // P3-1 + P3-3: empty submissionId hides Try again & copy; invalid runtime outcome surfaces cardActionError; role="alert" is not duplicated into live region
    const submitCheck = vi.fn()
      .mockResolvedValueOnce({ status: 'bogus_status' } as never)
      .mockResolvedValueOnce({ status: 'retryable_failure', submissionId: '' })

    const controller: PrerequisiteSkipAheadController = {
      authorized: true,
      loadQuestion: objectiveId => ({ objectiveId, checkId: `chk_${objectiveId}`, prompt: 'Explain this.' }),
      submitCheck,
    }

    const wrapper = await mountSuspended(PrerequisiteRecovery, {
      props: {
        host: 'today',
        payload: makeBlockedD5Payload([
          { objectiveId: 'obj_1', state: 'needs_review', reason: 'state_insufficient' },
        ]),
        objectiveTitles: { obj_1: 'Topic 1' },
        skipAheadCheck: controller,
      },
      attachTo: document.body,
    })

    await wrapper.get('[data-testid="prerequisite-recovery-check-lead"]').trigger('click')
    await flushPromises()

    // Validation error uses role="alert" alone without duplicating into liveAnnouncement
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-check-validation-error"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="prerequisite-recovery-live"]').text()).not.toContain('Write your answer before submitting.')

    // Unrecognized runtime outcome -> surfaces cardActionError (role="alert") without duplicating into live region
    await wrapper.get('[data-testid="prerequisite-check-answer"]').setValue('Valid answer')
    await wrapper.get('[data-testid="prerequisite-check-confidence-4"]').trigger('change')
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="prerequisite-recovery-card-error"]').attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="prerequisite-recovery-card-error"]').text()).toContain('Couldn’t check your answer right now')
    expect(wrapper.get('[data-testid="prerequisite-recovery-live"]').text()).toBe('')

    // retryable_failure with empty submissionId -> omits Try again button and Try again sentence
    await wrapper.get('[data-testid="prerequisite-check-submit"]').trigger('click')
    await flushPromises()
    const retryableCard = wrapper.get('[data-testid="prerequisite-check-retryable"]')
    expect(retryableCard.find('[data-testid="prerequisite-check-retry-result"]').exists()).toBe(false)
    expect(retryableCard.text()).not.toContain('Try again')
    wrapper.unmount()
  })
})
