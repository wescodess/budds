import { describe, expect, test } from 'vitest'
import { ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION } from './adaptive-controlled-feedback'
import { LEARN_V2_REMEDIAL_CAUSE_VERSION } from './learn-v2-mastery-v2'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from './learn-v2-scheduling'
import {
  LEARN_RICH_CONTENT_LIMITS,
  LEARN_RICH_CONTENT_VERSION,
  LEARN_RICH_RENDERING_CONTRACT,
  canonicalLearnRichContentText,
  learnRichContentToPlainText,
  parseAndValidateLearnMarkdown,
  validateLearnLink,
  validateLearnMarkdownAst,
  validateLearnMermaid,
  validateLearnRichContent,
} from './learn-rich-content'
import {
  LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  LEARN_V2_LEARNER_BRIEF_LIMITS,
  LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS,
  buildLearnerBrief,
  computeFrozenGenerationInputDigest,
  computeGenerationCommandIntentDigest,
  containsProtectedGenerationContent,
  deriveOpaqueAssessmentCriterionId,
  deriveRemediationDirective,
  evaluateGenerationReconciliationPolicy,
  evaluateLearnerBriefFreshness,
  learnBriefWorkloadSchema,
  learnExecutionPurposeBranchSchema,
  learnLearnerBriefSchema,
  learnTeachingPurposeBranchSchema,
  sha256LearnDigest,
  validateLearnGenerationProviderPayload,
} from './learn-v2-learner-brief'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  canReleaseSurfaceAtStage,
  learnFormativeSlotTargetPinsSchema,
  learnSessionStageDeliveryStateSchema,
  resolveFormativeStageReadiness,
} from './learn-v2-formative'
import {
  LEARN_V2_OBSOLETE_GENERATED_KINDS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SESSION_CONTENT_VERSION,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  learnV2TeachingCandidateFailureReason,
  normalizeLearnV2SessionContentV2ProviderOutput,
  validateLearnV2PublicationVerification,
  validateLearnV2SessionContentCandidate,
  validateLearnV2TeachingCandidateV2,
  validateLearnV2Utf16RangePartition,
} from './learn-v2-session-content'
import {
  learnCanvasTeachingProjectionSchema,
  learnPublicClaimSchema,
  learnPublicComparisonGuideSchema,
  learnPublicFadedPracticeGuideSchema,
  learnPublicFadedPracticePromptSchema,
  learnPublicTeachingSurfaceSchema,
  learnPublicWithheldSurfaceSchema,
  learnTodayTeachingProjectionSchema,
  projectLearnTeachingForPlayer,
} from './learn-v2-teaching-api'
import { validateAdaptiveActivityPrimitive } from './learn-adaptive-activity-registry'
import {
  ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION,
  ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION,
  resolveRichAdaptiveActivityRenderer,
  validateRichAdaptiveActivityPrimitive,
  validateRichAdaptiveActivityPrimitiveSequence,
} from './learn-adaptive-rich-activity'
import {
  FIXTURE_IDS,
  buildAllTeachingApiFixtures,
  createLegacyBaselineCandidateV1,
  createPassingVerificationEnvelope,
  createRichT0TeachingCandidateV2,
  createTeachingOnlyLowerTierCandidateV2,
} from '../tests/fixtures/learn-v2-teaching-contracts'
import type { Id } from '../convex/_generated/dataModel'

describe('Phase D3 rich content validator and deterministic plain-text projection', () => {
  test('accepts allowed Markdown constructs, tables, code fences, and safe external links', () => {
    const body = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'markdown' as const,
          source: [
            '### Conservation Summary',
            '',
            'Momentum uses **mass** and *velocity* (`p = m * v`).',
            '',
            '- Closed boundary',
            '- Zero net external force',
            '',
            '| Quantity | Unit |',
            '| --- | --- |',
            '| Mass | kg |',
            '| Velocity | m/s |',
            '',
            '```python',
            'p = m * v',
            '```',
            '',
            '```unknownlang',
            'plain fallback text',
            '```',
            '',
            'See [NIST reference](https://physics.nist.gov/cuu/Units/).',
          ].join('\n'),
          claimOrders: [0],
        },
        {
          kind: 'mermaid' as const,
          source: 'sequenceDiagram\n  participant A as Glider A\n  participant B as Glider B\n  A->>B: Transfers momentum',
          description: 'Sequence diagram showing Glider A transferring momentum to Glider B during contact.',
          claimOrders: [0],
        },
      ],
    }

    const result = validateLearnRichContent(body, {
      allowedClaimOrders: [0],
      forbiddenOrigins: ['https://app.budds.example'],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.stats.diagramCount).toBe(1)
    expect(result.stats.claimOrdersUnion).toEqual([0])

    const canonical = canonicalLearnRichContentText(result.value)
    const plain = learnRichContentToPlainText(result.value)
    expect(canonical).toContain('### Conservation Summary')
    expect(canonical).toContain('sequenceDiagram')
    expect(plain).not.toContain('###')
    expect(plain).not.toContain('sequenceDiagram')
    expect(plain).toContain('Conservation Summary')
    expect(plain).toContain('Glider A transferring momentum to Glider B')
    expect(plain).toContain('p = m * v')
    expect(plain).toContain('https://physics.nist.gov/cuu/Units/')
  })

  test('rejects unsafe Markdown constructs (HTML, MDC, bindings, frontmatter, images, H1/H2, depth > 8)', () => {
    const cases: Array<[string, string]> = [
      ['raw HTML', '<script>alert(1)</script>'],
      ['inline HTML', 'Hello <img src=x onerror=alert(1)>'],
      ['markdown image', '![diagram](https://example.com/a.png)'],
      ['MDC component', '::callout\nInjected\n::'],
      ['inline MDC', ':badge[danger]'],
      ['Vue binding', 'Result is {{ secretKey }}'],
      ['attribute extension', 'Paragraph text {.danger #x}'],
      ['frontmatter', '---\ntitle: injected\n---\nBody'],
      ['H1 heading', '# Top level heading'],
      ['H2 heading', '## Page section heading'],
      ['unclosed fence', '```js\nconst a = 1'],
      ['deep blockquotes > 8', '> > > > > > > > > too deep'],
    ]
    for (const [label, source] of cases) {
      const parsed = parseAndValidateLearnMarkdown(source)
      expect(parsed.ok, label).toBe(false)
    }
  })

  test('rejects unsafe, relative, credentialed, encoded, and same-origin links', () => {
    const badUrls = [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'blob:https://example.com/123',
      'file:///etc/passwd',
      'java&#x73;cript:alert(1)',
      '%6aavascript:alert(1)',
      '/internal/route',
      '//protocol-relative.example/path',
      '#local-fragment',
      'https://user:pass@example.com/doc',
      'https://app.budds.example/learn',
      'https://example.com/\u0007bell',
    ]
    for (const url of badUrls) {
      const res = validateLearnLink(url, { forbiddenOrigins: ['https://app.budds.example'] })
      expect(res.ok, url).toBe(false)
    }
    expect(validateLearnLink('https://example.org/docs?q=1', { forbiddenOrigins: ['https://app.budds.example'] }).ok).toBe(true)
  })

  test('validates static Mermaid grammar and rejects directives, clicks, styles, HTML, unsupported families, and limits', () => {
    expect(validateLearnMermaid('flowchart TD\n  A[Input] --> B[Output]', 'Flowchart from Input to Output.').ok).toBe(true)

    const invalidMermaid: Array<[string, string, string | undefined]> = [
      ['unsupported family', 'gantt\n  title Plan', 'A gantt chart.'],
      ['init directive', '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n  A --> B', 'Init directive.'],
      ['YAML frontmatter', '---\nconfig:\n  theme: dark\n---\nflowchart LR\n  A --> B', 'Frontmatter.'],
      ['click callback', 'flowchart LR\n  A --> B\n  click A "https://evil.example"', 'Click handler.'],
      ['style statement', 'flowchart LR\n  A --> B\n  style A fill:#f00', 'Authored style.'],
      ['classDef statement', 'flowchart LR\n  classDef red fill:#f00\n  A --> B', 'ClassDef.'],
      ['HTML label', 'flowchart LR\n  A[<b>Bold</b>] --> B[End]', 'HTML label.'],
      ['missing description', 'flowchart LR\n  A --> B', '   '],
      ['unbalanced subgraph', 'flowchart LR\n  subgraph One\n  A --> B', 'Unclosed subgraph.'],
    ]
    for (const [label, source, description] of invalidMermaid) {
      const res = validateLearnMermaid(source, description)
      expect(res.ok, label).toBe(false)
    }

    // Entity limit (> 32)
    const tooManyEntities = ['flowchart LR', ...Array.from({ length: 33 }, (_, i) => `  N${i}[Node ${i}]`)].join('\n')
    expect(validateLearnMermaid(tooManyEntities, 'Too many nodes.').ok).toBe(false)

    // Edge limit (> 64)
    const tooManyEdges = ['flowchart LR', ...Array.from({ length: 65 }, (_, i) => `  N${i % 10} --> N${(i + 1) % 10}`)].join('\n')
    expect(validateLearnMermaid(tooManyEdges, 'Too many edges.').ok).toBe(false)

    // Diagram count ceiling (> 2 per body, > 4 per session)
    const diagram = {
      kind: 'mermaid' as const,
      source: 'flowchart LR\n  A[One] --> B[Two]',
      description: 'Flow from One to Two.',
      claimOrders: [],
    }
    expect(validateLearnRichContent({ version: LEARN_RICH_CONTENT_VERSION, segments: [diagram, diagram, diagram] }).ok).toBe(false)
    expect(validateLearnRichContent(
      { version: LEARN_RICH_CONTENT_VERSION, segments: [diagram, diagram] },
      { existingSessionDiagramCount: 3 },
    ).ok).toBe(false)

    // Unpaired surrogate & prohibited control characters
    expect(validateLearnRichContent({
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown', source: 'Bad \uD800 surrogate', claimOrders: [] }],
    }).ok).toBe(false)
    expect(validateLearnRichContent({
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown', source: 'Bidi override \u202E text', claimOrders: [] }],
    }).ok).toBe(false)
  })
})

describe('Phase D3 Learner Brief, remediation precedence, generation allowlist, freshness, and reconciliation', () => {
  const baseBriefInput = () => ({
    asOfUtcMs: 1_800_000_000_000,
    purpose: 'remediation' as const,
    followUpReason: 'scored_remediation' as const,
    workload: {
      treatment: 'standard' as const,
      effectiveScheduledMinutes: 25,
      calibrationProof: {
        status: 'none' as const,
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        reasonCode: 'standard_workload',
      },
    },
    goal: {
      desiredOutcome: 'Build strong transfer across collision problems.',
      voidTitle: 'Classical Mechanics',
      mode: 'apply' as const,
      desiredDepth: 'working' as const,
      primaryObjective: {
        objectiveId: FIXTURE_IDS.primaryObjectiveId,
        title: 'Apply conservation of momentum',
        capability: 'Compute shared velocity in isolated collisions.',
        depth: 'working' as const,
      },
      originatingThread: null,
    },
    prerequisites: [
      {
        objectiveId: FIXTURE_IDS.retrievalObjectiveId,
        state: 'independent' as const,
        proofAvailability: 'available' as const,
        proofRevision: 1,
        lastPerformanceAt: 1_799_000_000_000,
      },
    ],
    observations: [
      {
        identity: FIXTURE_IDS.applicationSubmissionId,
        targetRole: 'primary' as const,
        isRemedialBasis: true,
        stage: 'application' as const,
        acceptedAt: 1_799_900_000_000,
        gradingStatus: 'scored' as const,
        validityStatus: 'valid' as const,
        assistanceAtSeal: 'unassisted' as const,
        criterionOutcomes: [{ key: 'application', awarded: false }],
        confidence: 3,
      },
    ],
    retrievalTarget: {
      status: 'selected' as const,
      selectionMode: 'explicit_link' as const,
      objectiveId: FIXTURE_IDS.retrievalObjectiveId,
      title: 'Impulse and Momentum Change',
      capability: 'Relate net force duration to momentum change.',
      depth: 'foundational' as const,
      priorDeliveryExposureId: FIXTURE_IDS.priorExposureId,
      priorDeliveredAt: 1_799_000_000_000,
      sourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
    },
    remediation: {
      basisIdentity: FIXTURE_IDS.priorAttemptId,
      cause: {
        version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
        kind: 'unassisted_application_failure' as const,
        attemptId: FIXTURE_IDS.priorAttemptId,
        scorePercent: 50,
        assisted: false,
        failedCriterionKeys: ['application'],
        misconceptionTags: ['calculation_or_unit_error', 'missing_required_step'],
        recordedAt: 1_799_900_000_000,
      },
      taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      scorerVersion: 'learn-v2.scorer.v1',
      priorInstructionPin: null,
      priorContentDigest: sha256LearnDigest('prior-content'),
      priorTeachingMoveRef: 'worked_example_1',
      isMeasurementBasis: false,
      excerpts: {
        causalAnswer: { text: 'I multiplied masses instead of adding them.', sourceDigest: sha256LearnDigest('ans') },
        causalPrompt: { text: 'Find final velocity of coupled railcars.', sourceDigest: sha256LearnDigest('prm') },
        priorExplanation: { text: 'Total momentum stays constant in isolated systems.', sourceDigest: sha256LearnDigest('exp') },
        priorWorkedExample: { text: 'Worked example with two gliders.', sourceDigest: sha256LearnDigest('wrk') },
      },
    },
    preferences: {
      originatingThreadId: FIXTURE_IDS.threadId,
      entries: [
        { key: 'practice_style' as const, value: 'Show step checklists before algebra.', state: 'active' as const, revision: 1 },
        { key: 'representation' as const, value: 'Prefer concise flowcharts.', state: 'active' as const, revision: 2 },
      ],
    },
    caseHistory: [
      {
        caseId: 'case_prior_failed_z',
        digest: sha256LearnDigest('case_prior_failed_z'),
        role: 'causal_failed' as const,
        exposedAt: 1_799_900_000_000,
      },
    ],
    allSourceSnapshotIds: [FIXTURE_IDS.primarySourceId, FIXTURE_IDS.retrievalSourceId],
  })

  test('derives remediation repair strategy in exact taxonomy order and withholds Measurement Item content', () => {
    const standard = deriveRemediationDirective({
      basisAlias: 'att_01',
      failedCriterionKeys: ['application'],
      misconceptionTags: ['calculation_or_unit_error', 'missing_required_step'],
      taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      scorerVersion: 'learn-v2.scorer.v1',
      priorInstructionRef: null,
      recordedAt: 1_799_900_000_000,
      asOfUtcMs: 1_800_000_000_000,
      isMeasurementBasis: false,
    })
    expect(standard.ok).toBe(true)
    if (!standard.ok) return
    // missing_required_step outranks calculation_or_unit_error in ADAPTIVE_MISCONCEPTION_TAGS -> trace_steps
    expect(standard.value.repairStrategy).toBe('trace_steps')
    expect(standard.value.measurementContextWithheld).toBe(false)

    const withheld = deriveRemediationDirective({
      basisAlias: 'att_02',
      failedCriterionKeys: ['invariant'],
      misconceptionTags: ['confused_concepts'],
      taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      scorerVersion: 'learn-v2.scorer.v1',
      priorInstructionRef: {
        contentDigest: sha256LearnDigest('c'),
        contentRevision: 1,
        failedCaseAlias: 'case_01',
        teachingMoveRef: 'move_1',
      },
      recordedAt: 1_799_900_000_000,
      asOfUtcMs: 1_800_000_000_000,
      isMeasurementBasis: true,
    })
    expect(withheld.ok).toBe(true)
    if (!withheld.ok) return
    expect(withheld.value.repairStrategy).toBe('contrast_cases')
    expect(withheld.value.measurementContextWithheld).toBe(true)
    expect(withheld.value.priorInstructionRef?.failedCaseAlias).toBeNull()

    // Brief builder must NEVER include causal answer/prompt text when remediation originates from a Measurement Item
    const input = baseBriefInput()
    input.remediation.isMeasurementBasis = true
    const built = buildLearnerBrief(input)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.brief.remediationDirective?.measurementContextWithheld).toBe(true)
    expect(built.brief.excerpts.causalAnswer).toBeNull()
    expect(built.brief.excerpts.causalPrompt).toBeNull()
    expect(JSON.stringify(built.brief)).not.toContain('I multiplied masses')
    expect(JSON.stringify(built.brief)).not.toContain('coupled railcars')
  })

  test('enforces byte ceiling with exact shedding order (prior_lesson_excerpts -> preference_text -> goal_excerpt)', () => {
    const input = baseBriefInput()
    input.goal.desiredOutcome = 'G'.repeat(550)
    input.remediation.excerpts.priorExplanation = { text: 'E'.repeat(350), sourceDigest: sha256LearnDigest('exp') }
    input.remediation.excerpts.priorWorkedExample = { text: 'W'.repeat(350), sourceDigest: sha256LearnDigest('wrk') }
    const full = buildLearnerBrief(input)
    expect(full.ok).toBe(true)
    if (!full.ok) return

    // Tighten ceiling just below full size so prior_lesson_excerpts sheds first
    const tight1 = buildLearnerBrief(input, { maxBriefUtf8Bytes: full.utf8Bytes - 100 })
    expect(tight1.ok).toBe(true)
    if (tight1.ok) {
      expect(tight1.brief.omissions.map(o => o.field)).toContain('prior_lesson_excerpts')
      expect(tight1.brief.excerpts.priorExplanation).toBeNull()
      expect(tight1.brief.excerpts.priorWorkedExample).toBeNull()
      expect(tight1.brief.preferences.entries.length).toBeGreaterThan(0)
      expect(tight1.brief.goal.desiredOutcome.status).toBe('explicit')
    }

    // Tighten further so preference_text sheds second, then goal_excerpt third
    const tight2 = buildLearnerBrief(input, { maxBriefUtf8Bytes: full.utf8Bytes - 1_100 })
    expect(tight2.ok).toBe(true)
    if (tight2.ok) {
      expect(tight2.brief.omissions.map(o => o.field)).toEqual(['prior_lesson_excerpts', 'preference_text', 'goal_excerpt'])
      expect(tight2.brief.preferences.entries).toEqual([])
      expect(tight2.brief.goal.desiredOutcome).toEqual({ status: 'omitted', reason: 'byte_budget_overflow' })
    }

    // Impossibly tiny ceiling fails closed with generation_input_too_large
    const impossible = buildLearnerBrief(input, { maxBriefUtf8Bytes: 128 })
    expect(impossible.ok).toBe(false)
    if (!impossible.ok) expect(impossible.errorCode).toBe('generation_input_too_large')

    // Workload separation & purpose separation: calibration_compact requires valid_compact proof; test-only branch forbids teaching brief
    expect(() => learnBriefWorkloadSchema.parse({
      treatment: 'calibration_compact',
      effectiveScheduledMinutes: 15,
      calibrationProof: { status: 'none', policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION, reasonCode: 'missing' },
    })).toThrow()
    expect(() => learnExecutionPurposeBranchSchema.parse({
      branch: 'assessment_test_only',
      purpose: { kind: 'calibration' },
      teachingBriefSupplied: true,
    })).toThrow()
  })

  test('blocks protected content in generation payload allowlist and enforces 48,000-byte ceiling', () => {
    const built = buildLearnerBrief(baseBriefInput())
    expect(built.ok).toBe(true)
    if (!built.ok) return

    const primaryAlias = built.sourceAliases[FIXTURE_IDS.primarySourceId]!
    const retrievalAlias = built.sourceAliases[FIXTURE_IDS.retrievalSourceId]!
    const separatedBrief = {
      ...built.brief,
      recentObservations: built.brief.recentObservations.map(obs =>
        obs.targetRole === 'primary' ? { ...obs, criterionOutcomes: [] } : obs),
      remediationDirective: built.brief.remediationDirective
        ? {
            ...built.brief.remediationDirective,
            failedCriterionKeys: built.brief.remediationDirective.failedCriterionKeys.map(key =>
              deriveOpaqueAssessmentCriterionId({
                objectiveId: FIXTURE_IDS.primaryObjectiveId,
                assessmentContractDigest: sha256LearnDigest('v1-contract'),
                criterionKey: key,
              })),
          }
        : null,
    }
    const validPayload = {
      policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      purpose: 'remediation' as const,
      workload: 'standard' as const,
      brief: separatedBrief,
      primarySources: [
        {
          alias: primaryAlias,
          excerpt: 'Total linear momentum remains constant in a closed system.',
          excerptDigest: sha256LearnDigest('Total linear momentum remains constant in a closed system.'),
        },
      ],
      retrievalSources: [
        {
          alias: retrievalAlias,
          excerpt: 'Impulse equals net force multiplied by contact duration.',
          excerptDigest: sha256LearnDigest('Impulse equals net force multiplied by contact duration.'),
        },
      ],
      assessmentContract: {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: 'Respond in a short text answer.' as const,
      },
    }

    const ok = validateLearnGenerationProviderPayload(validPayload)
    expect(ok.allowed).toBe(true)

    // Protected content (email) is rejected
    const withEmail = {
      ...validPayload,
      primarySources: [{
        ...validPayload.primarySources[0]!,
        excerpt: 'Contact learner@private.example for solutions.',
      }],
    }
    const blockedEmail = validateLearnGenerationProviderPayload(withEmail)
    expect(blockedEmail.allowed).toBe(false)
    if (!blockedEmail.allowed) expect(blockedEmail.code).toBe('protected_payload_blocked')

    // Exceeding 32,000-char source excerpt / 48,000-byte ceiling is rejected
    const oversized = {
      ...validPayload,
      primarySources: Array.from({ length: 14 }, (_, i) => ({
        alias: `src_${String(i + 10).padStart(2, '0')}`,
        excerpt: 'X'.repeat(3_900),
        excerptDigest: sha256LearnDigest(`X-${i}`),
      })),
    }
    const blockedSize = validateLearnGenerationProviderPayload(oversized)
    expect(blockedSize.allowed).toBe(false)
    if (!blockedSize.allowed) expect(blockedSize.code).toBe('generation_input_too_large')
  })

  test('separates command-intent digest from frozen execution input digest and enforces freshness & reconciliation', () => {
    const intentA = computeGenerationCommandIntentDigest({
      studySessionId: FIXTURE_IDS.studySessionId,
      blueprintRevisionId: FIXTURE_IDS.blueprintRevisionId,
      studyPlanRevisionId: FIXTURE_IDS.studyPlanRevisionId,
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      basisAttemptId: null,
      originatingThreadId: null,
    })
    const d = sha256LearnDigest('pin')
    const exec1 = computeFrozenGenerationInputDigest({
      briefDigest: sha256LearnDigest('brief-1'),
      sourceManifestDigest: d,
      primaryObjectiveDigest: d,
      retrievalObjectiveDigest: null,
      assessmentContractDigest: d,
      voidRevision: 1,
      blueprintRecordRevision: 1,
      planRecordRevision: 1,
      sessionRevision: 1,
      responseVersionPinsDigest: d,
      readinessProofDigest: d,
      calibrationProofDigest: d,
      preferenceRevisionDigest: d,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      treatmentEpochDigest: null,
      generatorVersion: 'gen.v2',
      schemaVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      promptVersion: 'prompt.v2',
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      providerModel: 'openrouter/model-a',
      payloadPolicyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
    })
    const exec2 = computeFrozenGenerationInputDigest({
      briefDigest: sha256LearnDigest('brief-2'),
      sourceManifestDigest: d,
      primaryObjectiveDigest: d,
      retrievalObjectiveDigest: null,
      assessmentContractDigest: d,
      voidRevision: 1,
      blueprintRecordRevision: 1,
      planRecordRevision: 1,
      sessionRevision: 1,
      responseVersionPinsDigest: d,
      readinessProofDigest: d,
      calibrationProofDigest: d,
      preferenceRevisionDigest: d,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      treatmentEpochDigest: null,
      generatorVersion: 'gen.v2',
      schemaVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      promptVersion: 'prompt.v2',
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      providerModel: 'openrouter/model-a',
      payloadPolicyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
    })
    expect(intentA).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(exec1).not.toBe(exec2)

    const stale = evaluateLearnerBriefFreshness({
      snapshotStatus: 'frozen',
      purpose: 'remediation',
      frozenCatalogRevision: 1,
      currentCatalogRevision: 2,
      frozenHistoryWatermark: 'wm-1',
      currentHistoryWatermark: 'wm-2',
      authorityCurrent: true,
      remediationResolvedLater: true,
      dependencyCount: 2,
      dependencies: [
        { dependencyKind: 'source_snapshot', invalidated: true, purged: true, revisionMatches: false, digestMatches: false },
        { dependencyKind: 'response', invalidated: true, purged: true, revisionMatches: false, digestMatches: false },
      ],
    })
    expect(stale.status).toBe('stale')
    expect(stale.reasonCodes).toEqual(expect.arrayContaining([
      'catalog_revision_changed',
      'history_watermark_changed',
      'remediation_obsolete',
      'source_dependency_purged',
      'response_dependency_purged',
    ]))

    // Legacy provider_outcome_reviewed_no_candidate shortcut is strictly forbidden without reconciliation record
    const shortcut = evaluateGenerationReconciliationPolicy({
      stage: 'generator_dispatched',
      outcome: 'unknown_outcome',
      attemptsUsed: 1,
      reconciliationRecordDigest: null,
      requestedNewIdempotencyKey: false,
      requestedShortcutReason: 'provider_outcome_reviewed_no_candidate',
    })
    expect(shortcut).toMatchObject({ action: 'block_terminal', reasonCode: 'shortcut_forbidden' })

    // Unknown post-dispatch outcome requires reconciliation
    const needsReconcile = evaluateGenerationReconciliationPolicy({
      stage: 'verifier_dispatched',
      outcome: 'unknown_outcome',
      attemptsUsed: 1,
      reconciliationRecordDigest: null,
      requestedNewIdempotencyKey: false,
      requestedShortcutReason: null,
    })
    expect(needsReconcile).toMatchObject({ action: 'block_reconciliation_required', reasonCode: 'reconciliation_required' })

    // New idempotency key cannot reset exhausted attempt budget
    const budget = evaluateGenerationReconciliationPolicy({
      stage: 'pre_dispatch',
      outcome: 'definitive_failure',
      attemptsUsed: LEARN_V2_LEARNER_BRIEF_LIMITS.maxLeaseAttempts,
      reconciliationRecordDigest: null,
      requestedNewIdempotencyKey: true,
      requestedShortcutReason: null,
    })
    expect(budget).toMatchObject({ action: 'block_terminal', reasonCode: 'key_cannot_reset_budget' })
  })
})

describe('Phase D3 formative practice contracts and response-gated release boundaries', () => {
  test('enforces ungraded reference_comparison/not_evaluated pins and teach_back seal invariant', () => {
    const validPin = learnFormativeSlotTargetPinsSchema.parse({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      stage: 'teach_back',
      slotKey: 'teach-back-1',
      blockId: 'block-tb-1',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      targetRole: 'primary_objective',
      promptSurfaceRole: 'teach_back_prompt',
      guideSurfaceRole: 'teach_back_guide',
      promptDigest: sha256LearnDigest('prompt'),
      promptRevision: 1,
      guideDigest: sha256LearnDigest('guide'),
      guideRevision: 1,
      responseFormatVersion: 'learn-v2.response-format.v1',
      deliveryExposureId: FIXTURE_IDS.priorExposureId,
      revision: 1,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      confidenceRequested: false,
      requiresApplicationSealedBeforeGuide: true,
    })
    expect(validPin.feedbackMode).toBe('reference_comparison')

    // Rejects teach_back pin with requiresApplicationSealedBeforeGuide: false
    expect(() => learnFormativeSlotTargetPinsSchema.parse({
      ...validPin,
      requiresApplicationSealedBeforeGuide: false,
    })).toThrow()

    // Rejects grading attempt on formative stage
    expect(() => learnFormativeSlotTargetPinsSchema.parse({
      ...validPin,
      evaluationStatus: 'graded',
    })).toThrow()

    // Rejects releasing teach_back guide before independent application is sealed
    expect(() => learnSessionStageDeliveryStateSchema.parse({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      currentStage: 'teach_back',
      retrievalApplicability: 'not_applicable_no_prior_teaching',
      activeTestOpen: false,
      applicationSealed: false,
      stages: {
        retrieval: { status: 'not_applicable' },
        prediction: { status: 'pending_delivery' },
        practice: { status: 'pending_delivery' },
        teach_back: {
          status: 'response_accepted_guide_released',
          responseSlotId: FIXTURE_IDS.teachBackSlotId,
          submissionId: FIXTURE_IDS.teachBackSubmissionId,
          guideReleasedAt: 1_800_000_050_000,
        },
      },
    })).toThrow()

    // No-prior-teaching creates no retrieval task; unknown history remains unknown
    const noPrior = resolveFormativeStageReadiness({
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
    }, 'retrieval')
    expect(noPrior).toMatchObject({ kind: 'not_applicable', guideReleased: false, reasonCode: 'retrieval_not_applicable' })

    const unknown = resolveFormativeStageReadiness({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      currentStage: 'prediction',
      retrievalApplicability: 'retrieval_target_unknown',
      activeTestOpen: false,
      applicationSealed: false,
      stages: {
        retrieval: { status: 'blocked_unknown_target' },
        prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
        practice: { status: 'pending_delivery' },
        teach_back: { status: 'awaiting_application_seal' },
      },
    }, 'retrieval')
    expect(unknown).toMatchObject({ kind: 'blocked', guideReleased: false, reasonCode: 'retrieval_target_unknown' })

    expect(canReleaseSurfaceAtStage('explanation_body', {
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      currentStage: 'independent_application',
      retrievalApplicability: 'selected',
      activeTestOpen: true,
      applicationSealed: false,
      stages: {
        retrieval: { status: 'withheld_test_open' },
        prediction: { status: 'withheld_test_open' },
        practice: { status: 'withheld_test_open' },
        teach_back: { status: 'withheld_test_open' },
      },
    })).toEqual({ allowed: false, reasonCode: 'test_open' })
  })
})

describe('Phase D3 composed session-content.v2, UTF-16 partitions, obsolete kinds, tiers, and verification', () => {
  test('stops obsolete generated kinds in v2 while retaining strict v1', () => {
    // Strict v1 still requires all 10 blocks including objective, misconception_feedback, next_review
    const v1 = createLegacyBaselineCandidateV1()
    expect(v1.version).toBe(LEARN_V2_SESSION_CONTENT_VERSION)
    expect(v1.blocks.map(b => b.kind)).toEqual(expect.arrayContaining([...LEARN_V2_OBSOLETE_GENERATED_KINDS]))
    expect(() => validateLearnV2SessionContentCandidate({
      ...v1,
      blocks: v1.blocks.filter(b => b.kind !== 'objective'),
    }, [FIXTURE_IDS.primarySourceId])).toThrow()

    // v2 explicitly rejects all three obsolete kinds in normalization and validation
    for (const obsolete of LEARN_V2_OBSOLETE_GENERATED_KINDS) {
      expect(() => normalizeLearnV2SessionContentV2ProviderOutput(
        { surfaces: [{ role: obsolete }] },
        {},
        null,
      )).toThrow(/Obsolete generated kind/)
      try {
        normalizeLearnV2SessionContentV2ProviderOutput({ blocks: [{ kind: obsolete }] }, {}, null)
      }
      catch (error) {
        expect(learnV2TeachingCandidateFailureReason(error)).toBe('obsolete_generated_kind_forbidden')
      }
    }
  })

  test('enforces complete UTF-16 range partitions with zero gaps, overlaps, or split surrogate pairs', () => {
    const emojiText = 'Rocket 🚀 launches.'
    // 'Rocket ' = 7 units, 🚀 = 2 UTF-16 code units (indices 7..9), ' launches.' = 10 units -> total 19
    expect(emojiText.length).toBe(19)
    expect(validateLearnV2Utf16RangePartition(emojiText, [
      { startCodeUnit: 0, endCodeUnit: 9, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: 9, endCodeUnit: 19, kind: 'assertion', claimOrders: [0] },
    ], { maxClaimOrder: 0 })).toHaveLength(2)

    // Splitting 🚀 at code unit 8 fails closed
    expect(() => validateLearnV2Utf16RangePartition(emojiText, [
      { startCodeUnit: 0, endCodeUnit: 8, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: 8, endCodeUnit: 19, kind: 'assertion', claimOrders: [0] },
    ], { maxClaimOrder: 0 })).toThrow(/splits a UTF-16 surrogate pair/)

    // Gap fails closed
    expect(() => validateLearnV2Utf16RangePartition('Hello world', [
      { startCodeUnit: 0, endCodeUnit: 5, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: 6, endCodeUnit: 11, kind: 'nonfactual_instruction', claimOrders: [] },
    ], { maxClaimOrder: 0 })).toThrow(/gap or overlap/)

    // Assertion with empty claims or instruction with non-empty claims fails closed
    expect(() => validateLearnV2Utf16RangePartition('Fact.', [
      { startCodeUnit: 0, endCodeUnit: 5, kind: 'assertion', claimOrders: [] },
    ], { maxClaimOrder: 0 })).toThrow()
    expect(() => validateLearnV2Utf16RangePartition('Read.', [
      { startCodeUnit: 0, endCodeUnit: 5, kind: 'nonfactual_instruction', claimOrders: [0] },
    ], { maxClaimOrder: 0 })).toThrow()
  })

  test('rejects mixed-tier laundering, failed-case reuse on remediation, and leaked faded practice final step', () => {
    const candidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'selected' })
    expect(candidate.version).toBe(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION)

    // Reuse failed case alias -> rejected
    const reusedFailedCase = structuredClone(candidate)
    reusedFailedCase.surfaces.find(s => s.role === 'worked_example_body')!.caseAlias = 'case_prior_failed_z'
    reusedFailedCase.surfaceManifestDigest = computeSurfaceManifestDigest(reusedFailedCase.surfaces)
    expect(() => validateLearnV2TeachingCandidateV2(reusedFailedCase, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/failed case alias/)

    // Mixed-tier laundering: T0 explanation referencing a T2 claim -> rejected
    const mixedTier = structuredClone(candidate)
    mixedTier.claims[1] = {
      ...mixedTier.claims[1]!,
      provenanceTier: 'T2_illustrative_synthesis',
      supportSourceSnapshotIds: [],
      t1Attribution: null,
    }
    expect(() => validateLearnV2TeachingCandidateV2(mixedTier, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/tier_policy_failed/)

    // Lower-tier teaching-only candidate is valid with assessmentEligibility: ineligible_no_t0
    const lowerTier = createTeachingOnlyLowerTierCandidateV2()
    expect(lowerTier.teachingAvailability).toBe('teaching_only_t1_t2')
    expect(lowerTier.assessmentEligibility).toBe('ineligible_no_t0')
    expect(lowerTier.assessmentRubric).toBeNull()
  })

  test('validates composed publication verification receipt and rejects unknown, sub-0.8, stale, and oversized verifier requests', () => {
    const candidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'selected' })
    const primaryExcerptDigest = sha256LearnDigest('primary-excerpt')
    const retrievalExcerptDigest = sha256LearnDigest('retrieval-excerpt')
    const evidence = new Map<string, { sourceExcerptId: string, excerptDigest: string }>([
      [FIXTURE_IDS.primarySourceId, { sourceExcerptId: FIXTURE_IDS.primaryExcerptId, excerptDigest: primaryExcerptDigest }],
      [FIXTURE_IDS.retrievalSourceId, { sourceExcerptId: FIXTURE_IDS.retrievalExcerptId, excerptDigest: retrievalExcerptDigest }],
    ])
    const requestDigest = sha256LearnDigest('frozen-verifier-request')
    const envelope = createPassingVerificationEnvelope(candidate, { verifierRequestDigest: requestDigest, evidence })

    const receipt = validateLearnV2PublicationVerification(envelope, candidate, {
      evidence,
      expectedVerifierRequestDigest: requestDigest,
      verifierRequestUtf8Bytes: 12_000,
    })
    expect(receipt.version).toBe(LEARN_V2_PROSE_COVERAGE_VERSION)
    expect(receipt.retrievalTargetVerified).toBe(true)
    expect(receipt.remediationChangeVerified).toBe(true)
    expect(receipt.surfaceVerdictCount).toBe(candidate.surfaces.length)

    // Oversized verifier request (> 48,000 bytes)
    expect(() => validateLearnV2PublicationVerification(envelope, candidate, {
      evidence,
      expectedVerifierRequestDigest: requestDigest,
      verifierRequestUtf8Bytes: 48_001,
    })).toThrow(/verification_input_too_large/)

    // Unknown coverage verdict blocks with prose_coverage_unverified
    const unknownEnvelope = structuredClone(envelope)
    unknownEnvelope.surfaceVerdicts[0]!.decision = 'unknown'
    try {
      validateLearnV2PublicationVerification(unknownEnvelope, candidate, {
        evidence,
        expectedVerifierRequestDigest: requestDigest,
        verifierRequestUtf8Bytes: 12_000,
      })
      expect.unreachable()
    }
    catch (error) {
      expect(learnV2TeachingCandidateFailureReason(error)).toBe('prose_coverage_unverified')
    }

    // Sub-0.8 coverage confidence fails with prose_coverage_failed
    const lowConf = structuredClone(envelope)
    lowConf.surfaceVerdicts[0]!.confidence = 0.79
    try {
      validateLearnV2PublicationVerification(lowConf, candidate, {
        evidence,
        expectedVerifierRequestDigest: requestDigest,
        verifierRequestUtf8Bytes: 12_000,
      })
      expect.unreachable()
    }
    catch (error) {
      expect(learnV2TeachingCandidateFailureReason(error)).toBe('prose_coverage_failed')
    }

    // Failed remediation change verdict fails with remediation_change_unverified
    const failedRem = structuredClone(envelope)
    failedRem.remediationChangeVerdict = { decision: 'reject', basisAttemptId: FIXTURE_IDS.priorAttemptId, confidence: 0.9 }
    try {
      validateLearnV2PublicationVerification(failedRem, candidate, {
        evidence,
        expectedVerifierRequestDigest: requestDigest,
        verifierRequestUtf8Bytes: 12_000,
      })
      expect.unreachable()
    }
    catch (error) {
      expect(learnV2TeachingCandidateFailureReason(error)).toBe('remediation_change_unverified')
    }
  })
})

describe('Phase D3 rich adaptive activity registry & renderer contract preserve v1 isolation', () => {
  const evidence = { s1: { integrityState: 'accepted' as const } }
  const richExplanation = {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [
      { kind: 'markdown' as const, source: 'Momentum is **conserved** in isolated collisions.', claimOrders: [] },
      { kind: 'mermaid' as const, source: 'flowchart LR\n  Before[Before] --> After[After]', description: 'Before equals After.', claimOrders: [] },
    ],
  }

  test('admits versioned rich primitives while v1 remains strict plain-text only', () => {
    // v1 rejects rich body objects
    const v1Attempt = validateAdaptiveActivityPrimitive({
      type: 'cited_explanation',
      action: 'continue',
      props: { heading: 'Momentum', explanation: richExplanation, sourceRefs: ['s1'] },
    }, evidence)
    expect(v1Attempt.ok).toBe(false)

    // Rich v1 validates and resolves through resolveRichAdaptiveActivityRenderer
    const rich = validateRichAdaptiveActivityPrimitive({
      type: 'cited_explanation',
      action: 'continue',
      props: { heading: 'Momentum', explanation: richExplanation, sourceRefs: ['s1'] },
    }, evidence)
    expect(rich.ok).toBe(true)
    if (!rich.ok) return
    expect(rich.value.contractVersion).toBe(ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION)
    expect(rich.value.rendererVersion).toBe(ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION)

    const resolved = resolveRichAdaptiveActivityRenderer(rich.value, 'ready_session', evidence)
    expect(resolved.ok).toBe(true)

    // Sequence rejects > 4 total diagrams across primitives
    const twoDiagramBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'mermaid' as const, source: 'flowchart LR\n  A --> B', description: 'A to B.', claimOrders: [] },
        { kind: 'mermaid' as const, source: 'flowchart LR\n  C --> D', description: 'C to D.', claimOrders: [] },
      ],
    }
    const overCap = validateRichAdaptiveActivityPrimitiveSequence([
      { type: 'cited_explanation', action: 'continue', props: { heading: 'One', explanation: twoDiagramBody, sourceRefs: ['s1'] } },
      { type: 'cited_explanation', action: 'continue', props: { heading: 'Two', explanation: twoDiagramBody, sourceRefs: ['s1'] } },
      { type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: richExplanation, responseFormat: 'short_text', assistance: 'none' } },
    ], evidence)
    expect(overCap.ok).toBe(false)
    if (!overCap.ok) expect(overCap.error.code).toBe('oversized_prop')
  })
})

describe('Phase D3 exact API fixtures for Today and Canvas players', () => {
  test('every fixture parses cleanly through strict player schemas and enforces response-gated body & claim withholding', () => {
    const fixtures = buildAllTeachingApiFixtures()

    // Parse all Today fixtures strictly
    for (const fixture of [
      fixtures.today.beforeResponses,
      fixtures.today.afterRetrievalAccepted,
      fixtures.today.afterPredictionAccepted,
      fixtures.today.afterPracticeAccepted,
      fixtures.today.afterAllGuidesReleased,
      fixtures.today.noPriorTeaching,
      fixtures.today.unknownHistory,
      fixtures.today.activeTestOpen,
      fixtures.today.remediation,
      fixtures.today.teachingOnlyLowerTier,
      fixtures.today.legacyBaseline,
      ...Object.values(fixtures.today.unavailableByReason),
    ]) {
      expect(() => learnTodayTeachingProjectionSchema.parse(fixture)).not.toThrow()
    }

    // Parse all Canvas fixtures strictly
    for (const fixture of [
      fixtures.canvas.beforeResponses,
      fixtures.canvas.afterRetrievalAccepted,
      fixtures.canvas.directIndependentApplication,
      fixtures.canvas.afterAllGuidesReleased,
      fixtures.canvas.noPriorTeaching,
      fixtures.canvas.teachingOnlyLowerTier,
      fixtures.canvas.legacyBaseline,
      ...Object.values(fixtures.canvas.unavailableByReason),
    ]) {
      expect(() => learnCanvasTeachingProjectionSchema.parse(fixture)).not.toThrow()
    }

    // All 19 unavailable reasons covered for both players
    expect(Object.keys(fixtures.today.unavailableByReason)).toEqual([...LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS])
    expect(Object.keys(fixtures.canvas.unavailableByReason)).toEqual([...LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS])

    // Before responses: phase-aware disclosure releases ONLY retrieval_prompt and withholds every downstream surface & claim!
    const before = fixtures.today.beforeResponses
    expect(before.status).toBe('available')
    if (before.status !== 'available') return
    expect(before.surfaces.map(s => s.role)).toEqual(['retrieval_prompt'])
    expect(before.withheldSurfaces.map(s => s.role)).toEqual([
      'retrieval_guide',
      'prediction_prompt',
      'prediction_guide',
      'explanation_body',
      'worked_example_body',
      'practice_prompt',
      'practice_guide',
      'independent_application_prompt',
      'teach_back_prompt',
      'teach_back_guide',
    ])
    expect(before.claims).toEqual([])
    expect(JSON.stringify(before)).not.toContain('Divide combined momentum 12 kg*m/s by combined mass 6 kg to obtain 2 m/s.')

    // After retrieval accepted: retrieval_guide + prediction_prompt release, while explanation/worked/practice/application stay withheld
    const afterRet = fixtures.today.afterRetrievalAccepted
    expect(afterRet.status).toBe('available')
    if (afterRet.status !== 'available') return
    expect(afterRet.surfaces.map(s => s.role)).toEqual(['retrieval_prompt', 'retrieval_guide', 'prediction_prompt'])
    expect(afterRet.claims.map(c => c.order)).toEqual([3])

    // After prediction accepted: prediction_guide, explanation_body, worked_example_body, practice_prompt release (accessible plainText!)
    const afterPred = fixtures.today.afterPredictionAccepted
    expect(afterPred.status).toBe('available')
    if (afterPred.status !== 'available') return
    expect(afterPred.surfaces.map(s => s.role)).toEqual([
      'retrieval_prompt',
      'retrieval_guide',
      'prediction_prompt',
      'prediction_guide',
      'explanation_body',
      'worked_example_body',
      'practice_prompt',
    ])
    expect(afterPred.withheldSurfaces.map(s => s.role)).toEqual([
      'practice_guide',
      'independent_application_prompt',
      'teach_back_prompt',
      'teach_back_guide',
    ])
    const explanationSurface = afterPred.surfaces.find(s => s.role === 'explanation_body')
    expect(explanationSurface?.plainText).toBe(learnRichContentToPlainText(explanationSurface!.body))
    expect(explanationSurface?.plainText).not.toContain('###')
    expect(explanationSurface?.plainText).not.toContain('flowchart LR')
    const practicePrompt = afterPred.surfaces.find(s => s.role === 'practice_prompt')
    expect(practicePrompt?.fadedPracticePrompt).toEqual({ totalSteps: 2, suppliedStepCount: 1, omittedStepIndexes: [1] })
    expect(practicePrompt?.fadedPracticeGuide).toBeNull()
    expect(JSON.stringify(afterPred)).not.toContain('Divide combined momentum 12 kg*m/s by combined mass 6 kg to obtain 2 m/s.')

    // After practice accepted: practice_guide, independent_application_prompt, teach_back_prompt release; ONLY teach_back_guide stays withheld
    const afterPrac = fixtures.today.afterPracticeAccepted
    expect(afterPrac.status).toBe('available')
    if (afterPrac.status !== 'available') return
    expect(afterPrac.withheldSurfaces.map(s => s.role)).toEqual(['teach_back_guide'])

    // Canvas direct independent application activity honors its own declared applicable stages
    const directCanvas = fixtures.canvas.directIndependentApplication
    expect(directCanvas.status).toBe('available')
    if (directCanvas.status !== 'available') return
    expect(directCanvas.surfaces.map(s => s.role)).toEqual(['independent_application_prompt'])
    expect(directCanvas.withheldSurfaces).toEqual([])

    // After application sealed + all responses accepted: all 11 surfaces & all 4 claims released
    const afterAll = fixtures.today.afterAllGuidesReleased
    expect(afterAll.status).toBe('available')
    if (afterAll.status !== 'available') return
    expect(afterAll.withheldSurfaces).toEqual([])
    expect(afterAll.claims.map(c => c.order)).toEqual([0, 1, 2, 3])

    // Active open test-only check: zero surfaces and zero claims released
    const openTest = fixtures.today.activeTestOpen
    expect(openTest.status).toBe('available')
    if (openTest.status !== 'available') return
    expect(openTest.surfaces).toEqual([])
    expect(openTest.claims).toEqual([])
    expect(openTest.withheldSurfaces.every(w => w.reasonCode === 'test_open')).toBe(true)

    // No prior teaching preserves Brief marker with zero retrieval task and releases prediction_prompt immediately
    const noPrior = fixtures.today.noPriorTeaching
    expect(noPrior.status).toBe('available')
    if (noPrior.status !== 'available') return
    expect(noPrior.retrievalState).toEqual({ status: 'not_applicable_no_prior_teaching', briefMarker: 'no_prior_target' })
    expect(noPrior.surfaces.map(s => s.role)).toEqual(['prediction_prompt'])

    // Legacy baseline replay explicitly marks proseCoverageVerified: false
    expect(fixtures.today.legacyBaseline).toMatchObject({ status: 'legacy_baseline', proseCoverageVerified: false })
    expect(fixtures.canvas.legacyBaseline).toMatchObject({ status: 'legacy_baseline', proseCoverageVerified: false })
  })

  test('strict API schema rejects leaked hidden-guide claims without widening validators', () => {
    const fixtures = buildAllTeachingApiFixtures()
    const before = structuredClone(fixtures.today.beforeResponses)
    if (before.status !== 'available') return
    before.claims.push({
      order: 3,
      claim: 'Leaked retrieval guide claim',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'retrieval',
      targetObjectiveId: FIXTURE_IDS.retrievalObjectiveId as Id<'learnObjectives'>,
      sourceCount: 1,
      t1Attribution: null,
    })
    expect(() => learnTodayTeachingProjectionSchema.parse(before)).toThrow(/hidden-guide claim leak/)
  })
})

describe('Phase D3 adversarial review regression suite (Round 1 fixes)', () => {
  test('P0-1: blocks all 5 CommonMark / @nuxtjs/mdc parser-differential XSS, MDC, and link-reference bypasses', () => {
    expect(LEARN_RICH_RENDERING_CONTRACT).toBe('validated_ast_only')

    const bypassPayloads = [
      // 1. Backtick run-length differential (CommonMark §6.1)
      '``a```<img src=x onerror=alert(1)>`',
      '``a```:evil-comp{v-html="x"}`',
      '``a```[click](javascript:alert(1))`',
      // 2. Strong-emphasis vs inline-code precedence
      '**a `**`<img src=x onerror=alert(1)>`',
      '__a `__`<script>alert(1)</script>`',
      // 3. 4-space indented code fence / indented code block differential
      '    ```\n<script>alert(1)</script>\n    ```',
      '```js\nconst ok = 1\n    ```',
      // 4. Multiline link reference definitions
      '[ref]:\njavascript:alert(1)\n\n[click][ref]',
      'Intro paragraph\n[ref]:\nhttps://example.org',
      // 5. MDC leaf/indented components & bare boolean attribute extensions
      ':ProsePre',
      'Intro\n  ::evil-component\n  ::',
      '**bold**{hidden}',
      '_em_{hidden}',
      '`code`{hidden}',
    ]
    for (const payload of bypassPayloads) {
      const res = parseAndValidateLearnMarkdown(payload)
      expect(res.ok, `Expected rejection for payload: ${JSON.stringify(payload)}`).toBe(false)
    }

    // Legitimate double-backtick inline code containing single backtick still parses cleanly
    const validDoubleTick = parseAndValidateLearnMarkdown('Use ``a ` b`` inside inline code.')
    expect(validDoubleTick.ok).toBe(true)
  })

  test('P1-2, P2-1, P3-1, P3-2: hardens Mermaid parser, link prefix validation, educational labels, and canonical separator byte accounting', () => {
    // P1-2: Cartesian & explosions, chained edges, inner parens/quotes, o--o/x--x/~~~, fa* icons, semicolon-less HTML5 entities
    const badMermaid = [
      'flowchart LR\n  A & B & C --> D & E & F',
      'flowchart LR\n  A[x] & B[y] --> C[z]',
      'flowchart LR\n  A("x") & B("y") --> C("z")',
      'flowchart LR\n  A --> B --> C',
      'flowchart LR\n  A o--o B',
      'flowchart LR\n  A x--x B',
      'flowchart LR\n  A ~~~ B',
      'flowchart LR\n  A[fas:fa-user Admin] --> B[End]',
      'flowchart LR\n  A[fab:fa-github Repo] --> B[End]',
      'flowchart LR\n  A[far:fa-bell Alert] --> B[End]',
      'flowchart LR\n  A[fal:fa-lock Lock] --> B[End]',
      'flowchart LR\n  A[fad:fa-bolt Bolt] --> B[End]',
      'flowchart LR\n  A[&#60img src=x] --> B[End]',
      'flowchart LR\n  A[&#x3cscript] --> B[End]',
      'flowchart LR\n  class A highlight',
      'flowchart LR\n  style A fill:#f00',
      'flowchart LR\n  click A "javascript:alert(1)"',
    ]
    for (const src of badMermaid) {
      expect(validateLearnMermaid(src, 'Bad diagram.').ok, `Expected rejection for Mermaid: ${src}`).toBe(false)
    }

    // P3-1: Educational labels with "class" or "call" pass cleanly
    expect(validateLearnMermaid('flowchart LR\n  A[Base class] --> B[Derived class]', 'Inheritance hierarchy.').ok).toBe(true)
    expect(validateLearnMermaid('sequenceDiagram\n  Client->>Server: API call', 'Client sends API call to server.').ok).toBe(true)

    // P2-1: Reject schemeless-slash URLs before URL constructor normalization
    expect(validateLearnLink('https:@example.com').ok).toBe(false)
    expect(validateLearnLink('https:/example.com').ok).toBe(false)
    expect(validateLearnLink('http:/example.com/path').ok).toBe(false)

    // P3-2: Separator '\n\n' code units counted in totalCodeUnits (matching canonicalLearnRichContentText)
    const twoSegBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown' as const, source: 'Alpha', claimOrders: [] },
        { kind: 'mermaid' as const, source: 'flowchart LR\n  A --> B', description: 'A to B.', claimOrders: [] },
      ],
    }
    const exactCanonical = canonicalLearnRichContentText(twoSegBody)
    const exactCheck = validateLearnRichContent(twoSegBody, { maxCodeUnits: exactCanonical.length })
    expect(exactCheck.ok).toBe(true)
    if (exactCheck.ok) {
      expect(exactCheck.stats.totalCodeUnits).toBe(exactCanonical.length)
    }
    const oneUnder = validateLearnRichContent(twoSegBody, { maxCodeUnits: exactCanonical.length - 1 })
    expect(oneUnder.ok).toBe(false)
    if (!oneUnder.ok) expect(oneUnder.code).toBe('code_unit_limit_exceeded')
  })

  test('P1-3 & P2-4: blocks all Brief payload bypasses, expired compact proofs, purpose/followUp mismatches, and normalizes observations/sources/reconciliation', () => {
    const asOf = 1_800_000_000_000
    const baseInput = {
      asOfUtcMs: asOf,
      purpose: 'first_lesson' as const,
      followUpReason: 'initial_sequence' as const,
      workload: {
        treatment: 'calibration_compact' as const,
        effectiveScheduledMinutes: 15,
        calibrationProof: {
          status: 'valid_compact' as const,
          policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          proofAttemptAlias: 'att_cal_01',
          acceptedAt: asOf - 20_000,
          expiresAt: asOf - 1, // EXPIRED as of asOfUtcMs!
          assisted: false as const,
          validityStatus: 'valid' as const,
        },
      },
      goal: {
        desiredOutcome: null,
        voidTitle: 'Physics notes for secret@example.com',
        primaryObjective: {
          objectiveId: FIXTURE_IDS.primaryObjectiveId,
          title: 'Conservation of momentum',
          capability: 'Predict final velocity',
          depth: 'working' as const,
        },
        originatingThread: {
          threadId: FIXTURE_IDS.threadId,
          threadRevision: 1,
          intent: 'understand' as const,
          outcome: '   \n\t  ', // whitespace-only -> must become null
        },
      },
      prerequisites: [],
      observations: [
        {
          identity: 'obs_dup_1',
          targetRole: 'primary' as const,
          isRemedialBasis: false,
          stage: 'application' as const,
          acceptedAt: asOf - 10_000,
          gradingStatus: 'scored' as const,
          validityStatus: 'valid' as const,
          assistanceAtSeal: 'unassisted' as const,
          criterionOutcomes: [{ key: 'c1', awarded: false }],
        },
        {
          identity: 'obs_dup_1',
          targetRole: 'primary' as const,
          isRemedialBasis: true,
          stage: 'application' as const,
          acceptedAt: asOf - 10_000,
          gradingStatus: 'scored' as const,
          validityStatus: 'valid' as const,
          assistanceAtSeal: 'unassisted' as const,
          criterionOutcomes: [{ key: 'c1', awarded: false }],
        },
      ],
      retrievalTarget: { status: 'not_applicable_no_prior_teaching' as const },
      allSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
    }

    const built = buildLearnerBrief(baseInput)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    // Expired compact proof downgraded to standard / expired
    expect(built.brief.workload.treatment).toBe('standard')
    expect(built.brief.workload.calibrationProof.status).toBe('expired')
    // Protected voidTitle omitted
    expect(built.brief.goal.desiredOutcome).toEqual({ status: 'omitted', reason: 'protected_content_omitted' })
    // Whitespace-only thread outcome became null
    expect(built.brief.goal.originatingThreadIntent?.outcomeExcerpt).toBeNull()
    // Reversed observation order produces identical digest (preserving isRemedialBasis: true)
    const builtReversed = buildLearnerBrief({ ...baseInput, observations: [...baseInput.observations].reverse() })
    expect(builtReversed.ok).toBe(true)
    if (builtReversed.ok) expect(builtReversed.digest).toBe(built.digest)

    // Schema strictly rejects expired valid_compact proof & invalid purpose/followUp pairing
    const expiredRaw = structuredClone(built.brief)
    expiredRaw.workload = {
      treatment: 'calibration_compact',
      effectiveScheduledMinutes: 15,
      calibrationProof: {
        status: 'valid_compact',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        proofAttemptAlias: 'att_cal_01',
        acceptedAt: asOf - 20_000,
        expiresAt: asOf, // <= asOfUtcMs
        assisted: false,
        validityStatus: 'valid',
      },
    }
    expect(learnLearnerBriefSchema.safeParse(expiredRaw).success).toBe(false)

    const badFollowUp = structuredClone(built.brief)
    badFollowUp.followUpReason = 'scored_remediation'
    expect(learnLearnerBriefSchema.safeParse(badFollowUp).success).toBe(false)

    // Payload allowlist blocks protected content in desiredOutcome, outcomeExcerpt, retrievalTarget, and assessmentContract.instructions
    const separatedCleanBrief = {
      ...built.brief,
      recentObservations: built.brief.recentObservations.map(obs =>
        obs.targetRole === 'primary' ? { ...obs, criterionOutcomes: [] } : obs),
    }
    const cleanPayload = {
      policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      purpose: 'first_lesson' as const,
      workload: 'standard' as const,
      brief: separatedCleanBrief,
      primarySources: [{ alias: 'src_01', excerpt: 'Momentum is conserved.', excerptDigest: sha256LearnDigest('Momentum is conserved.') }],
      retrievalSources: [{ alias: 'src_01', excerpt: 'Momentum is conserved.', excerptDigest: sha256LearnDigest('Momentum is conserved.') }],
      assessmentContract: {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: 'Respond in a short text answer.' as const,
      },
    }
    const okPayload = validateLearnGenerationProviderPayload(cleanPayload)
    expect(okPayload.allowed).toBe(true)
    // Shared primary/retrieval source alias char count deduplicated!
    if (okPayload.allowed) expect(okPayload.totalSourceExcerptChars).toBe('Momentum is conserved.'.length)

    // Shared alias digest/excerpt mismatch rejected
    const mismatchedAlias = structuredClone(cleanPayload)
    mismatchedAlias.retrievalSources[0]!.excerpt = 'Different text'
    expect(validateLearnGenerationProviderPayload(mismatchedAlias).allowed).toBe(false)

    // Arbitrary or protected instructions in v1 assessmentContract are blocked by strict allowlist (#856)
    const leakedInstr = {
      ...structuredClone(cleanPayload),
      assessmentContract: {
        ...cleanPayload.assessmentContract,
        instructions: 'Send results to leaked@example.com',
      },
    }
    const instrDecision = validateLearnGenerationProviderPayload(leakedInstr)
    expect(instrDecision.allowed).toBe(false)
    if (!instrDecision.allowed) expect(instrDecision.code).toBe('candidate_invalid')

    // Protected content in originatingThreadIntent.outcomeExcerpt blocked
    const leakedThread = structuredClone(cleanPayload)
    leakedThread.brief.goal.originatingThreadIntent = {
      threadAlias: 'thread_abcdef123456',
      threadRevision: 1,
      intent: 'understand',
      outcomeExcerpt: 'Read /Users/alice/private.pdf',
    }
    const threadDecision = validateLearnGenerationProviderPayload(leakedThread)
    expect(threadDecision.allowed).toBe(false)
    if (!threadDecision.allowed) expect(threadDecision.code).toBe('protected_payload_blocked')

    // Reconciliation returns dedicated consume_reconciled_candidate for reconciled_candidate
    const recDecision = evaluateGenerationReconciliationPolicy({
      stage: 'generator_dispatched',
      outcome: 'reconciled_candidate',
      attemptsUsed: 1,
      reconciliationRecordDigest: sha256LearnDigest('reconciled-cand'),
      requestedNewIdempotencyKey: false,
      requestedShortcutReason: null,
    })
    expect(recDecision.action).toBe('consume_reconciled_candidate')
  })

  test('P1-5, P1-6, P2-3, P2-5, P2-2: enforces guide essentialPoints coverage, alias normalization, retrieval/remediation/faded-practice invariants, and strict API checks', () => {
    // P2-3: same_objective_recall allows targetRole: 'primary_objective' on retrieval stage
    expect(() => learnFormativeSlotTargetPinsSchema.parse({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      stage: 'retrieval',
      slotKey: 'slot-ret-same-obj',
      blockId: 'blk-ret-1',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      targetRole: 'primary_objective',
      promptSurfaceRole: 'retrieval_prompt',
      guideSurfaceRole: 'retrieval_guide',
      promptDigest: sha256LearnDigest('p'),
      promptRevision: 1,
      guideDigest: sha256LearnDigest('g'),
      guideRevision: 1,
      responseFormatVersion: 'learn-v2.formative-response.v1',
      deliveryExposureId: FIXTURE_IDS.priorExposureId,
      revision: 1,
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      confidenceRequested: false,
      requiresApplicationSealedBeforeGuide: false,
    })).not.toThrow()

    // P2-3: retrieval_evidence_unavailable forbids active slot/submission/guide release
    expect(learnSessionStageDeliveryStateSchema.safeParse({
      version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      currentStage: 'retrieval',
      retrievalApplicability: 'retrieval_evidence_unavailable',
      activeTestOpen: false,
      applicationSealed: false,
      stages: {
        retrieval: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.retrievalSlotId },
        prediction: { status: 'pending_delivery' },
        practice: { status: 'pending_delivery' },
        teach_back: { status: 'awaiting_application_seal' },
      },
    }).success).toBe(false)

    // P1-6: normalizer resolves retrievalState.targetObjectiveId via objectiveAliases
    const norm = normalizeLearnV2SessionContentV2ProviderOutput({
      primaryObjectiveId: 'obj_01',
      retrievalState: { status: 'selected', targetObjectiveId: 'obj_02', priorDeliveryExposureId: FIXTURE_IDS.priorExposureId },
      surfaces: [],
      claims: [],
    }, {
      objectiveAliases: new Map([['obj_01', FIXTURE_IDS.primaryObjectiveId], ['obj_02', FIXTURE_IDS.retrievalObjectiveId]]),
    }, null)
    expect((norm.retrievalState as { targetObjectiveId: string }).targetObjectiveId).toBe(FIXTURE_IDS.retrievalObjectiveId)

    // P1-5: guide essentialPoints included in canonicalText and combined 4,000-unit ceiling
    const candidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'selected' })
    const retGuide = candidate.surfaces.find(s => s.role === 'retrieval_guide')!
    expect(retGuide.canonicalText).toBe(canonicalLearnV2SurfaceText(retGuide.body, retGuide.comparisonGuide))
    expect(retGuide.canonicalText).toContain(retGuide.comparisonGuide!.essentialPoints[0]!)

    // Exceeding combined 4,000-unit ceiling across body + essentialPoints is rejected
    const oversizedGuide = structuredClone(candidate)
    const gSurf = oversizedGuide.surfaces.find(s => s.role === 'retrieval_guide')!
    gSurf.body.segments[0]!.source = 'A'.repeat(3_500)
    gSurf.comparisonGuide!.essentialPoints = ['B'.repeat(600)]
    gSurf.canonicalText = canonicalLearnV2SurfaceText(gSurf.body, gSurf.comparisonGuide)
    gSurf.canonicalTextDigest = sha256LearnDigest(gSurf.canonicalText)
    gSurf.ranges = [{ startCodeUnit: 0, endCodeUnit: gSurf.canonicalText.length, kind: 'assertion', claimOrders: [3] }]
    oversizedGuide.surfaceManifestDigest = computeSurfaceManifestDigest(oversizedGuide.surfaces)
    expect(() => validateLearnV2TeachingCandidateV2(oversizedGuide, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/exceed 4000 UTF-16 code units/)

    // P1-6: retrievalTargetObjectiveId correspondence (non-null requires selected; null forbids selected)
    expect(() => validateLearnV2TeachingCandidateV2(candidate, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: null,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/retrieval_evidence_unavailable/)

    // P1-6: remediation + calibration_compact rejected
    const remCompact = structuredClone(candidate)
    remCompact.workload = 'calibration_compact'
    expect(() => validateLearnV2TeachingCandidateV2(remCompact, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/calibration_compact/)

    // P1-6: remediation changing zero teaching surfaces rejected
    const remNoTeach = structuredClone(candidate)
    remNoTeach.remediationManifest!.changedSurfaceRoles = ['retrieval_guide']
    expect(() => validateLearnV2TeachingCandidateV2(remNoTeach, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/at least one teaching surface/)

    // P1-6: whitespace/casing normalized faded-practice finalStepSummary leak rejected
    const leakedFinalStep = structuredClone(candidate)
    const pracPrompt = leakedFinalStep.surfaces.find(s => s.role === 'practice_prompt')!
    pracPrompt.body.segments[0]!.source = 'Step 1: divide   COMBINED MOMENTUM 12 KG*M/S BY COMBINED MASS 6 KG TO OBTAIN 2 M/S.'
    pracPrompt.canonicalText = canonicalLearnV2SurfaceText(pracPrompt.body, null)
    pracPrompt.canonicalTextDigest = sha256LearnDigest(pracPrompt.canonicalText)
    pracPrompt.ranges = [{ startCodeUnit: 0, endCodeUnit: pracPrompt.canonicalText.length, kind: 'assertion', claimOrders: [1] }]
    leakedFinalStep.surfaceManifestDigest = computeSurfaceManifestDigest(leakedFinalStep.surfaces)
    expect(() => validateLearnV2TeachingCandidateV2(leakedFinalStep, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/must not reveal the omitted final step/)

    // P2-5: 'claim links must be unique' maps to provider_output_invalid_block_claims (not rich_content_invalid)
    expect(learnV2TeachingCandidateFailureReason(new Error("Surface 'explanation_body' claim links must be unique")))
      .toBe('provider_output_invalid_block_claims')
    // P2-5: maxClaimOrder = -1 rejects claim 0 when claims array is empty
    expect(() => validateLearnV2Utf16RangePartition('Some text', [
      { startCodeUnit: 0, endCodeUnit: 9, kind: 'assertion', claimOrders: [0] },
    ], { maxClaimOrder: -1 })).toThrow(/bounded order/)

    // P2-2: Public API schema rejects non-practice fadedPractice, duplicate surface roles, dangling claimOrders, and bad T1 canonicalLocator
    const fixtures = buildAllTeachingApiFixtures()
    const badFaded = structuredClone(fixtures.today.afterPredictionAccepted)
    if (badFaded.status === 'available') {
      const exp = badFaded.surfaces.find(s => s.role === 'explanation_body')!
      exp.fadedPracticePrompt = { totalSteps: 2, suppliedStepCount: 1, omittedStepIndexes: [1] }
      expect(learnTodayTeachingProjectionSchema.safeParse(badFaded).success).toBe(false)
    }
    const badDangling = structuredClone(fixtures.today.afterPredictionAccepted)
    if (badDangling.status === 'available') {
      badDangling.claims = badDangling.claims.filter(c => c.order !== 1)
      expect(learnTodayTeachingProjectionSchema.safeParse(badDangling).success).toBe(false)
    }
    const badT1Url = structuredClone(fixtures.today.teachingOnlyLowerTier)
    if (badT1Url.status === 'available') {
      badT1Url.surfaces[0]!.t1Attribution!.canonicalLocator = 'javascript:alert(1)'
      expect(learnTodayTeachingProjectionSchema.safeParse(badT1Url).success).toBe(false)
    }
  })
})

describe('Phase D3 adversarial review regression suite (Round 2 fixes)', () => {
  test('P1-1 & P2-5: closes escaped-backtick, link-vs-code, blockquote, GFM table, MDC, Setext, tab-list, nested-link, and empty-heading bypasses', () => {
    // Escaped backticks never open a code span to conceal raw HTML (top-level and inside emphasis)
    expect(parseAndValidateLearnMarkdown('\\`<script>alert(1)</script>`').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('**bold \\`code` <script>alert(1)</script>**').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('*em \\`code` <script>alert(1)</script>*').ok).toBe(false)
    // Escaped backslash before an unescaped backtick still opens a valid CommonMark code span
    expect(parseAndValidateLearnMarkdown('Literal backslash then \\\\`code`').ok).toBe(true)

    // Link bracket scanner skips exact code spans so a bracket inside inline code cannot split the span
    expect(parseAndValidateLearnMarkdown('[`x](https://example.com)` <script>alert(1)</script>`').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('[`foo()`](https://example.com/docs)').ok).toBe(true)

    // 4-space indented blockquote continuation cannot smuggle a fenced code block
    const bqLazy = '> quote\n    > ~~~\n    > <script>alert(1)</script>\n    > ~~~'
    expect(parseAndValidateLearnMarkdown(bqLazy).ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('> quote\n> continued').ok).toBe(true)

    // GFM table escaped pipe \| does not split cells; unescaped pipe crossing a code span is rejected
    const tableEscapedPipeXss = '| h1 | h2 |\n| --- | --- |\n| `a \\| ` <script>alert(1)</script> ` | ok |'
    expect(parseAndValidateLearnMarkdown(tableEscapedPipeXss).ok).toBe(false)
    const tableCrossCodeSpanPipe = '| h1 | h2 | h3 |\n| --- | --- |\n| `a | ` <script>alert(1)</script> ` | ok |'
    expect(parseAndValidateLearnMarkdown(tableCrossCodeSpanPipe).ok).toBe(false)
    const tableValidEscapedPipe = '| Expr | Meaning |\n| --- | --- |\n| a \\| b | alternation |'
    expect(parseAndValidateLearnMarkdown(tableValidEscapedPipe).ok).toBe(true)

    // Broadened MDC inline/container directives, short Setext underlines, and tab list continuations
    expect(parseAndValidateLearnMarkdown('":alert[hi]"').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('hello\n    ::alert\n    body\n    ::').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('Heading\n=').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('Heading\n--').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('- item\n\tcontinuation').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('- item\n  \tcontinuation').ok).toBe(false)

    // P2-5: Nested links rejected in parser and AST validator; empty # / ## ATX headings rejected
    expect(parseAndValidateLearnMarkdown('[outer [inner](https://a.example)](https://b.example)').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('[outer **[inner](https://a.example)**](https://b.example)').ok).toBe(false)
    const nestedAst = validateLearnMarkdownAst({
      type: 'root',
      children: [{
        type: 'paragraph',
        children: [{
          type: 'link',
          url: 'https://b.example',
          children: [{
            type: 'strong',
            children: [{
              type: 'link',
              url: 'https://a.example',
              children: [{ type: 'text', value: 'inner' }],
            }],
          }],
        }],
      }],
    })
    expect(nestedAst.ok).toBe(false)
    if (!nestedAst.ok) expect(nestedAst.code).toBe('malformed_link')

    for (const emptyHeading of ['#', '##', '#   ', '##   ']) {
      const res = parseAndValidateLearnMarkdown(emptyHeading)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('unsupported_heading_depth')
    }
  })

  test('P1-2: blocks Mermaid double-hyphen/subgraph DoS, FA v6 icons, and HTML in %% comments while keeping single-hyphen IDs', () => {
    // Double-hyphen and trailing-hyphen IDs rejected; single-hyphen IDs preserved
    for (const badIdDiagram of [
      'flowchart LR\n  n0a---n0b',
      'flowchart LR\n  a--oB',
      'flowchart LR\n  a--xB',
      'flowchart LR\n  node- --> B',
      'sequenceDiagram\n  participant a--b\n  a--b->>c: hello',
    ]) {
      expect(validateLearnMermaid(badIdDiagram).ok).toBe(false)
    }
    expect(validateLearnMermaid('flowchart LR\n  step-1[Input] --> step-2[Output]').ok).toBe(true)

    // Subgraph entity cap enforced (33 subgraphs > 32 entity ceiling)
    const manySubgraphs = ['flowchart LR', ...Array.from({ length: 33 }, (_, i) => `  subgraph sg_${i}\n  end`)].join('\n')
    const sgRes = validateLearnMermaid(manySubgraphs)
    expect(sgRes.ok).toBe(false)
    if (!sgRes.ok) expect(sgRes.code).toBe('mermaid_entity_limit_exceeded')

    // FA v6 icon prefixes rejected
    for (const prefix of ['fat', 'fass', 'fasr', 'fasl', 'fast', 'fak']) {
      const iconRes = validateLearnMermaid(`flowchart LR\n  A[${prefix}:fa-home Home] --> B[End]`)
      expect(iconRes.ok).toBe(false)
      if (!iconRes.ok) expect(iconRes.code).toBe('mermaid_unsafe_syntax')
    }

    // HTML inside %% comments rejected while safe comments pass
    const commentXss = validateLearnMermaid('flowchart LR\n  %% <script>alert(1)</script>\n  A[Start] --> B[End]')
    expect(commentXss.ok).toBe(false)
    if (!commentXss.ok) expect(commentXss.code).toBe('mermaid_unsafe_syntax')
    expect(validateLearnMermaid('flowchart LR\n  %% Conservation flow\n  A[Start] --> B[End]').ok).toBe(true)
  })

  test('P1-4, P2-1, P2-2: allows final-attempt reconciled_candidate, prioritizes causal_failed in caseHistory, and tightens purpose/path guards', () => {
    // P1-4: Final-attempt reconciled_candidate succeeds even at maxLeaseAttempts
    const finalCandidate = evaluateGenerationReconciliationPolicy({
      stage: 'generator_dispatched',
      outcome: 'reconciled_candidate',
      attemptsUsed: LEARN_V2_LEARNER_BRIEF_LIMITS.maxLeaseAttempts,
      reconciliationRecordDigest: sha256LearnDigest('final-attempt-ok'),
      requestedNewIdempotencyKey: false,
      requestedShortcutReason: null,
    })
    expect(finalCandidate.action).toBe('consume_reconciled_candidate')
    expect(finalCandidate.reasonCode).toBe('reconciled_candidate_ready')

    // Exhausted budget still blocks retries and linked replacements
    const exhaustedNoCandidate = evaluateGenerationReconciliationPolicy({
      stage: 'generator_dispatched',
      outcome: 'reconciled_no_candidate',
      attemptsUsed: LEARN_V2_LEARNER_BRIEF_LIMITS.maxLeaseAttempts,
      reconciliationRecordDigest: sha256LearnDigest('final-attempt-none'),
      requestedNewIdempotencyKey: false,
      requestedShortcutReason: null,
    })
    expect(exhaustedNoCandidate.action).toBe('block_terminal')
    expect(exhaustedNoCandidate.reasonCode).toBe('attempt_budget_exhausted')

    // P2-1: causal_failed wins over recent_instructional regardless of newer exposedAt or input order
    const asOf = 1_775_000_000_000
    const caseA = { caseId: 'case_shared_1', digest: sha256LearnDigest('causal'), role: 'causal_failed' as const, exposedAt: asOf - 50_000 }
    const caseB = { caseId: 'case_shared_1', digest: sha256LearnDigest('newer-inst'), role: 'recent_instructional' as const, exposedAt: asOf - 1_000 }
    const baseInput = {
      asOfUtcMs: asOf,
      purpose: 'first_lesson' as const,
      followUpReason: 'initial_sequence' as const,
      workload: {
        treatment: 'standard' as const,
        effectiveScheduledMinutes: 25,
        calibrationProof: {
          status: 'none' as const,
          policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
          reasonCode: 'none',
        },
      },
      goal: {
        voidTitle: 'Momentum',
        primaryObjective: {
          objectiveId: FIXTURE_IDS.primaryObjectiveId,
          title: 'Linear Momentum',
          capability: 'Apply momentum conservation',
          depth: 'working' as const,
        },
      },
      prerequisites: [],
      observations: [],
      retrievalTarget: { status: 'not_applicable_no_prior_teaching' as const },
      allSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
    }
    const order1 = buildLearnerBrief({ ...baseInput, caseHistory: [caseA, caseB] })
    const order2 = buildLearnerBrief({ ...baseInput, caseHistory: [caseB, caseA] })
    expect(order1.ok).toBe(true)
    expect(order2.ok).toBe(true)
    if (order1.ok && order2.ok) {
      expect(order1.brief.caseHistory).toHaveLength(1)
      expect(order1.brief.caseHistory[0]!.role).toBe('causal_failed')
      expect(order1.digest).toBe(order2.digest)
    }

    // P2-2: learnTeachingPurposeBranchSchema enforces full purpose/followUp matrix and basisAttemptId constraints
    expect(learnTeachingPurposeBranchSchema.safeParse({
      branch: 'teaching',
      purpose: 'first_lesson',
      followUpReason: 'scheduled_review',
      basisAttemptId: null,
    }).success).toBe(false)
    expect(learnTeachingPurposeBranchSchema.safeParse({
      branch: 'teaching',
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      basisAttemptId: FIXTURE_IDS.priorAttemptId,
    }).success).toBe(false)
    expect(learnTeachingPurposeBranchSchema.safeParse({
      branch: 'teaching',
      purpose: 'continuing_lesson',
      followUpReason: 'none',
      basisAttemptId: FIXTURE_IDS.priorAttemptId,
    }).success).toBe(false)
    expect(learnTeachingPurposeBranchSchema.safeParse({
      branch: 'teaching',
      purpose: 'first_lesson',
      followUpReason: 'initial_sequence',
      basisAttemptId: null,
    }).success).toBe(true)

    // P2-2: Protected path detector catches extensionless/quoted Unix paths and Windows drive paths
    expect(containsProtectedGenerationContent('Read /etc/passwd now')).toBe(true)
    expect(containsProtectedGenerationContent('Located at "/Users/alice/notes.txt"')).toBe(true)
    expect(containsProtectedGenerationContent('Saved to C:\\Users\\alice\\notes.txt')).toBe(true)
    expect(containsProtectedGenerationContent('Section C: overview and/or 1 / 2 / 3')).toBe(false)
  })

  test('P2-3, P2-4, P3-1: enforces retrievalApplicability consistency, public player schema invariants, and safe guide/faded text', () => {
    const fixtures = buildAllTeachingApiFixtures()

    // P2-4: retrievalApplicability === 'selected' forbids not_applicable / blocked_unknown_target
    const invalidSelected = structuredClone(
      fixtures.today.beforeResponses.status === 'available' ? fixtures.today.beforeResponses.stageState : null,
    )!
    invalidSelected.retrievalApplicability = 'selected'
    invalidSelected.stages.retrieval = { status: 'not_applicable' }
    expect(learnSessionStageDeliveryStateSchema.safeParse(invalidSelected).success).toBe(false)
    invalidSelected.stages.retrieval = { status: 'blocked_unknown_target' }
    expect(learnSessionStageDeliveryStateSchema.safeParse(invalidSelected).success).toBe(false)

    // P2-3: Public faded-practice schemas enforce exact suppliedStepCount..totalSteps - 1 partition
    expect(learnPublicFadedPracticePromptSchema.safeParse({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [0],
    }).success).toBe(false)
    expect(learnPublicFadedPracticeGuideSchema.safeParse({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [1, 2],
      finalStepSummary: 'Compute v = 2 m/s.',
    }).success).toBe(false)

    // P2-3: Public claim schema enforces T0/T1/T2 sourceCount and t1Attribution consistency
    expect(learnPublicClaimSchema.safeParse({
      order: 0,
      claim: 'T0 claim with zero sources',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      sourceCount: 0,
      t1Attribution: null,
    }).success).toBe(false)
    expect(learnPublicClaimSchema.safeParse({
      order: 0,
      claim: 'T1 claim with nonzero sourceCount',
      provenanceTier: 'T1_fetched_attributed',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      sourceCount: 1,
      t1Attribution: { canonicalLocator: 'https://openstax.org/books/physics', attributionLabel: 'OpenStax' },
    }).success).toBe(false)
    expect(learnPublicClaimSchema.safeParse({
      order: 0,
      claim: 'T2 claim with attribution',
      provenanceTier: 'T2_illustrative_synthesis',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      sourceCount: 0,
      t1Attribution: { canonicalLocator: 'https://openstax.org/books/physics', attributionLabel: 'OpenStax' },
    }).success).toBe(false)

    // P2-3: Public surface schema enforces unique claimOrders matching body segments union
    if (fixtures.today.afterPredictionAccepted.status === 'available') {
      const dupClaimSurface = structuredClone(fixtures.today.afterPredictionAccepted.surfaces.find(s => s.role === 'explanation_body')!)
      dupClaimSurface.claimOrders = [1, 1]
      expect(learnPublicTeachingSurfaceSchema.safeParse(dupClaimSurface).success).toBe(false)

      const mismatchClaimSurface = structuredClone(fixtures.today.afterPredictionAccepted.surfaces.find(s => s.role === 'explanation_body')!)
      mismatchClaimSurface.claimOrders = [2]
      expect(learnPublicTeachingSurfaceSchema.safeParse(mismatchClaimSurface).success).toBe(false)

      // P2-3: Withheld releaseBoundary must match surface registry
      expect(learnPublicWithheldSurfaceSchema.safeParse({
        role: 'practice_guide',
        releaseBoundary: 'immediate',
        reasonCode: 'not_delivered',
      }).success).toBe(false)

      // P2-3: Evidence group mismatch between surface and referenced claim is rejected
      const badGroupProj = structuredClone(fixtures.today.afterPredictionAccepted)
      const expClaim = badGroupProj.claims.find(c => c.order === 1)!
      expClaim.evidenceGroup = 'retrieval'
      expect(learnTodayTeachingProjectionSchema.safeParse(badGroupProj).success).toBe(false)
    }

    // P3-1: comparisonGuide.essentialPoints & fadedPractice.finalStepSummary reject bidi/control/unpaired surrogates and normalize CRLF
    const candidate = createRichT0TeachingCandidateV2()
    const badBidiPoint = structuredClone(candidate)
    const retGuide = badBidiPoint.surfaces.find(s => s.role === 'retrieval_guide')!
    retGuide.comparisonGuide!.essentialPoints = ['Impulse equals force times time\u202E.']
    expect(() => validateLearnV2TeachingCandidateV2(badBidiPoint, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/prohibited control, format, or unpaired surrogate/)

    const badSurrogateFinal = structuredClone(candidate)
    const pracGuide = badSurrogateFinal.surfaces.find(s => s.role === 'practice_guide')!
    pracGuide.fadedPractice!.finalStepSummary = 'Final step \uD800 summary.'
    expect(() => validateLearnV2TeachingCandidateV2(badSurrogateFinal, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })).toThrow(/prohibited control, format, or unpaired surrogate/)

    const crlfGuide = structuredClone(candidate)
    const crlfRetGuide = crlfGuide.surfaces.find(s => s.role === 'retrieval_guide')!
    crlfRetGuide.comparisonGuide!.essentialPoints = ['Line one\r\nLine two.']
    crlfRetGuide.canonicalText = canonicalLearnV2SurfaceText(crlfRetGuide.body, crlfRetGuide.comparisonGuide)
    crlfRetGuide.canonicalTextDigest = sha256LearnDigest(crlfRetGuide.canonicalText)
    crlfRetGuide.ranges = [{ startCodeUnit: 0, endCodeUnit: crlfRetGuide.canonicalText.length, kind: 'assertion', claimOrders: [...crlfRetGuide.claimOrders] }]
    crlfGuide.surfaceManifestDigest = computeSurfaceManifestDigest(crlfGuide.surfaces)
    const validatedCrlf = validateLearnV2TeachingCandidateV2(crlfGuide, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })
    expect(validatedCrlf.surfaces.find(s => s.role === 'retrieval_guide')!.comparisonGuide!.essentialPoints).toEqual(['Line one\nLine two.'])
  })
})

describe('Phase D3 Stage B Final Review regression suite', () => {
  test('P1-1 & P3-2: catches 1-hyphen GFM tables, spaces+tab column-4 lines, paragraph-prefixed malformed tables, and preserves ### C#', () => {
    // 1-hyphen GFM table separator (| - | - | - |) catches code-span pipe XSS and 15-col tables
    const singleDashXss = '| `<script>alert(1)</script>|x` | b | c |\n| - | - | - |\n| 1 | 2 | 3 |'
    expect(parseAndValidateLearnMarkdown(singleDashXss).ok).toBe(false)

    const fifteenColsHeader = Array.from({ length: 15 }, (_, i) => `c${i}`).join('|')
    const fifteenColsSep = Array.from({ length: 15 }, () => '-').join('|')
    const fifteenColsRow = Array.from({ length: 15 }, (_, i) => `v${i}`).join('|')
    const wideTable = parseAndValidateLearnMarkdown(`${fifteenColsHeader}\n${fifteenColsSep}\n${fifteenColsRow}`)
    expect(wideTable.ok).toBe(false)
    if (!wideTable.ok) expect(wideTable.code).toBe('invalid_table')

    // 1..3 spaces followed by \t advances to tab stop column 4 -> rejected at block start
    for (const spaceTab of [' \t```js\nalert(1)\n```', '  \t::alert', '   \t[a]: https://example.com']) {
      const res = parseAndValidateLearnMarkdown(spaceTab)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('unsupported_markdown_node')
    }

    // Prefixing a paragraph line before a malformed table with pipe crossing code span still rejects as invalid_table
    const prefixedMalformed = parseAndValidateLearnMarkdown(
      'Intro paragraph line\n| `a | <script>alert(1)</script>` | b | c |\n| - | - | - |',
    )
    expect(prefixedMalformed.ok).toBe(false)
    if (!prefixedMalformed.ok) expect(prefixedMalformed.code).toBe('invalid_table')

    // P3-2: ATX heading closing hashes require preceding whitespace per CommonMark §4.2
    const cSharpHeading = parseAndValidateLearnMarkdown('### C#')
    expect(cSharpHeading.ok).toBe(true)
    if (cSharpHeading.ok) {
      expect(cSharpHeading.ast.children).toEqual([
        { type: 'heading', depth: 3, children: [{ type: 'text', value: 'C#' }] },
      ])
    }
    const closingHashes = parseAndValidateLearnMarkdown('### C# ###')
    expect(closingHashes.ok).toBe(true)
    if (closingHashes.ok) {
      expect(closingHashes.ast.children).toEqual([
        { type: 'heading', depth: 3, children: [{ type: 'text', value: 'C#' }] },
      ])
    }
  })

  test('P1-3 & P2-2: projects valid compact 12-column table expanding past 4,000 plainText chars and blocks bidi/surrogate in public guide schemas', () => {
    // P1-3: Valid 12-col compact table (< 4,000 source chars, <= 512 nodes) whose plainText expands past 4,000 chars
    const header = Array.from({ length: 12 }, (_, c) => `HeaderCol${String(c).padStart(2, '0')}XYZ`).join('|')
    const sep = Array.from({ length: 12 }, () => '-').join('|')
    const dataRows = Array.from({ length: 19 }, (_, r) =>
      Array.from({ length: 12 }, (_, c) => `Val${String(r).padStart(2, '0')}Col${String(c).padStart(2, '0')}ABCD`).join('|'),
    )
    const compactTableMarkdown = [header, sep, ...dataRows].join('\n')
    expect(compactTableMarkdown.length).toBeLessThan(4_000)

    const body = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown' as const, source: compactTableMarkdown, claimOrders: [1] }],
    }
    const richCheck = validateLearnRichContent(body, { allowedClaimOrders: [1] })
    expect(richCheck.ok).toBe(true)
    const plainText = learnRichContentToPlainText(body)
    expect(plainText.length).toBeGreaterThan(4_000)
    expect(plainText.length).toBeLessThanOrEqual(6_000)

    const candidate = createRichT0TeachingCandidateV2()
    const explanation = candidate.surfaces.find(s => s.role === 'explanation_body')!
    explanation.body = body
    explanation.canonicalText = canonicalLearnV2SurfaceText(body, null)
    explanation.canonicalTextDigest = sha256LearnDigest(explanation.canonicalText)
    explanation.ranges = [{ startCodeUnit: 0, endCodeUnit: explanation.canonicalText.length, kind: 'assertion', claimOrders: [1] }]
    explanation.claimOrders = [1]
    candidate.surfaceManifestDigest = computeSurfaceManifestDigest(candidate.surfaces)

    const validated = validateLearnV2TeachingCandidateV2(candidate, {
      primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      acceptedRetrievalSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      retrievalTargetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      failedCaseAlias: 'case_prior_failed_z',
    })
    const fixtures = buildAllTeachingApiFixtures()
    if (fixtures.today.afterPredictionAccepted.status !== 'available') {
      throw new Error('Expected available afterPredictionAccepted fixture')
    }
    const projected = projectLearnTeachingForPlayer(validated, {
      player: 'today',
      studySessionId: FIXTURE_IDS.studySessionId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 1,
      objectiveMetadata: fixtures.today.afterPredictionAccepted.objectiveMetadata,
      scheduleMetadata: fixtures.today.afterPredictionAccepted.scheduleMetadata,
      stageState: fixtures.today.afterPredictionAccepted.stageState,
    })
    expect(projected.status).toBe('available')
    if (projected.status === 'available') {
      const projExp = projected.surfaces.find(s => s.role === 'explanation_body')!
      expect(projExp.plainText).toBe(plainText)
      expect(projExp.plainText.length).toBeGreaterThan(4_000)
    }

    // P2-2: Public guide & faded-practice guide schemas reject bidi controls and unpaired UTF-16 surrogates
    expect(learnPublicComparisonGuideSchema.safeParse({
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      essentialPoints: ['Safe text with bidi\u202E override.'],
    }).success).toBe(false)
    expect(learnPublicComparisonGuideSchema.safeParse({
      feedbackMode: 'reference_comparison',
      evaluationStatus: 'not_evaluated',
      essentialPoints: ['Unpaired surrogate \uD800 point.'],
    }).success).toBe(false)
    expect(learnPublicFadedPracticeGuideSchema.safeParse({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
      finalStepSummary: 'Final step\u0007bell control.',
    }).success).toBe(false)
    expect(learnPublicFadedPracticeGuideSchema.safeParse({
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
      finalStepSummary: 'Final step \uD800 surrogate.',
    }).success).toBe(false)
  })

  test('Stage B R2 P1-1, P1-2, P3-1: closes blockquote/list/paragraph/1-col-table differentials, enforces shared 6000-unit plainText cap, and rejects empty ### ### headings', () => {
    // P1-1(a): Blockquote >\t leaves leading tab and fails indented-code guard
    expect(parseAndValidateLearnMarkdown('>\t```js\n>\t<script>alert(1)</script>\n>\t```').ok).toBe(false)
    expect(parseAndValidateLearnMarkdown('>quote line').ok).toBe(true)

    // P1-1(b): Exact CommonMark §5.2 list marker width, 1..9 digit cap, )-ordered rejection, and blank-first-line rejection
    for (const badList of [
      '- ```js\n <script>alert(1)</script>\n ```',
      '1. ```js\n <script>alert(1)</script>\n ```',
      '-   ```js\n  <script>alert(1)</script>\n  ```',
      '-     ```js\n     code\n     ```',
      '-\t   ```js\n     code\n     ```',
      '10) `\n    <script>alert(1)</script>\n    `',
      '1)  `\n    <script>alert(1)</script>\n    `',
      '10) - `\n    - x <script>alert(1)</script> `',
      '-\n  `\n    <script>alert(1)</script>\n  `',
      '1.\n   `\n    <script>alert(1)</script>\n   `',
      '1234567890. ~~~js\n            <script>alert(1)</script>\n            ~~~',
      '1234567890. ```js\n            <script>alert(1)</script>\n            ````',
    ]) {
      expect(parseAndValidateLearnMarkdown(badList).ok).toBe(false)
    }
    expect(parseAndValidateLearnMarkdown('- parent\n  - nested').ok).toBe(true)
    expect(parseAndValidateLearnMarkdown('1. first\n   continued').ok).toBe(true)

    // P1-1(c): Paragraph continuation interrupts on HTML block starts, thematic breaks, and )-ordered lists
    for (const badParagraphBreak of [
      'Intro `\n<script>alert(1)</script>\n`',
      'Intro `\n***\n<script>alert(1)</script>\n`',
      'Intro `\n___\n<script>alert(1)</script>\n`',
    ]) {
      const res = parseAndValidateLearnMarkdown(badParagraphBreak)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('raw_html_rejected')
    }
    const parenOrderedBreak = parseAndValidateLearnMarkdown('Intro `\n1) item\n<script>alert(1)</script>\n`')
    expect(parenOrderedBreak.ok).toBe(false)
    if (!parenOrderedBreak.ok) expect(parenOrderedBreak.code).toBe('unsupported_markdown_node')

    // P1-1(d) & P2: GFM 1-column tables require alignment colon when delimiter has no pipe (matching @nuxtjs/mdc Setext H2 precedence)
    const oneColHeaderPiped = parseAndValidateLearnMarkdown('| Header |\n:---:\n| Cell |')
    expect(oneColHeaderPiped.ok).toBe(true)
    if (oneColHeaderPiped.ok) expect(oneColHeaderPiped.ast.children[0]!.type).toBe('table')

    for (const setextH2PipeHeader of ['| Header |\n---\n| Cell |', '| a |\n-\n| b |']) {
      const res = parseAndValidateLearnMarkdown(setextH2PipeHeader)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('unsupported_heading_depth')
    }

    const oneColSepPiped = parseAndValidateLearnMarkdown('Header\n| - |\nCell')
    expect(oneColSepPiped.ok).toBe(true)
    if (oneColSepPiped.ok) expect(oneColSepPiped.ast.children[0]!.type).toBe('table')

    expect(parseAndValidateLearnMarkdown('Header\n| - |\nfoo <script>alert(1)</script>').ok).toBe(false)
    const oneColPipeCross = parseAndValidateLearnMarkdown('| `a | <script>alert(1)</script>` |\n:-:')
    expect(oneColPipeCross.ok).toBe(false)
    if (!oneColPipeCross.ok) expect(oneColPipeCross.code).toBe('invalid_table')

    const twoColPipeLessRow = parseAndValidateLearnMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\npipe-less continuation')
    expect(twoColPipeLessRow.ok).toBe(false)
    if (!twoColPipeLessRow.ok) expect(twoColPipeLessRow.code).toBe('invalid_table')

    expect(parseAndValidateLearnMarkdown('| a | b |\n| - | - |\n| 1 | 2 |\n### Following heading').ok).toBe(true)

    // P1-2: Shared maxPlainTextCodeUnits (6,000) enforced inside validateLearnRichContent at publication time
    expect(LEARN_RICH_CONTENT_LIMITS.maxPlainTextCodeUnits).toBe(6_000)
    // Case 1: Non-ASCII URL percent-encoding expansion (< 4,000 source chars, > 6,000 plainText chars)
    const nonAsciiPath = 'é'.repeat(300) // encodes to 1,800 chars (%C3%A9 x 300)
    const expandingLinksMarkdown = Array.from({ length: 4 }, (_, idx) => `[L${idx}](https://example.org/${nonAsciiPath})`).join(' ')
    expect(expandingLinksMarkdown.length).toBeLessThan(4_000)
    const expandingLinksCheck = validateLearnRichContent({
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown', source: expandingLinksMarkdown, claimOrders: [0] }],
    }, { allowedClaimOrders: [0] })
    expect(expandingLinksCheck.ok).toBe(false)
    if (!expandingLinksCheck.ok) expect(expandingLinksCheck.code).toBe('code_unit_limit_exceeded')

    // Case 2: Deep blockquote wrapping a multi-line code fence expands prefix on every line past 6,000 plainText chars
    const deepBlockquoteCode = [
      '>>>>>>```',
      ...Array.from({ length: 490 }, () => '>>>>>>a'),
      '>>>>>>```',
    ].join('\n')
    expect(deepBlockquoteCode.length).toBeLessThan(4_000)
    const deepQuoteCheck = validateLearnRichContent({
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'markdown', source: deepBlockquoteCode, claimOrders: [0] }],
    }, { allowedClaimOrders: [0] })
    expect(deepQuoteCheck.ok).toBe(false)
    if (!deepQuoteCheck.ok) expect(deepQuoteCheck.code).toBe('code_unit_limit_exceeded')

    // P3-1: Empty closing-hash ATX headings rejected cleanly; valid # inside heading text preserved
    for (const emptyAtx of ['### ###', '#### ####', '###   ', '###']) {
      const res = parseAndValidateLearnMarkdown(emptyAtx)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe('invalid_text')
    }
    expect(parseAndValidateLearnMarkdown('### #1 Priority').ok).toBe(true)
  })
})
