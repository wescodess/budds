import { describe, expect, it } from 'vitest'
import {
  isLearnM2TutorEnabled,
  m2TutorApiRequestSchema,
} from '#shared/learn-m2-tutor'
import { T2_REQUIRED_LABEL } from '#shared/learn-phase-g-discovery'
import {
  InSessionTutorEntry,
  LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED,
} from '~/lib/learn-m2-in-session-tutor-entry'
import {
  M2_WORKING_STATE_LIMITS,
  buildCitedParagraphs,
  buildEndSessionPartiallyArgs,
  buildSaveWorkingStateArgs,
  buildTutorApiRequestPayload,
  classifyTutorError,
  clearLocalDraftBackup,
  createAbortError,
  formatTutorProvenanceBanner,
  isAbortDomException,
  projectClientCheckReasoningResult,
  projectClientTutorApiResponse,
  projectClientTutorContext,
  projectClientTutorTurn,
  readLocalDraftBackup,
  shouldPreferLocalDraftBackup,
  validateCheckReasoningInput,
  writeLocalDraftBackup,
} from '~/utils/learn-in-session-tutor'

const VALID_SESSION_ID = 'study_session_123456'
const VALID_SUBMISSION_ID = 'learn_resp_987654'

describe('M2-A in-session tutor pure view-model & contract guards', () => {
  it('locks the tree-shakable entry gate strictly to isLearnM2TutorEnabled() (default off)', () => {
    expect(isLearnM2TutorEnabled()).toBe(false)
    expect(LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED).toBe(isLearnM2TutorEnabled())
    expect(InSessionTutorEntry).toBeNull()
  })

  it('produces strict server-valid payloads for all 6 tutor actions (client-to-validator G-02 parity)', () => {
    const cases = [
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'explain_simpler', stepKey: 'primary' }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'go_deeper', stepKey: 'step_2' }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'show_diagram', submissionId: VALID_SUBMISSION_ID }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'progressive_hint', requestedHintTier: 1 }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'progressive_hint', requestedHintTier: 4 }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'revise_before_answer', learnerDraft: 'I computed 19/78 ≈ 24.4%.' }),
      buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'fresh_independent_problem' }),
    ]

    for (const built of cases) {
      expect(built.ok).toBe(true)
      if (built.ok) {
        const parsed = m2TutorApiRequestSchema.safeParse(built.payload)
        expect(parsed.success).toBe(true)
        // Strict Zod schema rejects extra keys such as idempotencyKey in body.
        expect('idempotencyKey' in built.payload).toBe(false)
      }
    }
  })

  it('short-circuits invalid IDs, missing hint tiers, empty revise drafts, and control characters pre-network', () => {
    expect(buildTutorApiRequestPayload({ studySessionId: 'bad', action: 'explain_simpler' }).ok).toBe(false)
    expect(buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'explain_simpler', stepKey: '../bad' }).ok).toBe(false)
    expect(buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'progressive_hint' }).ok).toBe(false)
    expect(buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'revise_before_answer', learnerDraft: '   ' }).ok).toBe(false)
    expect(buildTutorApiRequestPayload({ studySessionId: VALID_SESSION_ID, action: 'revise_before_answer', learnerDraft: 'Bad\u0000char' }).ok).toBe(false)
  })

  it('enforces monotonic working-state & partial-exit invariants including high-water hint tier', () => {
    const saved = buildSaveWorkingStateArgs({
      studySessionId: VALID_SESSION_ID,
      phase: 'independent_check',
      draftText: 'Fresh unseen attempt',
      nextDraftRevision: 4,
      desiredActiveStudySeconds: 30_000,
      confirmedActiveStudySeconds: 600,
      highWaterHintTier: 3,
      everAssistedHelpUsed: true,
      timerState: 'running',
    })
    expect(saved.draftRevision).toBe(4)
    expect(saved.activeStudySeconds).toBe(600 + M2_WORKING_STATE_LIMITS.maxSingleSaveDeltaSeconds)
    expect(saved.hintTierUsed).toBe(3)
    expect(saved.assistedHelpUsed).toBe(true)

    // Never lets activeStudySeconds regress below confirmed server value
    const nonRegressing = buildEndSessionPartiallyArgs({
      studySessionId: VALID_SESSION_ID,
      draftText: 'Draft before pause',
      nextDraftRevision: 5,
      desiredActiveStudySeconds: 100,
      confirmedActiveStudySeconds: 720,
      highWaterHintTier: 2,
      everAssistedHelpUsed: true,
      resumePhase: 'guided_practice',
    })
    expect(nonRegressing.activeStudySeconds).toBe(720)
    expect(nonRegressing.resumePhase).toBe('guided_practice')
    expect(nonRegressing.hintTierUsed).toBe(2)
    expect(nonRegressing.assistedHelpUsed).toBe(true)
  })

  it('strips Learn Standard #20 forbidden rubric, answer-key, and provider keys on client projection (G-03)', () => {
    const rawContext = {
      enabled: true,
      policyVersion: 'learn-v2.m2-tutor.v1',
      studySessionId: VALID_SESSION_ID,
      learningVoidId: 'void_12345678',
      subjectTitle: 'Probability',
      stepKey: 'primary',
      objective: {
        objectiveId: 'obj_12345678',
        title: 'Bayes updating',
        capability: 'Compute posterior probabilities',
        depth: 'working',
        assessmentContract: 'SECRET_RUBRIC_DO_NOT_LEAK',
        answerKey: 'SECRET_ANSWER_KEY',
      },
      state: {
        stepKey: 'primary',
        attemptCycle: 1,
        currentHintTier: 1,
        nextHintTier: 2,
        nextHintTierCode: 'H2_strategy',
        assistedAttemptContaminated: true,
        freshProblemEligible: true,
        sealedAssessmentLocked: false,
        lastTurnSequence: 1,
      },
      sealedAssessmentLocked: false,
      assistedAttemptContaminated: true,
      freshProblemEligible: true,
      pinnedSources: [],
      pinnedSourceSnapshotIds: [],
      omittedWithdrawnSourceCount: 0,
      submissionEvidenceWithdrawn: false,
      learnerBrief: null,
      safeLessonHighlights: [],
      recentTurns: [
        {
          turnId: 'turn_1',
          studySessionId: VALID_SESSION_ID,
          learningVoidId: 'void_12345678',
          objectiveId: 'obj_12345678',
          stepKey: 'primary',
          attemptCycle: 1,
          turnSequence: 1,
          action: 'explain_simpler',
          hintTierDisclosed: null,
          hintTierCode: null,
          currentHintTierAfter: 1,
          assistedAttemptContaminated: true,
          provenanceTier: 'T0',
          provenanceLabel: 'T0',
          t2TeachingUse: null,
          awardsMastery: false,
          learnerPrompt: null,
          tutorResponse: 'Start with 1,000 samples.',
          mermaidSource: null,
          mermaidDescription: null,
          citedSourceSnapshotIds: [],
          freshProblemHandoffToken: null,
          sourceWithdrawnRedacted: false,
          createdAt: 1000,
          rubric: 'SECRET_RUBRIC',
          criterionResults: [{ key: 'k', awarded: true }],
          heldOutPrompt: 'SECRET_HELD_OUT',
          generatorVersion: 'provider-internal-v9',
          providerModel: 'secret-model',
        },
      ],
      truncated: false,
    }

    const projected = projectClientTutorContext(rawContext)
    expect(projected).not.toBeNull()
    expect(projected && 'enabled' in projected && projected.enabled).toBe(true)
    const serialized = JSON.stringify(projected)
    expect(serialized).not.toContain('SECRET_RUBRIC')
    expect(serialized).not.toContain('SECRET_ANSWER_KEY')
    expect(serialized).not.toContain('SECRET_HELD_OUT')
    expect(serialized).not.toContain('criterionResults')
    expect(serialized).not.toContain('generatorVersion')
    expect(serialized).not.toContain('providerModel')

    // Redacted withdrawn turn strips prose, diagram, and citations fail-closed
    const redactedTurn = projectClientTutorTurn({
      ...rawContext.recentTurns[0],
      sourceWithdrawnRedacted: true,
      tutorResponse: 'STALE_WITHDRAWN_TEXT',
      mermaidSource: 'flowchart TD\nA --> B',
      citedSourceSnapshotIds: ['snap_1'],
    })
    expect(redactedTurn?.tutorResponse).toBe('[Redacted: source withdrawn]')
    expect(redactedTurn?.mermaidSource).toBeNull()
    expect(redactedTurn?.citedSourceSnapshotIds).toEqual([])

    const apiDisabled = projectClientTutorApiResponse({ enabled: false, reason: 'm2_in_session_tutor_disabled' })
    expect(apiDisabled).toEqual({ enabled: false, reason: 'm2_in_session_tutor_disabled' })
  })

  it('constructs proper AbortError DOMException with name === "AbortError" and classifies backend failures truthfully (G-06/G-08)', () => {
    const abortErr = createAbortError()
    expect(abortErr).toBeInstanceOf(DOMException)
    expect(abortErr.name).toBe('AbortError')
    expect(isAbortDomException(abortErr)).toBe(true)
    expect(classifyTutorError(abortErr, 12).kind).toBe('aborted')

    const disabled = classifyTutorError({ statusCode: 404, message: 'Not found' }, 12)
    expect(disabled.kind).toBe('disabled')
    expect(disabled.shouldWipeSession).toBe(true)

    const denied = classifyTutorError({ statusCode: 403, message: 'Learn V2 access denied' }, 12)
    expect(denied.kind).toBe('access_denied')
    expect(denied.shouldWipeSession).toBe(true)

    const sealed = classifyTutorError({ statusCode: 403, message: 'Tutor assistance is unavailable during a locked or held-out assessment' }, 12)
    expect(sealed.kind).toBe('sealed_assessment')
    expect(sealed.shouldLockTutor).toBe(true)
    expect(sealed.shouldWipeSession).toBe(false)

    const policy = classifyTutorError({ statusCode: 502, message: 'Tutor response blocked by Learn Standard #20 isolation policy' }, 12)
    expect(policy.kind).toBe('policy_blocked')
    expect(policy.retryable).toBe(true)

    const withdrawn = classifyTutorError({ statusCode: 409, message: 'Linked source evidence has been withdrawn' }, 12)
    expect(withdrawn.kind).toBe('source_withdrawn')
    expect(withdrawn.shouldLockTutor).toBe(true)

    const conflict = classifyTutorError({ statusCode: 409, message: 'Cannot skip to H3_partial_example; view H2_strategy first' }, 12)
    expect(conflict.kind).toBe('conflict')
    expect(conflict.retryable).toBe(true)

    const transient = classifyTutorError({ statusCode: 503, message: 'Tutor model service unavailable' }, 12)
    expect(transient.kind).toBe('transient_network')
    expect(transient.title).toBe('Tutor connection interrupted · Retrying')
    expect(transient.retryable).toBe(true)
  })

  it('formats required T2 provenance banner and tokenizes inline citations safely without HTML', () => {
    const t2Banner = formatTutorProvenanceBanner({
      provenanceTier: 'T2',
      provenanceLabel: T2_REQUIRED_LABEL,
      t2TeachingUse: 'analogy',
    })
    expect(t2Banner).toContain('Provenance: T2 —')
    expect(t2Banner).toContain(T2_REQUIRED_LABEL)

    expect(formatTutorProvenanceBanner({
      provenanceTier: 'T0',
      provenanceLabel: 'T0',
      t2TeachingUse: null,
    })).toBeNull()

    const sources = [
      { sourceSnapshotId: 'snap_1', title: 'OpenStax Ch. 3.3', origin: 'folder_document', provenanceTier: 'T0' as const, publicLocator: null, verifiedExcerpts: [] },
      { sourceSnapshotId: 'snap_2', title: 'MIT OCW 18.05', origin: 'folder_document', provenanceTier: 'T0' as const, publicLocator: null, verifiedExcerpts: [] },
    ]
    const paragraphs = buildCitedParagraphs(
      'Compare base rates [1] before updating.\n\nCompute raw counts from 1,000 cases [99].',
      sources,
      ['snap_1', 'snap_2'],
    )
    expect(paragraphs).toHaveLength(2)
    expect(paragraphs[0]!.segments.some(seg => seg.kind === 'citation' && seg.displayNumber === 1)).toBe(true)
    // Out-of-range [99] stays literal text; unreferenced verified snap_2 attaches cleanly to final paragraph
    expect(paragraphs[1]!.segments.some(seg => seg.kind === 'text' && seg.text.includes('[99]'))).toBe(true)
    expect(paragraphs[1]!.segments.some(seg => seg.kind === 'citation' && seg.displayNumber === 2 && seg.sourceSnapshotId === 'snap_2')).toBe(true)
  })

  it('validates Check my reasoning inputs against submitMasteryAttempt bounds and strips #20 forbidden feedback keys (Blocker 2, G-02/G-03)', () => {
    expect(validateCheckReasoningInput({ draftText: '   ' }).ok).toBe(false)
    expect(validateCheckReasoningInput({ draftText: 'x'.repeat(M2_WORKING_STATE_LIMITS.maxCheckReasoningChars + 1) }).ok).toBe(false)
    expect(validateCheckReasoningInput({ draftText: 'Valid reasoning', confidence: 0 }).ok).toBe(false)
    expect(validateCheckReasoningInput({ draftText: 'Valid reasoning', confidence: 6 }).ok).toBe(false)
    expect(validateCheckReasoningInput({ draftText: 'Valid reasoning', confidence: 2.5 }).ok).toBe(false)

    const validDefault = validateCheckReasoningInput({ draftText: '  19 / (19 + 59) = 24.4%  ' })
    expect(validDefault).toEqual({ ok: true, response: '19 / (19 + 59) = 24.4%', confidence: 3 })

    const validExplicit = validateCheckReasoningInput({ draftText: 'Explicit confidence check', confidence: 5 })
    expect(validExplicit).toEqual({ ok: true, response: 'Explicit confidence check', confidence: 5 })

    const projected = projectClientCheckReasoningResult({
      status: 'completed',
      scorePercent: 86.4,
      state: 'independent',
      nextReviewAt: 1_800_000_000_000,
      replayed: false,
      feedback: {
        criterionResults: [{ key: 'rubric_1', label: 'SECRET_RUBRIC_CRITERION', awarded: true, message: 'SECRET_RUBRIC_MSG' }],
        misconceptionFeedback: [{ tag: 'base_rate_neglect', message: 'Compare clean false positives against true positives.' }],
      },
      rubric: 'SECRET_RUBRIC',
      answerKey: 'SECRET_KEY',
      providerModel: 'internal-model',
    })
    expect(projected).not.toBeNull()
    expect(projected?.status).toBe('completed')
    expect(projected?.scorePercent).toBe(86)
    expect(projected?.state).toBe('independent')
    expect(projected?.misconceptionFeedback).toEqual([
      { tag: 'base_rate_neglect', message: 'Compare clean false positives against true positives.' },
    ])
    const serialized = JSON.stringify(projected)
    expect(serialized).not.toContain('SECRET_RUBRIC')
    expect(serialized).not.toContain('SECRET_KEY')
    expect(serialized).not.toContain('criterionResults')
    expect(serialized).not.toContain('providerModel')

    const pending = projectClientCheckReasoningResult({ status: 'scoring_pending' })
    expect(pending?.status).toBe('scoring_pending')
    expect(pending?.summaryTitle).toContain('scoring still in progress')
  })

  it('reconciles newer unsynced local sessionStorage backups against existing server working-state rows (Blocker 4)', () => {
    window.sessionStorage.clear()
    const serverRow = {
      draftText: 'Draft A saved online',
      draftRevision: 1,
      activeStudySeconds: 600,
      phase: 'guided_practice' as const,
      lastSavedAt: 10_000,
    }

    // Dirty local edit at same baseDraftRevision wins even if timestamps match (fast/offline edit).
    writeLocalDraftBackup(VALID_SESSION_ID, {
      draftText: 'Draft B edited offline',
      activeStudySeconds: 660,
      phase: 'guided_practice',
      savedAt: 10_000,
      dirty: true,
      baseDraftRevision: 1,
    })
    const dirtyBackup = readLocalDraftBackup(VALID_SESSION_ID)
    expect(dirtyBackup).toMatchObject({
      draftText: 'Draft B edited offline',
      activeStudySeconds: 660,
      dirty: true,
      baseDraftRevision: 1,
      hasDirtyFlag: true,
    })
    expect(shouldPreferLocalDraftBackup(dirtyBackup, serverRow)).toBe(true)

    // Clean synced backup (dirty: false) NEVER overrides server row.
    writeLocalDraftBackup(VALID_SESSION_ID, {
      draftText: 'Older synced text',
      activeStudySeconds: 600,
      phase: 'guided_practice',
      savedAt: 15_000,
      dirty: false,
      baseDraftRevision: 1,
    })
    expect(shouldPreferLocalDraftBackup(readLocalDraftBackup(VALID_SESSION_ID), serverRow)).toBe(false)

    // Stale dirty backup from an older revision AND older/equal timestamp does not overwrite newer server row.
    writeLocalDraftBackup(VALID_SESSION_ID, {
      draftText: 'Stale tab edit',
      activeStudySeconds: 600,
      phase: 'guided_practice',
      savedAt: 9_000,
      dirty: true,
      baseDraftRevision: 1,
    })
    expect(shouldPreferLocalDraftBackup(readLocalDraftBackup(VALID_SESSION_ID), { ...serverRow, draftRevision: 2, lastSavedAt: 12_000 })).toBe(false)

    // Legacy backup without explicit `dirty` flag is preserved ONLY when savedAt > server.lastSavedAt and text/progress differs.
    window.sessionStorage.setItem(
      `budds:m2-tutor-draft:${VALID_SESSION_ID}`,
      JSON.stringify({ draftText: 'Legacy offline edit', activeStudySeconds: 600, phase: 'guided_practice', savedAt: 11_000 }),
    )
    const legacyNewer = readLocalDraftBackup(VALID_SESSION_ID)
    expect(legacyNewer?.hasDirtyFlag).toBe(false)
    expect(shouldPreferLocalDraftBackup(legacyNewer, serverRow)).toBe(true)
    expect(shouldPreferLocalDraftBackup(legacyNewer, { ...serverRow, lastSavedAt: 12_000 })).toBe(false)

    clearLocalDraftBackup(VALID_SESSION_ID)
    expect(readLocalDraftBackup(VALID_SESSION_ID)).toBeNull()
  })
})
