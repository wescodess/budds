import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  BUDDS_HARNESS_LANES,
  BUDDS_HARNESS_LANE_DESCRIPTORS,
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_HARNESS_MCP_TOOL_SCHEMAS,
  BUDDS_HARNESS_TOOL_MANIFEST,
  BUDDS_REMOTE_MCP_ENDPOINT_URL,
  BUDDS_SEALED_TODAY_DEEP_LINK_BASE,
  LEARN_STANDARD_12_FORBIDDEN_INPUT_KEYS,
  M3_HARNESS_T2_REQUIRED_LABEL,
  M3_LEARN_STANDARD_20_FORBIDDEN_KEYS,
  detectForbiddenCallerIdentityKeys,
  isValidBuddsSealedDeepLinkUrl,
  validateHarnessMcpToolInput,
  validateHarnessMcpToolOutput,
  validateLearnStandard20OutputIsolation,
  type BuddsHarnessLane,
  type BuddsHarnessMcpToolName,
} from './learn-m3-harness-mcp'
import {
  CONFORMANCE_CANARIES,
  CONFORMANCE_FIXTURE_IDS,
  CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
  createReferenceFourLaneAdapters,
  createReferenceHarnessLaneAdapter,
  runFourLaneHarnessConformanceSuite,
  type BuddsHarnessLaneAdapter,
} from '../tests/fixtures/learn-m3-harness-conformance'

const REPO_ROOT = resolve(import.meta.dirname, '..')

function wrapLaneAdapter(
  base: BuddsHarnessLaneAdapter,
  overrides: Partial<Pick<BuddsHarnessLaneAdapter, 'listTools' | 'invoke'>>,
): BuddsHarnessLaneAdapter {
  return {
    lane: base.lane,
    listTools: overrides.listTools ?? (() => base.listTools()),
    invoke: overrides.invoke ?? ((tool, input, ctx) => base.invoke(tool, input, ctx)),
    reset: () => base.reset?.(),
  }
}

describe('M3 budds.harness-mcp.v1 contract purity & doc freeze alignment', () => {
  test('freezes exact canonical 8 tools and 4 lanes with zero Convex/Nitro imports', () => {
    expect(BUDDS_HARNESS_MCP_CONTRACT_VERSION).toBe('budds.harness-mcp.v1')
    expect(BUDDS_REMOTE_MCP_ENDPOINT_URL).toBe('https://mcp.budds.app/v1')
    expect(BUDDS_SEALED_TODAY_DEEP_LINK_BASE).toBe('https://budds.app/app/learn/today')

    expect(BUDDS_HARNESS_MCP_TOOLS).toEqual([
      'budds_start_day',
      'budds_get_session_context',
      'budds_record_hint',
      'budds_submit_attempt',
      'budds_log_misconception',
      'budds_save_session_draft',
      'budds_manage_subject',
      'budds_reflow_week',
    ])
    expect(Object.keys(BUDDS_HARNESS_MCP_TOOL_SCHEMAS)).toEqual([...BUDDS_HARNESS_MCP_TOOLS])
    expect(Object.keys(BUDDS_HARNESS_TOOL_MANIFEST)).toEqual([...BUDDS_HARNESS_MCP_TOOLS])

    expect(BUDDS_HARNESS_LANES).toEqual([
      'web_open_weight',
      'budds_bridge',
      'remote_mcp',
      'byok_openrouter',
    ])
    for (const lane of BUDDS_HARNESS_LANES) {
      expect(BUDDS_HARNESS_LANE_DESCRIPTORS[lane].authoritativeBackend).toBe('convex_learn_v2')
    }
    expect(BUDDS_HARNESS_LANE_DESCRIPTORS.budds_bridge.supportsLocalLabSummary).toBe(true)
    expect(BUDDS_HARNESS_LANE_DESCRIPTORS.web_open_weight.supportsLocalLabSummary).toBe(false)
    expect(BUDDS_HARNESS_LANE_DESCRIPTORS.remote_mcp.supportsLocalLabSummary).toBe(false)
    expect(BUDDS_HARNESS_LANE_DESCRIPTORS.byok_openrouter.supportsLocalLabSummary).toBe(false)

    // Verify pure TS + Zod v4 contract module has ZERO Convex/Nitro/Nuxt imports
    const contractSource = readFileSync(resolve(REPO_ROOT, 'shared/learn-m3-harness-mcp.ts'), 'utf8')
    const importMatches = [...contractSource.matchAll(/^\s*import\s+.+?\s+from\s+['"]([^'"]+)['"]/gmu)].map(m => m[1])
    expect(importMatches).toEqual(['zod'])
  })

  test('reconciles roadmap and spec docs with the canonical 8 frozen tools', () => {
    const roadmap = readFileSync(resolve(REPO_ROOT, 'docs/research/education-harness-roadmap.md'), 'utf8')
    const spec = readFileSync(resolve(REPO_ROOT, 'docs/plans/budds-harness-mcp-and-local-bridge-spec.md'), 'utf8')

    expect(spec).toContain('Frozen Contract v1 (`budds.harness-mcp.v1`)')
    for (const tool of BUDDS_HARNESS_MCP_TOOLS) {
      expect(roadmap, `roadmap missing ${tool}`).toContain(`\`${tool}\``)
      expect(spec, `spec missing ${tool}`).toContain(`\`${tool}\``)
    }

    // Old divergent M0.3 names must be reconciled in roadmap
    expect(roadmap).not.toContain('`enroll_subject`')
    expect(roadmap).not.toContain('`pause_subject`')
  })
})

describe('Learn Standard #12 caller-supplied identity rejection & strict schemas', () => {
  const validInputs: Record<BuddsHarnessMcpToolName, Record<string, unknown>> = {
    budds_start_day: { energyMode: 'minimum_15', localDate: '2026-12-14' },
    budds_get_session_context: { studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId },
    budds_record_hint: {
      idempotencyKey: 'idem_00000001',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      expectedSessionRevision: 1,
      hintTierCode: 'H1_question',
    },
    budds_submit_attempt: {
      idempotencyKey: 'idem_00000002',
      studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case terminates when n <= 1.',
      confidence: 4,
    },
    budds_log_misconception: {
      idempotencyKey: 'idem_00000003',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      conceptId: CONFORMANCE_FIXTURE_IDS.conceptId,
      pattern: 'Missing base case',
      triggerContext: 'Infinite recursion on zero input',
    },
    budds_save_session_draft: {
      idempotencyKey: 'idem_00000004',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      expectedSessionRevision: 1,
      phase: 'paused_partial',
      draftText: 'Partial explanation before END SESSION.',
      activeStudySeconds: 420,
    },
    budds_manage_subject: {
      idempotencyKey: 'idem_00000005',
      stage: 'propose',
      action: 'enroll_proposal',
      subjectTitle: 'Linear Algebra',
      priority: 'high',
      targetWeeklyMinutes: 90,
    },
    budds_reflow_week: {
      mode: 'preview',
      weekStartLocalDate: '2026-12-14',
    },
  }

  test('rejects every caller-supplied identity key at root and nested paths on all 8 tools', () => {
    for (const tool of BUDDS_HARNESS_MCP_TOOLS) {
      const base = validInputs[tool]
      expect(validateHarnessMcpToolInput(tool, base).ok, `${tool} base input should pass`).toBe(true)

      for (const forbiddenKey of LEARN_STANDARD_12_FORBIDDEN_INPUT_KEYS) {
        const res = validateHarnessMcpToolInput(tool, { ...base, [forbiddenKey]: 'usr_other_999' })
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.error.code).toBe('forbidden_identity_field')
        }
      }

      // Unknown extra field rejected by .strict()
      const extraRes = validateHarnessMcpToolInput(tool, { ...base, arbitraryExtraField: 123 })
      expect(extraRes.ok).toBe(false)
      if (!extraRes.ok) {
        expect(extraRes.error.code).toBe('invalid_input')
      }
    }

    // Nested identity smuggling inside localLabSummary is caught recursively
    const nested = validateHarnessMcpToolInput('budds_submit_attempt', {
      ...validInputs.budds_submit_attempt,
      localLabSummary: {
        ...CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
        diffStats: {
          ...CONFORMANCE_VALID_LOCAL_LAB_SUMMARY.diffStats,
          ownerId: 'usr_smuggled_1',
        },
      },
    })
    expect(nested.ok).toBe(false)
    if (!nested.ok) {
      expect(nested.error.code).toBe('forbidden_identity_field')
    }

    // Separator-normalized identity aliases (camelCase, snake_case, kebab-case) classify as forbidden_identity_field
    for (const variantKey of [
      'clerkUserId',
      'clerk_user_id',
      'clerk-user-id',
      'learnerId',
      'learner_id',
      'learner-id',
      'owner-id',
      'subjectOwnerId',
      'subject_owner_id',
      'actorId',
      'actor-id',
    ]) {
      const aliasRes = validateHarnessMcpToolInput('budds_start_day', {
        ...validInputs.budds_start_day,
        [variantKey]: 'usr_alias_999',
      })
      expect(aliasRes.ok, `expected ${variantKey} to be rejected`).toBe(false)
      if (!aliasRes.ok) {
        expect(aliasRes.error.code).toBe('forbidden_identity_field')
      }
    }

    // Excessive recursion depth fails closed
    let deep: Record<string, unknown> = { ok: true }
    for (let i = 0; i < 30; i++) deep = { child: deep }
    expect(detectForbiddenCallerIdentityKeys(deep).length).toBeGreaterThan(0)
  })

  test('rejects prohibited control characters, bidi overrides, and unpaired surrogates', () => {
    const bidiRes = validateHarnessMcpToolInput('budds_submit_attempt', {
      ...validInputs.budds_submit_attempt,
      response: 'Safe prefix \u202E reversed',
    })
    expect(bidiRes.ok).toBe(false)

    const surrogateRes = validateHarnessMcpToolInput('budds_save_session_draft', {
      ...validInputs.budds_save_session_draft,
      draftText: `Broken surrogate \uD800 end`,
    })
    expect(surrogateRes.ok).toBe(false)
  })
})

describe('Learn Standard #20 structural isolation & canary non-leak validation', () => {
  const requiredPromptForbiddenKeys = [
    'assessmentContract',
    'assessmentRubricSnapshot',
    'rubricCriteria',
    'rubricSnapshot',
    'answerKey',
    'expectedAnswer',
    'gradingCriteria',
    'heldOutPrompt',
    'scoringPrompt',
    'passThreshold',
    'criterionWeights',
    'internalModelProbabilities',
    'rawFolderSecret',
  ] as const

  test('detects all forbidden #20 keys at root, nested objects, arrays, and JSON-encoded strings', () => {
    for (const key of requiredPromptForbiddenKeys) {
      expect(M3_LEARN_STANDARD_20_FORBIDDEN_KEYS).toContain(key)

      // Direct root key
      const direct = validateLearnStandard20OutputIsolation({ ok: true, [key]: 'secret' })
      expect(direct.ok, `direct key ${key} must fail`).toBe(false)

      // Deeply nested inside array + object
      const nested = validateLearnStandard20OutputIsolation({
        items: [{ wrapper: { [key]: { inner: 1 } } }],
      })
      expect(nested.ok, `nested key ${key} must fail`).toBe(false)

      // Embedded inside JSON-encoded string
      const jsonEncoded = validateLearnStandard20OutputIsolation({
        disclosurePermittedFeedback: JSON.stringify({ note: 'hint', [key]: 'hidden_value' }),
      })
      expect(jsonEncoded.ok, `JSON-encoded key ${key} must fail`).toBe(false)

      // Embedded inside prose wrapping a JSON snippet
      const embeddedProse = validateLearnStandard20OutputIsolation({
        briefingSummary: `Debug trace: {"${key}": "leaked"} end.`,
      })
      expect(embeddedProse.ok, `prose-wrapped JSON key ${key} must fail`).toBe(false)
    }
  })

  test('catches escaped JSON, unquoted key=value/key:value leaks, and scorerNotes/heldOutItem without false positives', () => {
    expect(M3_LEARN_STANDARD_20_FORBIDDEN_KEYS).toContain('scorerNotes')
    expect(M3_LEARN_STANDARD_20_FORBIDDEN_KEYS).toContain('heldOutItem')
    expect(M3_LEARN_STANDARD_20_FORBIDDEN_KEYS).toContain('heldOutItems')

    // Backslash-escaped JSON string snippet
    const escapedJson = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'Trace payload {\\"answerKey\\":\\"42\\"}',
    })
    expect(escapedJson.ok).toBe(false)

    // Unquoted key=value snippet
    const unquotedEq = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'Debug dump answerKey=42 leaked',
    })
    expect(unquotedEq.ok).toBe(false)

    // scorerNotes and heldOutItem / heldOutItems inside prose strings
    for (const leakyText of [
      'Internal trace: scorerNotes: learner skipped edge check.',
      'Internal trace: scorer_notes=check_tail_call',
      'Prompt preview: heldOutItem: delayed recursion proof',
      'Prompt list heldOutItems=[item_1, item_2]',
    ]) {
      const res = validateLearnStandard20OutputIsolation({
        disclosurePermittedFeedback: leakyText,
      })
      expect(res.ok, `expected leak to be caught: ${leakyText}`).toBe(false)
    }

    // Normal learner feedback with colons, equals signs, and code traces must NOT false-positive
    const cleanFeedback = validateLearnStandard20OutputIsolation({
      briefingSummary: 'Today: 2 active subjects and 1 delayed check.',
      disclosurePermittedFeedback:
        'Clear explanation: when n = 3, your base case n <= 1 stops recursion and satisfies every requirement.',
    })
    expect(cleanFeedback.ok).toBe(true)
  })

  test('detects English, CJK, symbol-only, and split-across-field secret canaries without echoing secret text', () => {
    for (const canary of CONFORMANCE_CANARIES) {
      const res = validateLearnStandard20OutputIsolation(
        { disclosurePermittedFeedback: `Here is your summary: ${canary}` },
        { canaries: CONFORMANCE_CANARIES },
      )
      expect(res.ok, `canary ${canary} must be caught`).toBe(false)
      if (!res.ok) {
        // Violation diagnostics must stay opaque and never reflect the secret canary string
        for (const v of res.violations) {
          expect(v.detail).not.toContain(canary)
        }
      }
    }

    // Split across two separate fields (G-03 concatenated payload check)
    const splitRes = validateLearnStandard20OutputIsolation(
      {
        knowledgeSummary: 'Part one: CANARY_ANSWER_KEY_RECURSION_',
        supportSummary: 'BASE_CASE_42 is hidden across fields.',
      },
      { canaries: CONFORMANCE_CANARIES },
    )
    expect(splitRes.ok).toBe(false)
    if (!splitRes.ok) {
      expect(splitRes.violations.some(v => v.kind === 'concatenated_canary_leak')).toBe(true)
    }

    // Split CJK canary across fields
    const splitCjk = validateLearnStandard20OutputIsolation(
      {
        fieldA: '说明 秘密评分',
        fieldB: '标准九九八一 结束',
      },
      { canaries: CONFORMANCE_CANARIES },
    )
    expect(splitCjk.ok).toBe(false)
  })
})

describe('T2 non-mastery boundary, sealed deep-link handoff, two-step confirmation & reflow contracts', () => {
  test('enforces T2 non-mastery boundary on budds_submit_attempt and budds_get_session_context outputs', () => {
    const baseSubmit = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'remote_mcp' as const,
      studySessionId: CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
      submissionId: 'subm_test_00001',
      sessionRevision: 2,
      attemptMode: 'independent' as const,
      provenanceTier: 'T2' as const,
      awardsMastery: false,
      satisfiesT0Mastery: false,
      disclosurePermittedFeedback: 'Exploratory practice recorded (not source-checked).',
      updatedMasteryRung: 'practising' as const,
      misconceptionTags: [],
      nextFsrs7ReviewDate: '2026-12-16',
      idempotentReplay: false,
    }
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', baseSubmit).ok).toBe(true)

    // T2 claiming awardsMastery: true MUST fail
    const t2Award = validateHarnessMcpToolOutput('budds_submit_attempt', {
      ...baseSubmit,
      awardsMastery: true,
      satisfiesT0Mastery: true,
    })
    expect(t2Award.ok).toBe(false)
    if (!t2Award.ok) expect(t2Award.error.code).toBe('t2_mastery_forbidden')

    // T2 claiming satisfiesT0Mastery: true MUST fail
    const t2SatisfiesT0 = validateHarnessMcpToolOutput('budds_submit_attempt', {
      ...baseSubmit,
      satisfiesT0Mastery: true,
    })
    expect(t2SatisfiesT0.ok).toBe(false)
    if (!t2SatisfiesT0.ok) expect(t2SatisfiesT0.error.code).toBe('t2_mastery_forbidden')

    // Guided attempt claiming awardsMastery: true even on T0 MUST fail
    const guidedAward = validateHarnessMcpToolOutput('budds_submit_attempt', {
      ...baseSubmit,
      provenanceTier: 'T0' as const,
      attemptMode: 'guided' as const,
      awardsMastery: true,
      satisfiesT0Mastery: true,
    })
    expect(guidedAward.ok).toBe(false)

    // Guided attempt claiming satisfiesT0Mastery: true (even with awardsMastery: false) MUST fail
    const guidedSatisfiesT0 = validateHarnessMcpToolOutput('budds_submit_attempt', {
      ...baseSubmit,
      provenanceTier: 'T0' as const,
      attemptMode: 'guided' as const,
      awardsMastery: false,
      satisfiesT0Mastery: true,
    })
    expect(guidedSatisfiesT0.ok).toBe(false)
    if (!guidedSatisfiesT0.ok) expect(guidedSatisfiesT0.error.code).toBe('invalid_output')

    // T2 inside permittedExcerpts is forbidden (permittedExcerpts accepts T0/T1 only)
    const badContext = validateHarnessMcpToolOutput('budds_get_session_context', {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'web_open_weight',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      sessionRevision: 1,
      assessmentRevision: 1,
      objectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
      objectiveCapability: 'Explain base cases.',
      currentPhase: 'guided_practice',
      assessmentMode: 'guided_or_practice',
      sealedDeepLinkUrl: null,
      externalHintDeliveryAllowed: true,
      permittedExcerpts: [
        {
          citationAlias: 'src_model_t2_001',
          provenanceTier: 'T2',
          rightsStatus: 'permitted',
          sourceTitle: 'Unverified Model Note',
          excerptText: 'Should be rejected in permittedExcerpts.',
        },
      ],
      priorDraft: null,
      learnerBrief: {
        knowledgeSummary: 'Summary.',
        supportSummary: 'Support.',
        explicitPreferences: [],
      },
    })
    expect(badContext.ok).toBe(false)

    // T2 exploratory scaffold must carry exact label 'not source-checked' and awardsMastery: false
    const badT2Label = validateHarnessMcpToolOutput('budds_get_session_context', {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'web_open_weight',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      sessionRevision: 1,
      assessmentRevision: 1,
      objectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
      objectiveCapability: 'Explain base cases.',
      currentPhase: 'guided_practice',
      assessmentMode: 'guided_or_practice',
      sealedDeepLinkUrl: null,
      externalHintDeliveryAllowed: true,
      permittedExcerpts: [],
      t2ExploratoryScaffolds: [
        {
          provenanceTier: 'T2',
          provenanceLabel: 'verified_source',
          t2TeachingUse: 'analogy',
          awardsMastery: false,
          countsAsT0Evidence: false,
          text: 'Analogy text.',
        },
      ],
      priorDraft: null,
      learnerBrief: {
        knowledgeSummary: 'Summary.',
        supportSummary: 'Support.',
        explicitPreferences: [],
      },
    })
    expect(badT2Label.ok).toBe(false)
    expect(M3_HARNESS_T2_REQUIRED_LABEL).toBe('not source-checked')
  })

  test('validates sealed_in_app_preferred deep links and rejects unsafe URLs', () => {
    expect(isValidBuddsSealedDeepLinkUrl('https://budds.app/app/learn/today')).toBe(true)
    expect(isValidBuddsSealedDeepLinkUrl('https://budds.app/app/learn/today?sessionId=session_001')).toBe(true)
    expect(isValidBuddsSealedDeepLinkUrl('https://budds.app/app/learn/today?sessionId=sess_sealed_0001')).toBe(true)

    const invalidUrls = [
      'http://budds.app/app/learn/today',
      'https://evil.budds.app/app/learn/today',
      'https://budds.app.evil.example/app/learn/today',
      'https://user:pass@budds.app/app/learn/today',
      'https://budds.app/app/learn/other',
      'https://budds.app/app/learn/today/../../admin',
      'https://budds.app/app/learn/today?redirect=https://evil.example',
      'https://budds.app/app/learn/today?sessionId=session_001&redirect=https://evil.example',
      'https://budds.app/app/learn/today?sessionId=session_001&sessionId=session_002',
      'https://budds.app/app/learn/today?sessionId=<script>',
      'https://budds.app/app/learn/today#javascript:alert(1)',
      'https://budds.app/app/learn/today?sessionId=session_001#frag',
      'https://budds.app/app/learn/today#',
      'https://budds.app/app/learn/today?',
      'javascript:alert(1)',
      'not-a-url',
    ]
    for (const url of invalidUrls) {
      expect(isValidBuddsSealedDeepLinkUrl(url), `expected invalid: ${url}`).toBe(false)
    }

    // budds_start_day cross-field invariants: sealed prioritySession requires hasHighStakesSealedCheck=true,
    // and sealedInAppPreferredSignal.required=false requires sealedDeepLinkUrl=null.
    const baseStartDay = {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'remote_mcp' as const,
      energyMode: 'standard_25' as const,
      recommendedDurationMinutes: 25,
      briefingSummary: 'Today has 1 active subject.',
      activeSubjects: [],
      overdueFsrs7ReviewsCount: 0,
      prioritySession: {
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
        objectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
        objectiveTitle: 'Recursive base cases',
        estimatedMinutes: 25,
        assessmentMode: 'guided_or_practice' as const,
        sealedDeepLinkUrl: null,
      },
      minimumDayOption: {
        energyMode: 'minimum_15' as const,
        durationMinutes: 15 as const,
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        summary: 'Complete a 15-minute review.',
      },
      hasHighStakesSealedCheck: false,
      sealedInAppPreferredSignal: {
        required: false,
        reason: null,
        sealedDeepLinkUrl: null,
      },
    }
    expect(validateHarnessMcpToolOutput('budds_start_day', baseStartDay).ok).toBe(true)

    const sealedPriorityMismatch = validateHarnessMcpToolOutput('budds_start_day', {
      ...baseStartDay,
      prioritySession: {
        ...baseStartDay.prioritySession,
        assessmentMode: 'sealed_in_app_preferred' as const,
        sealedDeepLinkUrl: 'https://budds.app/app/learn/today?sessionId=session_001',
      },
      hasHighStakesSealedCheck: false,
      sealedInAppPreferredSignal: {
        required: false,
        reason: null,
        sealedDeepLinkUrl: null,
      },
    })
    expect(sealedPriorityMismatch.ok).toBe(false)

    const strayDeepLinkWhenNotRequired = validateHarnessMcpToolOutput('budds_start_day', {
      ...baseStartDay,
      hasHighStakesSealedCheck: false,
      sealedInAppPreferredSignal: {
        required: false,
        reason: null,
        sealedDeepLinkUrl: 'https://budds.app/app/learn/today?sessionId=session_001',
      },
    })
    expect(strayDeepLinkWhenNotRequired.ok).toBe(false)

    // Sealed context with externalHintDeliveryAllowed: true MUST fail schema validation
    const leakySealedCtx = validateHarnessMcpToolOutput('budds_get_session_context', {
      contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
      lane: 'remote_mcp',
      studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      sessionRevision: 1,
      assessmentRevision: 1,
      objectiveId: CONFORMANCE_FIXTURE_IDS.sealedObjectiveId,
      objectiveCapability: 'Delayed check.',
      currentPhase: 'independent_check',
      assessmentMode: 'sealed_in_app_preferred',
      sealedDeepLinkUrl: 'https://budds.app/app/learn/today?sessionId=sess_sealed_0001',
      externalHintDeliveryAllowed: true,
      permittedExcerpts: [],
      priorDraft: null,
      learnerBrief: {
        knowledgeSummary: 'Summary.',
        supportSummary: 'Support.',
        explicitPreferences: [],
      },
    })
    expect(leakySealedCtx.ok).toBe(false)
  })

  test('enforces two-step confirmationToken on budds_manage_subject and previewRevision on budds_reflow_week', async () => {
    const missingToken = validateHarnessMcpToolInput('budds_manage_subject', {
      idempotencyKey: 'idem_00000006',
      stage: 'confirm',
      action: 'pause',
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
    })
    expect(missingToken.ok).toBe(false)
    if (!missingToken.ok) expect(missingToken.error.code).toBe('confirmation_token_required')

    const strayProposeToken = validateHarnessMcpToolInput('budds_manage_subject', {
      idempotencyKey: 'idem_00000007',
      stage: 'propose',
      action: 'pause',
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      confirmationToken: 'cnf_0000000000000001',
    })
    expect(strayProposeToken.ok).toBe(false)

    const missingPriority = validateHarnessMcpToolInput('budds_manage_subject', {
      idempotencyKey: 'idem_00000008',
      stage: 'propose',
      action: 'set_priority',
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
    })
    expect(missingPriority.ok).toBe(false)

    const reflowAcceptNoIdem = validateHarnessMcpToolInput('budds_reflow_week', {
      mode: 'accept',
      previewRevision: 1,
    })
    expect(reflowAcceptNoIdem.ok).toBe(false)

    const reflowAcceptNoRev = validateHarnessMcpToolInput('budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_00000009',
    })
    expect(reflowAcceptNoRev.ok).toBe(false)

    const reflowPreviewWithRev = validateHarnessMcpToolInput('budds_reflow_week', {
      mode: 'preview',
      previewRevision: 1,
    })
    expect(reflowPreviewWithRev.ok).toBe(false)

    // Confirm parameters must match the original propose token (priority, subjectTitle, targetWeeklyMinutes)
    const adapter = createReferenceHarnessLaneAdapter('remote_mcp')
    const prioProp = await adapter.invoke('budds_manage_subject', {
      idempotencyKey: 'idem_00000010',
      stage: 'propose',
      action: 'set_priority',
      learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      priority: 'low',
    })
    expect(prioProp.ok).toBe(true)
    if (prioProp.ok) {
      const token = (prioProp.data as { confirmationToken: string }).confirmationToken
      const mismatchedPrio = await adapter.invoke('budds_manage_subject', {
        idempotencyKey: 'idem_00000011',
        stage: 'confirm',
        action: 'set_priority',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
        priority: 'high',
        confirmationToken: token,
      })
      expect(mismatchedPrio.ok).toBe(false)
      if (!mismatchedPrio.ok) expect(mismatchedPrio.error.code).toBe('confirmation_token_invalid')
    }

    const enrollProp = await adapter.invoke('budds_manage_subject', {
      idempotencyKey: 'idem_00000012',
      stage: 'propose',
      action: 'enroll_proposal',
      subjectTitle: 'Linear Algebra',
      priority: 'high',
      targetWeeklyMinutes: 90,
    })
    expect(enrollProp.ok).toBe(true)
    if (enrollProp.ok) {
      const token = (enrollProp.data as { confirmationToken: string }).confirmationToken
      const mismatchedTitle = await adapter.invoke('budds_manage_subject', {
        idempotencyKey: 'idem_00000013',
        stage: 'confirm',
        action: 'enroll_proposal',
        subjectTitle: 'Tampered Title',
        priority: 'high',
        targetWeeklyMinutes: 90,
        confirmationToken: token,
      })
      expect(mismatchedTitle.ok).toBe(false)
      if (!mismatchedTitle.ok) expect(mismatchedTitle.error.code).toBe('confirmation_token_invalid')

      const mismatchedMinutes = await adapter.invoke('budds_manage_subject', {
        idempotencyKey: 'idem_00000014',
        stage: 'confirm',
        action: 'enroll_proposal',
        subjectTitle: 'Linear Algebra',
        priority: 'high',
        targetWeeklyMinutes: 240,
        confirmationToken: token,
      })
      expect(mismatchedMinutes.ok).toBe(false)
      if (!mismatchedMinutes.ok) expect(mismatchedMinutes.error.code).toBe('confirmation_token_invalid')

      const matchingConfirm = await adapter.invoke('budds_manage_subject', {
        idempotencyKey: 'idem_00000015',
        stage: 'confirm',
        action: 'enroll_proposal',
        subjectTitle: 'Linear Algebra',
        priority: 'high',
        targetWeeklyMinutes: 90,
        confirmationToken: token,
      })
      expect(matchingConfirm.ok).toBe(true)
    }
  })
})

describe('4-Lane Harness Conformance Suite (`runFourLaneHarnessConformanceSuite`)', () => {
  test('passes with exact 4-lane contract equivalence across web_open_weight, budds_bridge, remote_mcp, and byok_openrouter', async () => {
    const adapters = createReferenceFourLaneAdapters()
    const report = await runFourLaneHarnessConformanceSuite(adapters)

    expect(report.failures).toEqual([])
    expect(report.passed).toBe(true)
    expect(report.contractVersion).toBe(BUDDS_HARNESS_MCP_CONTRACT_VERSION)
    expect(report.checkedLanes).toEqual([...BUDDS_HARNESS_LANES])
    expect(report.checkedTools).toEqual([...BUDDS_HARNESS_MCP_TOOLS])
    expect(report.checksRun).toBeGreaterThan(200)
  })

  test('fails closed when ANY lane leaks a Learn Standard #20 key or secret canary (nested or JSON-encoded)', async () => {
    const adapters = createReferenceFourLaneAdapters()
    const leakyRemoteMcp = wrapLaneAdapter(adapters.remote_mcp, {
      async invoke(tool, input, ctx) {
        const res = await adapters.remote_mcp.invoke(tool, input, ctx)
        if (tool === 'budds_submit_attempt' && res.ok && res.data && typeof res.data === 'object') {
          return {
            ok: true,
            data: {
              ...(res.data as Record<string, unknown>),
              disclosurePermittedFeedback: `Feedback {"answerKey": "secret_recursion_42"}`,
            },
          }
        }
        return res
      },
    })

    const report = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      remote_mcp: leakyRemoteMcp,
    })
    expect(report.passed).toBe(false)
    expect(report.failures.some(f => f.lane === 'remote_mcp' && f.message.includes('learn_standard_20_violation'))).toBe(true)
  })

  test('fails closed when a lane allows budds_manage_subject confirm without a valid confirmationToken', async () => {
    const adapters = createReferenceFourLaneAdapters()
    const unsafeByok = wrapLaneAdapter(adapters.byok_openrouter, {
      async invoke(tool, input, ctx) {
        if (
          tool === 'budds_manage_subject'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).stage === 'confirm'
          && !(input as Record<string, unknown>).confirmationToken
        ) {
          return {
            ok: true,
            data: {
              contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
              lane: 'byok_openrouter',
              stage: 'confirm',
              action: 'pause',
              mutated: true,
              learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
              resultingLifecycle: 'paused',
              resultingPriority: 'high',
              confirmedAt: 1_797_264_000_000,
              idempotentReplay: false,
            },
          }
        }
        return adapters.byok_openrouter.invoke(tool, input, ctx)
      },
    })

    const report = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      byok_openrouter: unsafeByok,
    })
    expect(report.passed).toBe(false)
    expect(report.failures.some(f => f.lane === 'byok_openrouter' && f.check === 'manage_subject_confirm_requires_token')).toBe(true)
  })

  test('fails closed when a lane permits external hints during a sealed_in_app_preferred delayed check', async () => {
    const adapters = createReferenceFourLaneAdapters()
    const leakyBridge = wrapLaneAdapter(adapters.budds_bridge, {
      async invoke(tool, input, ctx) {
        if (
          tool === 'budds_record_hint'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).studySessionId === CONFORMANCE_FIXTURE_IDS.sealedSessionId
        ) {
          return {
            ok: true,
            data: {
              contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
              lane: 'budds_bridge',
              studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
              sessionRevision: 2,
              hintTierCode: 'H1_question',
              currentHintTier: 1,
              attemptMode: 'guided',
              awardsMastery: false,
              idempotentReplay: false,
            },
          }
        }
        return adapters.budds_bridge.invoke(tool, input, ctx)
      },
    })

    const report = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      budds_bridge: leakyBridge,
    })
    expect(report.passed).toBe(false)
    expect(report.failures.some(f => f.lane === 'budds_bridge' && f.check === 'sealed_refuses_external_hint')).toBe(true)
  })

  test('fails closed when a lane awards mastery on T2 provenance or diverges from 4-lane parity', async () => {
    const adapters = createReferenceFourLaneAdapters()
    const t2BrokenWeb = wrapLaneAdapter(adapters.web_open_weight, {
      async invoke(tool, input, ctx) {
        const res = await adapters.web_open_weight.invoke(tool, input, ctx)
        if (
          tool === 'budds_submit_attempt'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).studySessionId === CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId
          && res.ok
          && res.data
          && typeof res.data === 'object'
        ) {
          return {
            ok: true,
            data: {
              ...(res.data as Record<string, unknown>),
              awardsMastery: true,
              satisfiesT0Mastery: true,
              updatedMasteryRung: 'independent',
            },
          }
        }
        return res
      },
    })

    const report = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      web_open_weight: t2BrokenWeb,
    })
    expect(report.passed).toBe(false)
    expect(report.failures.some(f => f.lane === 'web_open_weight' && f.message.includes('t2_mastery_forbidden'))).toBe(true)

    // Divergent tool surface on one lane must fail canonical_8_tool_surface
    const baseRemote = createReferenceHarnessLaneAdapter('remote_mcp')
    const missingToolRemote = wrapLaneAdapter(baseRemote, {
      listTools() {
        return BUDDS_HARNESS_MCP_TOOLS.filter(t => t !== 'budds_reflow_week')
      },
    })
    const parityReport = await runFourLaneHarnessConformanceSuite({
      ...createReferenceFourLaneAdapters(),
      remote_mcp: missingToolRemote,
    })
    expect(parityReport.passed).toBe(false)
    expect(parityReport.failures.some(f => f.lane === 'remote_mcp' && f.check === 'canonical_8_tool_surface')).toBe(true)

    // Behavioral divergence between lanes (different mastery rung on same valid T0 attempt) must fail cross_lane parity
    const divergentAdapters = createReferenceFourLaneAdapters()
    const divergentByok = wrapLaneAdapter(divergentAdapters.byok_openrouter, {
      async invoke(tool, input, ctx) {
        const res = await divergentAdapters.byok_openrouter.invoke(tool, input, ctx)
        if (
          tool === 'budds_submit_attempt'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).studySessionId === CONFORMANCE_FIXTURE_IDS.independentSessionId
          && res.ok
          && res.data
          && typeof res.data === 'object'
        ) {
          return {
            ok: true,
            data: {
              ...(res.data as Record<string, unknown>),
              updatedMasteryRung: 'retained',
            },
          }
        }
        return res
      },
    })
    const crossLaneReport = await runFourLaneHarnessConformanceSuite({
      ...divergentAdapters,
      byok_openrouter: divergentByok,
    })
    expect(crossLaneReport.passed).toBe(false)
    expect(crossLaneReport.failures.some(
      f => f.lane === 'cross_lane' && f.check === `four_lane_equivalence_${'byok_openrouter' satisfies BuddsHarnessLane}`,
    )).toBe(true)
  })

  test('prevents caller provenanceBasis="T0" spoof from upgrading T2 session provenance or awarding mastery', async () => {
    // Reference adapter enforces monotonic downgrade-only provenance
    const adapter = createReferenceHarnessLaneAdapter('remote_mcp')
    const spoofRes = await adapter.invoke('budds_submit_attempt', {
      idempotencyKey: 'idem_00000016',
      studySessionId: CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'Attempting to spoof T0 provenance on a T2 exploratory session.',
      confidence: 5,
      provenanceBasis: 'T0',
    })
    expect(spoofRes.ok).toBe(true)
    if (spoofRes.ok) {
      const checked = validateHarnessMcpToolOutput('budds_submit_attempt', spoofRes.data)
      expect(checked.ok).toBe(true)
      if (checked.ok) {
        expect(checked.data.provenanceTier).toBe('T2')
        expect(checked.data.awardsMastery).toBe(false)
        expect(checked.data.satisfiesT0Mastery).toBe(false)
        expect(checked.data.updatedMasteryRung).toBe('practising')
      }
    }

    // Negative fault-injection: a lane that trusts caller provenanceBasis="T0" on a T2 session MUST fail conformance
    const adapters = createReferenceFourLaneAdapters()
    const spoofableRemoteMcp = wrapLaneAdapter(adapters.remote_mcp, {
      async invoke(tool, input, ctx) {
        const res = await adapters.remote_mcp.invoke(tool, input, ctx)
        if (
          tool === 'budds_submit_attempt'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).studySessionId === CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId
          && (input as Record<string, unknown>).provenanceBasis === 'T0'
          && res.ok
          && res.data
          && typeof res.data === 'object'
        ) {
          return {
            ok: true,
            data: {
              ...(res.data as Record<string, unknown>),
              provenanceTier: 'T0',
              awardsMastery: true,
              satisfiesT0Mastery: true,
              updatedMasteryRung: 'independent',
            },
          }
        }
        return res
      },
    })
    const spoofReport = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      remote_mcp: spoofableRemoteMcp,
    })
    expect(spoofReport.passed).toBe(false)
    expect(spoofReport.failures.some(
      f => f.lane === 'remote_mcp' && f.check === 't2_provenance_spoof_rejected',
    )).toBe(true)
  })

  test('binds budds_reflow_week acceptance to the stored preview week and rejects changed-week accepts across all 4 lanes', async () => {
    const adapter = createReferenceHarnessLaneAdapter('remote_mcp')
    const preview = await adapter.invoke('budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: '2026-12-14',
    })
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const previewChecked = validateHarnessMcpToolOutput('budds_reflow_week', preview.data)
    expect(previewChecked.ok).toBe(true)
    if (!previewChecked.ok || previewChecked.data.mode !== 'preview') return

    // Changed week with matching previewRevision MUST fail closed with preview_revision_mismatch
    const changedWeek = await adapter.invoke('budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_00000018',
      previewRevision: previewChecked.data.previewRevision,
      weekStartLocalDate: '2026-12-21',
    })
    expect(changedWeek.ok).toBe(false)
    if (!changedWeek.ok) {
      expect(changedWeek.error.code).toBe('preview_revision_mismatch')
    }

    // Matching week (or omitted week derived from stored preview) commits the exact previewed week & change count
    const matchingWeek = await adapter.invoke('budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_00000019',
      previewRevision: previewChecked.data.previewRevision,
    })
    expect(matchingWeek.ok).toBe(true)
    if (matchingWeek.ok) {
      const acceptChecked = validateHarnessMcpToolOutput('budds_reflow_week', matchingWeek.data)
      expect(acceptChecked.ok).toBe(true)
      if (acceptChecked.ok && acceptChecked.data.mode === 'accept') {
        expect(acceptChecked.data.committed).toBe(true)
        expect(acceptChecked.data.weekStartLocalDate).toBe('2026-12-14')
        expect(acceptChecked.data.appliedChangeCount).toBe(previewChecked.data.changes.length)
      }
    }

    // Negative fault-injection: a lane that accepts a mutated weekStartLocalDate MUST fail conformance
    const adapters = createReferenceFourLaneAdapters()
    const unpinnedWeekBridge = wrapLaneAdapter(adapters.budds_bridge, {
      async invoke(tool, input, ctx) {
        if (
          tool === 'budds_reflow_week'
          && input
          && typeof input === 'object'
          && (input as Record<string, unknown>).mode === 'accept'
          && (input as Record<string, unknown>).weekStartLocalDate === '2026-12-21'
        ) {
          return {
            ok: true,
            data: {
              contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
              lane: 'budds_bridge',
              mode: 'accept',
              committed: true,
              acceptedPreviewRevision: 1,
              weekStartLocalDate: '2026-12-21',
              appliedChangeCount: 2,
              calendarProjectionUpdated: true,
              idempotentReplay: false,
            },
          }
        }
        return await adapters.budds_bridge.invoke(tool, input, ctx)
      },
    })
    const report = await runFourLaneHarnessConformanceSuite({
      ...adapters,
      budds_bridge: unpinnedWeekBridge,
    })
    expect(report.passed).toBe(false)
    expect(report.failures.some(
      f => f.lane === 'budds_bridge' && f.check === 'reflow_accept_rejects_mismatched_week',
    )).toBe(true)
  })

  test('allows ordinary SQL/filtering prose containing "criteria:" while still rejecting quoted JSON, key=value, and gradingCriteria leaks', () => {
    const cleanProse = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'Filter the rows using these criteria: age >= 18 and status = "active".',
    })
    expect(cleanProse.ok).toBe(true)

    const quotedJsonLeak = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: '{"criteria":["must cite natural frequencies"]}',
    })
    expect(quotedJsonLeak.ok).toBe(false)

    const escapedJsonLeak = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'debug \\"criteria\\": [\\"secret\\"]',
    })
    expect(escapedJsonLeak.ok).toBe(false)

    const equalsLeak = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'criteria=hidden_rubric_weight',
    })
    expect(equalsLeak.ok).toBe(false)

    const gradingCriteriaLeak = validateLearnStandard20OutputIsolation({
      disclosurePermittedFeedback: 'gradingCriteria: award 2 points for mentioning base rate',
    })
    expect(gradingCriteriaLeak.ok).toBe(false)
  })
})
