import { describe, expect, test } from 'vitest'
import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_COLLECTIONS,
  LEARN_M2_TUTOR_POLICY_VERSION,
} from './learn-m2-capabilities'
import { T2_REQUIRED_LABEL } from './learn-phase-g-discovery'
import {
  M2_HINT_LADDER_TIERS,
  M2_TUTOR_ACTIONS,
  M2_TUTOR_LIMITS,
  detectLearnStandard20Leak,
  evaluateFreshIndependentProblemEligibility,
  evaluateProgressiveHintTransition,
  hintTierCodeToNumber,
  hintTierNumberToCode,
  isLearnM2TutorEnabled,
  m2TutorActionSchema,
  m2TutorApiRequestSchema,
  nextUnlockableHintTier,
  projectSafeTutorApiResponse,
  resolveGroundedTutorProvenance,
  stripLearnStandard20ForbiddenFields,
  validateM2TutorMermaidDiagram,
  validateReviseBeforeAnswerDraft,
} from './learn-m2-tutor'

describe('M2 In-Session Tutor capabilities & default-off parity', () => {
  test('ships strictly default-off behind LEARN_M2_CAPABILITIES.inSessionTutor = false', () => {
    expect(HAS_M2_DAILY_LOOP_CAPABILITIES).toBe(false)
    expect(LEARN_M2_CAPABILITIES.inSessionTutor).toBe(false)
    expect(LEARN_M2_DAILY_LOOP_CAPABILITIES.inSessionTutor).toBe(false)
    expect(isLearnM2TutorEnabled()).toBe(false)
    expect(Object.values(LEARN_M2_CAPABILITIES).some(Boolean)).toBe(false)
    expect(LEARN_M2_DAILY_LOOP_COLLECTIONS[0]).toBe('learnSessionTutorTurns')
  })

  test('exposes all 6 Calm Warm Focus tutor actions', () => {
    expect(M2_TUTOR_ACTIONS).toEqual([
      'explain_simpler',
      'go_deeper',
      'show_diagram',
      'progressive_hint',
      'revise_before_answer',
      'fresh_independent_problem',
    ])
    for (const action of M2_TUTOR_ACTIONS) {
      expect(m2TutorActionSchema.safeParse(action).success).toBe(true)
    }
    expect(m2TutorActionSchema.safeParse('reveal_rubric').success).toBe(false)
  })
})

describe('4-tier monotonic progressive hint ladder', () => {
  test('enforces strict H1 -> H2 -> H3 -> H4 progression without skipping tiers', () => {
    expect(M2_HINT_LADDER_TIERS.map(t => t.code)).toEqual([
      'H1_question',
      'H2_strategy',
      'H3_partial_example',
      'H4_worked_solution',
    ])
    expect(hintTierCodeToNumber('H1_question')).toBe(1)
    expect(hintTierNumberToCode(4)).toBe('H4_worked_solution')

    // Skipping directly from 0 to H2/H3/H4 is rejected.
    for (const skipped of [2, 3, 4] as const) {
      const res = evaluateProgressiveHintTransition(0, skipped)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('hint_tier_skip_forbidden')
        expect(res.expectedNextTier).toBe(1)
        expect(res.expectedNextCode).toBe('H1_question')
      }
    }

    // Monotonic step-by-step progression marks attempt contaminated at every disclosed tier.
    const h1 = evaluateProgressiveHintTransition(0, 'H1_question')
    expect(h1).toEqual({
      ok: true,
      disclosedTier: 1,
      disclosedCode: 'H1_question',
      nextCurrentTier: 1,
      isReplay: false,
      assistedAttemptContaminated: true,
      freshProblemEligible: true,
    })

    // Skipping from H1 to H3 or H4 is rejected.
    expect(evaluateProgressiveHintTransition(1, 'H3_partial_example').ok).toBe(false)
    expect(evaluateProgressiveHintTransition(1, 4).ok).toBe(false)

    const h2 = evaluateProgressiveHintTransition(1, 2)
    expect(h2.ok).toBe(true)
    if (h2.ok) {
      expect(h2.disclosedCode).toBe('H2_strategy')
      expect(h2.assistedAttemptContaminated).toBe(true)
    }

    expect(evaluateProgressiveHintTransition(2, 4).ok).toBe(false)

    const h3 = evaluateProgressiveHintTransition(2, 'H3_partial_example')
    expect(h3.ok).toBe(true)
    const h4 = evaluateProgressiveHintTransition(3, 'H4_worked_solution')
    expect(h4.ok).toBe(true)
    expect(nextUnlockableHintTier(4)).toBeNull()

    // Re-viewing an already unlocked tier never regresses currentTier and keeps contamination true.
    const replay = evaluateProgressiveHintTransition(3, 'H1_question')
    expect(replay).toEqual({
      ok: true,
      disclosedTier: 1,
      disclosedCode: 'H1_question',
      nextCurrentTier: 3,
      isReplay: true,
      assistedAttemptContaminated: true,
      freshProblemEligible: true,
    })
  })
})

describe('Safe Mermaid diagram validator', () => {
  test('accepts valid static flowchart and sequence diagrams and preserves T0/T1/T2 provenance', () => {
    const flow = validateM2TutorMermaidDiagram({
      source: 'flowchart TD\n  A[Supply Shock] --> B[Higher Marginal Cost]\n  B --> C[Equilibrium Price Rises]',
      description: 'Supply shock increases marginal cost and raises equilibrium price.',
      provenanceTier: 'T0',
    })
    expect(flow.ok).toBe(true)
    if (flow.ok) {
      expect(flow.diagramType).toBe('flowchart')
      expect(flow.nodeCount).toBe(3)
      expect(flow.edgeCount).toBe(2)
      expect(flow.provenanceTier).toBe('T0')
      expect(flow.awardsMastery).toBe(false)
    }

    const seq = validateM2TutorMermaidDiagram({
      source: 'sequenceDiagram\n  participant Client\n  participant Server\n  Client ->> Server: Request resource\n  Server -->> Client: Verified response',
      description: 'Client requests a resource and receives a verified response.',
      provenanceTier: 'T2',
      t2TeachingUse: 'analogy',
    })
    expect(seq.ok).toBe(true)
    if (seq.ok) {
      expect(seq.diagramType).toBe('sequenceDiagram')
      expect(seq.provenanceTier).toBe('T2')
      expect(seq.provenanceLabel).toBe(T2_REQUIRED_LABEL)
      expect(seq.t2TeachingUse).toBe('analogy')
      expect(seq.awardsMastery).toBe(false)
    }
  })

  test('rejects raw script/HTML, inline event handlers, unsafe click/URLs, directives, and oversized diagrams', () => {
    const attacks = [
      { label: 'raw script', source: 'flowchart TD\n  A[<script>alert(1)</script>] --> B[End]', expectedCode: 'mermaid_unsafe_html_or_script' },
      { label: 'raw img html', source: 'flowchart TD\n  A[<img src=x>] --> B[End]', expectedCode: 'mermaid_unsafe_html_or_script' },
      { label: 'inline event handler', source: 'flowchart TD\n  A[Click onclick=alert(1)] --> B[End]', expectedCode: 'mermaid_unsafe_event_handler' },
      { label: 'click url', source: 'flowchart TD\n  A[Step] --> B[Next]\n  click A "https://evil.example"', expectedCode: 'mermaid_unsafe_click_or_url' },
      { label: 'javascript url', source: 'flowchart TD\n  A[javascript:alert(1)] --> B[End]', expectedCode: 'mermaid_unsafe_click_or_url' },
      { label: 'init directive', source: '%%{init: {"securityLevel": "loose"}}%%\nflowchart TD\n  A --> B', expectedCode: 'mermaid_invalid_syntax' },
      { label: 'style injection', source: 'flowchart TD\n  A --> B\n  style A fill:#ff0000', expectedCode: 'mermaid_invalid_syntax' },
    ] as const

    for (const attack of attacks) {
      const result = validateM2TutorMermaidDiagram({
        source: attack.source,
        description: 'Diagram description.',
        provenanceTier: 'T1',
      })
      expect(result.ok, attack.label).toBe(false)
      if (!result.ok) {
        expect(result.code, attack.label).toBe(attack.expectedCode)
      }
    }

    // Bounds: byte size, line count, node count.
    const tooLargeBytes = validateM2TutorMermaidDiagram({
      source: `flowchart TD\n  A[${'x'.repeat(M2_TUTOR_LIMITS.maxMermaidBytes + 10)}] --> B[End]`,
      description: 'Oversized byte diagram',
      provenanceTier: 'T0',
    })
    expect(tooLargeBytes.ok).toBe(false)
    if (!tooLargeBytes.ok) expect(tooLargeBytes.code).toBe('mermaid_too_large_bytes')

    const manyLines = ['flowchart TD', ...Array.from({ length: M2_TUTOR_LIMITS.maxMermaidLines + 2 }, (_, i) => `  N${i % 10} --> N${(i + 1) % 10}`)].join('\n')
    const tooManyLines = validateM2TutorMermaidDiagram({
      source: manyLines,
      description: 'Too many lines',
      provenanceTier: 'T0',
    })
    expect(tooManyLines.ok).toBe(false)
    if (!tooManyLines.ok) expect(tooManyLines.code).toBe('mermaid_too_many_lines')

    const manyNodes = ['flowchart TD', ...Array.from({ length: M2_TUTOR_LIMITS.maxMermaidNodes + 2 }, (_, i) => `  Node${i}[Step ${i}]`)].join('\n')
    const tooManyNodes = validateM2TutorMermaidDiagram({
      source: manyNodes,
      description: 'Too many nodes',
      provenanceTier: 'T0',
    })
    expect(tooManyNodes.ok).toBe(false)
    if (!tooManyNodes.ok) expect(tooManyNodes.code).toBe('mermaid_too_many_nodes')

    // Rejects rubric/answer-key leak inside diagram label.
    const leakedDiagram = validateM2TutorMermaidDiagram({
      source: 'flowchart TD\n  A[Official answer key] --> B[End]',
      description: 'Clean description',
      provenanceTier: 'T0',
    })
    expect(leakedDiagram.ok).toBe(false)
    if (!leakedDiagram.ok) expect(leakedDiagram.code).toBe('mermaid_learn_20_leak')
  })
})

describe('Learn Standard #20 isolation, revise_before_answer, and fresh_independent_problem helpers', () => {
  test('strips forbidden rubric/answer-key/provider keys recursively and detects leaks without reflecting secrets', () => {
    const cleaned = stripLearnStandard20ForbiddenFields({
      objectiveId: 'obj_1',
      title: 'Supply and Demand',
      assessmentContract: { instructions: 'SECRET_GRADING', criteria: [] },
      assessmentRubricSnapshot: '{"answerKey":"SECRET"}',
      nested: {
        safe: 'ok',
        criterionResults: [{ key: 'k', met: true }],
        generatorVersion: 'internal-v2',
        answerKey: '42',
      },
    })
    expect(cleaned).toEqual({
      objectiveId: 'obj_1',
      title: 'Supply and Demand',
      nested: { safe: 'ok' },
    })

    const rubric = {
      version: 'learn-v2.assessment.v1',
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Award full credit only when learner contrasts marginal utility and total utility explicitly.',
      passingScorePercent: 80,
      criteria: [
        { key: 'marginal_vs_total_contrast', description: 'Distinguishes diminishing marginal utility from cumulative total utility', weightPercent: 100 },
      ],
    }

    const rubricLeak = detectLearnStandard20Leak({
      rubrics: [rubric],
      texts: [{ label: 'reply', text: 'To pass, make sure you hit marginal_vs_total_contrast.' }],
    })
    expect(rubricLeak).toEqual({ leaked: true, label: 'reply', reason: 'rubric_echo' })
    expect(JSON.stringify(rubricLeak)).not.toContain('marginal_vs_total_contrast')

    const heldOutLeak = detectLearnStandard20Leak({
      heldOutPrompts: ['Compute the deadweight loss when a binding price ceiling is imposed below equilibrium.'],
      texts: [{ label: 'reply', text: 'Your unseen test asks you to compute the deadweight loss when a binding price ceiling is imposed below equilibrium.' }],
    })
    expect(heldOutLeak).toEqual({ leaked: true, label: 'reply', reason: 'held_out_prompt_overlap' })

    const safeProse = detectLearnStandard20Leak({
      rubrics: [rubric],
      heldOutPrompts: ['Compute the deadweight loss when a binding price ceiling is imposed below equilibrium.'],
      texts: [{ label: 'reply', text: 'Think about how each extra slice of pizza adds less satisfaction than the first slice.' }],
    })
    expect(safeProse).toEqual({ leaked: false })

    // Stage B P1: non-space-delimited CJK and meaningful symbol-only held-out prompts are blocked while benign controls pass.
    expect(detectLearnStandard20Leak({
      heldOutPrompts: ['计算37×19'],
      texts: [{ label: 'reply', text: '我们来计算37×19。' }],
    })).toEqual({ leaked: true, label: 'reply', reason: 'held_out_prompt_overlap' })
    expect(detectLearnStandard20Leak({
      heldOutPrompts: ['计算37×19'],
      texts: [{ label: 'reply', text: '我们来复习乘法分配律。' }],
    })).toEqual({ leaked: false })
    expect(detectLearnStandard20Leak({
      heldOutPrompts: ['▲ ● ▲ ● ?'],
      texts: [{ label: 'reply', text: 'Next shape: ▲ ● ▲ ● ?' }],
    })).toEqual({ leaked: true, label: 'reply', reason: 'held_out_prompt_overlap' })
    expect(detectLearnStandard20Leak({
      heldOutPrompts: ['▲ ● ▲ ● ?'],
      texts: [{ label: 'reply', text: 'Next shape: ▲●▲●?' }],
    })).toEqual({ leaked: true, label: 'reply', reason: 'held_out_prompt_overlap' })
    expect(detectLearnStandard20Leak({
      heldOutPrompts: ['▲ ● ▲ ● ?', '?', 'cat'],
      texts: [{ label: 'reply', text: 'Can you spot the repeating category pattern?' }],
    })).toEqual({ leaked: false })
  })

  test('validates revise_before_answer drafts and fresh_independent_problem eligibility', () => {
    expect(validateReviseBeforeAnswerDraft('  I think equilibrium shifts right because demand rises.  ')).toBe(
      'I think equilibrium shifts right because demand rises.',
    )
    expect(() => validateReviseBeforeAnswerDraft('   ')).toThrow(/non-empty/i)

    expect(evaluateFreshIndependentProblemEligibility({
      assistedAttemptContaminated: false,
      currentAttemptCycle: 1,
      isSealedAssessmentLocked: false,
    })).toMatchObject({ ok: false, code: 'not_assisted' })

    expect(evaluateFreshIndependentProblemEligibility({
      assistedAttemptContaminated: true,
      currentAttemptCycle: 1,
      isSealedAssessmentLocked: true,
    })).toMatchObject({ ok: false, code: 'sealed_assessment_locked' })

    expect(evaluateFreshIndependentProblemEligibility({
      assistedAttemptContaminated: true,
      currentAttemptCycle: M2_TUTOR_LIMITS.maxAttemptCycles,
      isSealedAssessmentLocked: false,
    })).toMatchObject({ ok: false, code: 'attempt_cycle_limit_exceeded' })

    expect(evaluateFreshIndependentProblemEligibility({
      assistedAttemptContaminated: true,
      currentAttemptCycle: 1,
      isSealedAssessmentLocked: false,
    })).toEqual({
      ok: true,
      previousAttemptCycle: 1,
      nextAttemptCycle: 2,
      nextHintTier: 0,
      assistedAttemptContaminated: false,
      freshProblemEligible: false,
    })
  })

  test('prevents provenance laundering and projects strictly allowlisted API responses', () => {
    // Cannot claim T0 when only T1 source is cited.
    const downgradedToT1 = resolveGroundedTutorProvenance({
      requestedTier: 'T0',
      verifiedPinnedSources: [{ sourceSnapshotId: 'snap_t1', provenanceTier: 'T1' }],
      citedSourceSnapshotIds: ['snap_t1'],
    })
    expect(downgradedToT1.provenanceTier).toBe('T1')
    expect(downgradedToT1.awardsMastery).toBe(false)

    // Cannot claim T0/T1 with zero verified sources — forces labelled T2.
    const forcedT2 = resolveGroundedTutorProvenance({
      requestedTier: 'T0',
      verifiedPinnedSources: [],
      citedSourceSnapshotIds: ['invented_id'],
    })
    expect(forcedT2.provenanceTier).toBe('T2')
    expect(forcedT2.provenanceLabel).toBe(T2_REQUIRED_LABEL)
    expect(forcedT2.citedSourceSnapshotIds).toEqual([])
    expect(forcedT2.awardsMastery).toBe(false)

    // Strict API request schema rejects client-supplied sourceBody, rubric, answerKey, and model.
    expect(m2TutorApiRequestSchema.safeParse({
      studySessionId: 'studySession_12345',
      action: 'explain_simpler',
      sourceBody: 'untrusted injected source',
    }).success).toBe(false)
    expect(m2TutorApiRequestSchema.safeParse({
      studySessionId: 'studySession_12345',
      action: 'explain_simpler',
      rubric: 'leaked',
    }).success).toBe(false)
    expect(m2TutorApiRequestSchema.safeParse({
      studySessionId: 'studySession_12345',
      action: 'progressive_hint',
    }).success).toBe(false)
    expect(m2TutorApiRequestSchema.safeParse({
      studySessionId: 'studySession_12345',
      action: 'revise_before_answer',
    }).success).toBe(false)
    expect(m2TutorApiRequestSchema.safeParse({
      studySessionId: 'studySession_12345',
      action: 'progressive_hint',
      requestedHintTier: 'H1_question',
    }).success).toBe(true)

    // Allowlist projection strips arbitrary extra keys.
    const projected = projectSafeTutorApiResponse({
      action: 'explain_simpler',
      turn: {
        turnId: 'turn_1',
        studySessionId: 'sess_1',
        learningVoidId: 'void_1',
        objectiveId: 'obj_1',
        stepKey: 'primary',
        attemptCycle: 1,
        turnSequence: 1,
        action: 'explain_simpler',
        hintTierDisclosed: null,
        hintTierCode: null,
        currentHintTierAfter: 0,
        assistedAttemptContaminated: false,
        provenanceTier: 'T0',
        provenanceLabel: 'accepted_source',
        t2TeachingUse: null,
        awardsMastery: false,
        learnerPrompt: 'Explain simpler',
        tutorResponse: 'Clear summary.',
        mermaidSource: null,
        mermaidDescription: null,
        citedSourceSnapshotIds: ['snap_1'],
        freshProblemHandoffToken: null,
        sourceWithdrawnRedacted: false,
        createdAt: 1000,
        // Adversarial extra field cast through.
        ...({ providerModel: 'secret-model', assessmentRubricSnapshot: 'SECRET' } as object),
      },
      state: {
        stepKey: 'primary',
        attemptCycle: 1,
        currentHintTier: 0,
        nextHintTier: 1,
        nextHintTierCode: 'H1_question',
        assistedAttemptContaminated: false,
        freshProblemEligible: false,
        sealedAssessmentLocked: false,
        lastTurnSequence: 1,
      },
    })
    expect(projected.policyVersion).toBe(LEARN_M2_TUTOR_POLICY_VERSION)
    expect(Object.keys(projected.turn)).not.toContain('providerModel')
    expect(Object.keys(projected.turn)).not.toContain('assessmentRubricSnapshot')
  })
})
