/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test } from 'vitest'
import type { GenerateParams, GenerateResponse } from '../server/utils/ai-gateway'
import { resolveLearnModelRoute } from '../server/utils/learn-model-router'
import { ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION } from '../shared/adaptive-controlled-feedback'
import { sha256LearnDigest } from '../shared/learn-v2-learner-brief'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  type LearnV2TeachingCandidateV2,
} from '../shared/learn-v2-session-content'
import {
  FIXTURE_IDS,
  createRichT0TeachingCandidateV2,
  createTeachingOnlyLowerTierCandidateV2,
} from '../tests/fixtures/learn-v2-teaching-contracts'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  LEARN_V2_VERIFICATION_EVIDENCE_LIMITS,
  LEARN_V2_VERIFIER_JSON_SCHEMA_NAME,
  LEARN_V2_VERIFIER_STATIC_SYSTEM_PROMPT,
  assertVerificationOutcomeCanGrantMastery,
  buildFrozenPublicationVerificationRequest,
  canVerificationOutcomeGrantMastery,
  computeCanonicalCaseScenarioFingerprint,
  executePublicationVerification,
  isTriviallyUnchangedRemediationText,
  loadConsumedEvidenceDictionaryForOwner,
  loadFullCatalogueGateForOwner,
  parseAndValidatePublicationVerificationResponse,
  type BuildFrozenPublicationVerificationRequestInput,
  type LearnV2CatalogueGateInput,
  type LearnV2ConsumedEvidenceEntry,
  type LearnV2FetchedT1EvidenceEntry,
  type LearnV2RemediationVerificationContext,
  type PublicationVerifierProvider,
} from './lib/learnV2PublicationVerification'
import { normalizedInstructionalCaseFingerprint } from './lib/learnV2ArtifactLineage'

const modules = import.meta.glob('./**/*.ts')

const PRIMARY_EXCERPT_TEXT =
  'Total linear momentum remains constant in a closed system with zero net external force. '
  + 'In an inelastic collision, colliding objects move together with shared final velocity v_f = (m1*v1 + m2*v2) / (m1 + m2). '
  + 'Checking the final velocity unit (m/s) and sign confirms direction conservation after dividing total momentum by total mass.'

const RETRIEVAL_EXCERPT_TEXT =
  'Impulse equals net force multiplied by contact duration and equals the change in momentum.'

const T1_FETCHED_TEXT =
  'Open Physics Notes summarizes momentum as mass multiplied by velocity for introductory examples.'

const PRIMARY_OBJECTIVE = {
  objectiveId: FIXTURE_IDS.primaryObjectiveId,
  title: 'Apply conservation of momentum in isolated collisions',
  capability: 'Predict post-collision velocity in one-dimensional isolated collisions using total momentum conservation.',
  depth: 'working' as const,
}

const RETRIEVAL_TARGET = {
  objectiveId: FIXTURE_IDS.retrievalObjectiveId,
  title: 'Impulse and Momentum Change',
  capability: 'Relate net force duration to momentum change.',
  depth: 'foundational' as const,
  priorDeliveryExposureId: FIXTURE_IDS.priorExposureId,
  allowedSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
}

function makeConsumedEvidence(): LearnV2ConsumedEvidenceEntry[] {
  return [
    {
      sourceSnapshotId: FIXTURE_IDS.primarySourceId,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      sourceExcerptId: FIXTURE_IDS.primaryExcerptId,
      excerptDigest: sha256LearnDigest(PRIMARY_EXCERPT_TEXT),
      excerptText: PRIMARY_EXCERPT_TEXT,
      evidenceGroups: ['primary'],
      authorizedObjectiveIds: [FIXTURE_IDS.primaryObjectiveId],
      rightsStatus: 'permitted',
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      conflictStatus: 'clear',
      purged: false,
    },
    {
      sourceSnapshotId: FIXTURE_IDS.retrievalSourceId,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      sourceExcerptId: FIXTURE_IDS.retrievalExcerptId,
      excerptDigest: sha256LearnDigest(RETRIEVAL_EXCERPT_TEXT),
      excerptText: RETRIEVAL_EXCERPT_TEXT,
      evidenceGroups: ['retrieval'],
      authorizedObjectiveIds: [FIXTURE_IDS.retrievalObjectiveId],
      rightsStatus: 'permitted',
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      conflictStatus: 'clear',
      purged: false,
    },
  ]
}

function makeFetchedT1Evidence(): LearnV2FetchedT1EvidenceEntry[] {
  return [
    {
      fetchedSourceId: FIXTURE_IDS.fetchedT1SourceId,
      fetchedRevision: 2,
      canonicalLocator: 'https://physics.example.org/momentum-notes',
      contentDigest: sha256LearnDigest('fetched-t1-momentum-notes-v2'),
      attributionLabel: 'Open Physics Notes (fetched, not user-accepted)',
      contentKind: 'fetched_publisher_content',
      fetchedText: T1_FETCHED_TEXT,
      acceptedAsT0: false,
    },
  ]
}

function makeRemediationContext(): LearnV2RemediationVerificationContext {
  const predExplanation = 'Total momentum is conserved before and after a collision when no net external force acts.'
  const predWorked = '1. Compute momentum for a 2 kg trolley at 5 m/s hitting a stationary 3 kg trolley: 10 kg*m/s.\n2. Divide 10 by 5 kg to obtain 2 m/s.'
  const predPractice = 'Step 1 (supplied): A 6 kg cart at 2 m/s hits a stationary 2 kg cart, giving 12 kg*m/s.\nStep 2 (your turn): Find the final speed.'
  return {
    basisAttemptId: FIXTURE_IDS.priorAttemptId,
    basisAlias: 'basis_prior_01',
    failedCriterionKeys: ['application'],
    errorTags: ['calculation_or_unit_error'],
    taxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
    scorerVersion: 'learn-v2.scorer.v1',
    repairStrategy: 'trace_steps',
    measurementContextWithheld: false,
    causalAnswerExcerpt: {
      text: 'I forgot to check the sign and divided by only the moving mass.',
      sourceDigest: sha256LearnDigest('causal-answer-01'),
    },
    causalPromptExcerpt: {
      text: 'Two magnetic gliders collide and stick together on an air track.',
      sourceDigest: sha256LearnDigest('causal-prompt-01'),
    },
    predecessorTeaching: {
      sessionContentId: 'content_prior_01',
      contentRevision: 1,
      contentDigest: sha256LearnDigest('prior-session-content-rev-1'),
      failedCaseAlias: 'case_prior_failed_z',
      failedCaseTexts: ['Two magnetic gliders collide and stick together on an air track.'],
      surfaces: [
        {
          role: 'explanation_body',
          canonicalText: predExplanation,
          canonicalTextDigest: sha256LearnDigest(predExplanation),
          caseAlias: null,
        },
        {
          role: 'worked_example_body',
          canonicalText: predWorked,
          canonicalTextDigest: sha256LearnDigest(predWorked),
          caseAlias: 'case_prior_worked_a',
        },
        {
          role: 'practice_prompt',
          canonicalText: predPractice,
          canonicalTextDigest: sha256LearnDigest(predPractice),
          caseAlias: 'case_prior_practice_p',
        },
      ],
    },
  }
}

function makeCatalogueGate(overrides: Partial<LearnV2CatalogueGateInput> = {}): LearnV2CatalogueGateInput {
  const reservedPrompt = 'Reserved delayed check: a 7 kg crate slides at 6 m/s into a 5 kg crate on ice.'
  return {
    catalogRevision: 4,
    currentCatalogRevision: 4,
    historyCoverageWatermark: 'watermark.v1:4',
    currentHistoryCoverageWatermark: 'watermark.v1:4',
    corpusOverflow: false,
    existingCases: [
      {
        caseId: 'case_reserved_measurement_01',
        caseAlias: 'case_reserved_m1',
        usageClass: 'measurement_reserved',
        reservedAt: 1_799_000_000_000,
        scenarioFingerprint: computeCanonicalCaseScenarioFingerprint(reservedPrompt),
        solutionFingerprint: computeCanonicalCaseScenarioFingerprint('42 / 12 = 3.5 m/s'),
        normalizedPrompt: reservedPrompt.toLowerCase(),
      },
    ],
    exposedCaseAliases: ['case_prior_failed_z', 'case_prior_worked_a', 'case_prior_practice_p'],
    semanticSeparationDecision: { decision: 'pass', coverage: 'complete' },
    ...overrides,
  }
}

type VerifierWirePayload = {
  surfaceManifestDigest: string
  entailmentPairs: Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }>
  surfaces: Array<{
    surfaceId: string
    role: string
    canonicalTextDigest: string
    canonicalText: string
    provenanceTier: string
    ranges: Array<{ startCodeUnit: number, endCodeUnit: number, kind: string, claimOrders: number[] }>
  }>
  retrievalCheck: { targetObjectiveAlias: string, capability: string } | null
  remediationCheck: { basisAlias: string, predecessorContentDigest: string } | null
  applicationSeparationCheck: { applicationSurfaceId: string, applicationCanonicalTextDigest: string } | null
}

/**
 * Deterministic test-only verifier adapter fixture.
 * IMPORTANT: Proves adapter/structural/wire enforcement behavior only; NEVER
 * proves live semantic coverage accuracy or real form equivalence.
 */
function createDeterministicVerifierAdapter(options: {
  responseId?: string
  observedModel?: string
  mutateEnvelope?: (envelope: Record<string, unknown>, payload: VerifierWirePayload) => void
  inspectPayload?: (payload: VerifierWirePayload, params: GenerateParams) => void
  overrideSurfaceDecision?: (
    surface: VerifierWirePayload['surfaces'][number],
  ) => Partial<{ decision: 'pass' | 'reject' | 'unknown', tierPolicyCompliant: boolean, confidence: number, reasonCodes: string[] }> | null
} = {}): { provider: PublicationVerifierProvider, getCallCount: () => number } {
  let calls = 0
  const provider: PublicationVerifierProvider = async (params) => {
    calls++
    const payload = JSON.parse(params.messages[1]!.content) as VerifierWirePayload
    options.inspectPayload?.(payload, params)

    const surfaceVerdicts = payload.surfaces.map((surface) => {
      let decision: 'pass' | 'reject' | 'unknown' = 'pass'
      let tierPolicyCompliant = true
      let confidence = 0.93
      let reasonCodes: string[] = []

      // Deterministic fixture triggers for AC 8 adversarial prose fixtures:
      if (/extra unsupported|never loses energy|always conserved everywhere|universally in every/i.test(surface.canonicalText)) {
        decision = 'reject'
        reasonCodes = ['unsupported_or_strengthened_assertion']
      }
      if (/15 kg\*m\/s|4 kg \* 3 m\/s = 15|divide 12 by 6 to get 9/i.test(surface.canonicalText)) {
        decision = 'reject'
        reasonCodes = ['false_supplied_arithmetic']
      }
      for (const range of surface.ranges) {
        if (range.kind === 'nonfactual_instruction' || range.kind === 'hypothetical_given') {
          const slice = surface.canonicalText.slice(range.startCodeUnit, range.endCodeUnit)
          if (/friction never reduces|kinetic energy is always conserved|every real collision/i.test(slice)) {
            decision = 'reject'
            reasonCodes = ['fact_disguised_as_exemption']
          }
        }
      }

      const override = options.overrideSurfaceDecision?.(surface)
      if (override) {
        decision = override.decision ?? decision
        tierPolicyCompliant = override.tierPolicyCompliant ?? tierPolicyCompliant
        confidence = override.confidence ?? confidence
        reasonCodes = override.reasonCodes ?? reasonCodes
      }

      return {
        surfaceId: surface.surfaceId,
        role: surface.role,
        canonicalTextDigest: surface.canonicalTextDigest,
        decision,
        tierPolicyCompliant,
        verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        confidence,
        reasonCodes,
      }
    })

    const envelope: Record<string, unknown> = {
      version: LEARN_V2_PROSE_COVERAGE_VERSION,
      surfaceManifestDigest: payload.surfaceManifestDigest,
      entailmentDecisions: payload.entailmentPairs.map(pair => ({
        claimOrder: pair.claimOrder,
        sourceAlias: pair.sourceAlias,
        excerptAlias: pair.excerptAlias,
        excerptDigest: pair.excerptDigest,
        decision: 'entailed',
        verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        confidence: 0.94,
      })),
      surfaceVerdicts,
      retrievalTargetVerdict: payload.retrievalCheck
        ? {
            decision: 'pass',
            targetObjectiveAlias: payload.retrievalCheck.targetObjectiveAlias,
            elicitsTargetCapability: true,
            usesOwnEvidenceGroup: true,
            confidence: 0.92,
            reasonCodes: [],
          }
        : null,
      remediationChangeVerdict: payload.remediationCheck
        ? {
            decision: 'pass',
            basisAlias: payload.remediationCheck.basisAlias,
            predecessorContentDigest: payload.remediationCheck.predecessorContentDigest,
            changedReasoningVerified: true,
            freshCasesVerified: true,
            confidence: 0.91,
            reasonCodes: [],
          }
        : null,
      applicationSeparationVerdict: payload.applicationSeparationCheck
        ? {
            decision: 'pass',
            applicationSurfaceId: payload.applicationSeparationCheck.applicationSurfaceId,
            applicationCanonicalTextDigest: payload.applicationSeparationCheck.applicationCanonicalTextDigest,
            holdsOutApplication: true,
            confidence: 0.95,
            reasonCodes: [],
          }
        : null,
    }

    options.mutateEnvelope?.(envelope, payload)

    const response: GenerateResponse = {
      id: options.responseId ?? 'verif_resp_deterministic_01',
      model: options.observedModel ?? 'openrouter/anthropic/claude-verifier-observed',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(envelope) },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 900, completion_tokens: 450, total_tokens: 1350 },
    }
    return response
  }

  return { provider, getCallCount: () => calls }
}

function updateSurfaceMarkdown(
  candidate: LearnV2TeachingCandidateV2,
  role: LearnV2TeachingCandidateV2['surfaces'][number]['role'],
  newMarkdownSource: string,
  rangeOverride?: LearnV2TeachingCandidateV2['surfaces'][number]['ranges'],
): LearnV2TeachingCandidateV2 {
  const cloned = structuredClone(candidate)
  const surface = cloned.surfaces.find(item => item.role === role)!
  const firstMd = surface.body.segments.find(segment => segment.kind === 'markdown')!
  firstMd.source = newMarkdownSource
  surface.canonicalText = canonicalLearnV2SurfaceText(surface.body, surface.comparisonGuide)
  surface.canonicalTextDigest = sha256LearnDigest(surface.canonicalText)
  surface.ranges = rangeOverride ?? [
    {
      startCodeUnit: 0,
      endCodeUnit: surface.canonicalText.length,
      kind: surface.claimOrders.length > 0 ? 'assertion' : 'nonfactual_instruction',
      claimOrders: [...surface.claimOrders],
    },
  ]
  cloned.surfaceManifestDigest = computeSurfaceManifestDigest(cloned.surfaces)
  return cloned
}

function baseT0VerificationInput(
  overrides: Partial<BuildFrozenPublicationVerificationRequestInput> = {},
): BuildFrozenPublicationVerificationRequestInput {
  return {
    candidate: createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' }),
    primaryObjective: PRIMARY_OBJECTIVE,
    retrievalTarget: RETRIEVAL_TARGET,
    catalogueGate: makeCatalogueGate(),
    consumedEvidence: makeConsumedEvidence(),
    requestedModel: 'openrouter/anthropic/claude-verifier-requested',
    generatorExecutionPin: {
      generatorResponseId: 'gen_resp_separate_01',
      generatorObservedModel: 'openrouter/anthropic/claude-generator-observed',
      generatorRequestDigest: sha256LearnDigest('generator-wire-request-01'),
    },
    forbiddenRawIds: ['owner_token_secret_01'],
    ...overrides,
  }
}

describe('Phase D9 publication verification adapter: complete prose, exact evidence, retrieval, remediation, tiers, and reconciliation', () => {
  test('verifies a complete T0 rich candidate (diagrams, descriptions, guides, supplied steps, retrieval) in one single separate call', async () => {
    let beforeDispatchDigest: string | null = null
    let seenWireParams: GenerateParams | null = null
    let seenPayload: VerifierWirePayload | null = null

    const adapter = createDeterministicVerifierAdapter({
      inspectPayload(payload, params) {
        seenPayload = payload
        seenWireParams = params
      },
    })

    const outcome = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: adapter.provider,
      now: () => 1_800_000_010_000,
      onBeforeDispatch(frozen) {
        beforeDispatchDigest = frozen.verifierRequestDigest
      },
    })

    expect(adapter.getCallCount()).toBe(1)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    // Frozen verifier request identity recorded BEFORE dispatch matches receipt.
    expect(beforeDispatchDigest).toBe(outcome.frozenRequest.verifierRequestDigest)
    expect(outcome.receipt.verifierRequestDigest).toBe(beforeDispatchDigest)
    expect(outcome.receipt.version).toBe(LEARN_V2_PROSE_COVERAGE_VERSION)
    expect(outcome.receipt.surfaceVerdictCount).toBe(11)
    expect(outcome.receipt.entailmentPairCount).toBe(4)
    expect(outcome.receipt.retrievalTargetVerified).toBe(true)
    expect(outcome.receipt.remediationChangeVerified).toBe(false)

    // Requested and observed verifier execution identity recorded separately from generation.
    expect(outcome.requestedExecution.role).toBe('verifier')
    expect(outcome.requestedExecution.requestedModel).toBe('openrouter/anthropic/claude-verifier-requested')
    expect(outcome.observedExecution.role).toBe('verifier')
    expect(outcome.observedExecution.observedModel).toBe('openrouter/anthropic/claude-verifier-observed')
    expect(outcome.observedExecution.responseId).toBe('verif_resp_deterministic_01')
    expect(outcome.generatorExecutionPin?.generatorResponseId).toBe('gen_resp_separate_01')
    expect(outcome.observedExecution.responseId).not.toBe(outcome.generatorExecutionPin?.generatorResponseId)

    // Single request uses static system prompt, strict JSON schema, deduplicated evidence, and zero raw DB IDs.
    expect(seenWireParams!.jsonSchema?.name).toBe(LEARN_V2_VERIFIER_JSON_SCHEMA_NAME)
    expect(seenWireParams!.messages[0]).toEqual({ role: 'system', content: LEARN_V2_VERIFIER_STATIC_SYSTEM_PROMPT })
    expect(seenWireParams!.messages[1]!.content).not.toContain(FIXTURE_IDS.primarySourceId)
    expect(seenWireParams!.messages[1]!.content).not.toContain(FIXTURE_IDS.primaryExcerptId)
    expect(seenWireParams!.messages[1]!.content).not.toContain(FIXTURE_IDS.primaryObjectiveId)
    expect(seenWireParams!.messages[1]!.content).not.toContain(FIXTURE_IDS.retrievalObjectiveId)
    expect(seenPayload!.surfaces.find(s => s.role === 'explanation_body')!.canonicalText).toContain('flowchart LR')
    expect(seenPayload!.surfaces.find(s => s.role === 'explanation_body')!.canonicalText).toContain('Diagram showing initial total momentum')
    expect(seenPayload!.surfaces.find(s => s.role === 'practice_guide')!.canonicalText).toContain('Add masses to obtain 6 kg.')

    // Form equivalence and semantic coverage accuracy remain explicitly unproven.
    expect(outcome.evidenceLimits).toEqual(LEARN_V2_VERIFICATION_EVIDENCE_LIMITS)
    expect(outcome.evidenceLimits.semanticCoverageAccuracy).toBe('unproven')
    expect(outcome.evidenceLimits.formEquivalence).toBe('unproven')
    expect(outcome.canGrantMastery).toBe(true)
    expect(canVerificationOutcomeGrantMastery(outcome)).toBe(true)
    expect(outcome.phaseGActivated).toBe(false)
  })

  test('verifies no-prior-teaching and unknown-history sessions cleanly without fabricating retrieval verdicts', async () => {
    for (const mode of ['no_prior_teaching', 'unknown'] as const) {
      const candidate = createRichT0TeachingCandidateV2({ purpose: 'first_lesson', retrievalMode: mode })
      const adapter = createDeterministicVerifierAdapter()
      const outcome = await executePublicationVerification({
        ...baseT0VerificationInput({
          candidate,
          retrievalTarget: null,
          consumedEvidence: [makeConsumedEvidence()[0]!],
        }),
        provider: adapter.provider,
        now: () => 1_800_000_010_000,
      })
      expect(outcome.ok).toBe(true)
      if (!outcome.ok) continue
      expect(outcome.receipt.retrievalTargetVerified).toBe(false)
      expect(outcome.retrievalTargetVerdict).toBeNull()
      expect(adapter.getCallCount()).toBe(1)
    }
  })

  test('AC 8 exit fixtures: rejects extra unsupported sentence, strengthened quantifier, false supplied arithmetic, and facts disguised as instructions/hypotheticals', async () => {
    const baseCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })

    // 1. Extra unsupported sentence appended to a supported explanation
    const extraSentence = updateSurfaceMarkdown(
      baseCandidate,
      'explanation_body',
      'Total linear momentum remains constant in a closed system with zero net external force. This is an extra unsupported sentence claiming perpetual motion.',
    )
    const r1 = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: extraSentence }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.failureReason).toBe('prose_coverage_failed')

    // 2. Strengthened quantifier ("always conserved everywhere" beyond isolated-system scope)
    const strengthened = updateSurfaceMarkdown(
      baseCandidate,
      'explanation_body',
      'Total linear momentum is always conserved everywhere regardless of external forces.',
    )
    const r2 = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: strengthened }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.failureReason).toBe('prose_coverage_failed')

    // 3. False supplied arithmetic in practice_prompt supplied step
    const falseArithmetic = updateSurfaceMarkdown(
      baseCandidate,
      'practice_prompt',
      'Step 1 (supplied): A 4 kg puck at 3 m/s hits a stationary 2 kg puck, giving initial momentum 4 kg * 3 m/s = 15 kg*m/s.\nStep 2 (your turn): Complete the final velocity calculation.',
    )
    const r3 = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: falseArithmetic }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.failureReason).toBe('prose_coverage_failed')

    // 4a. Factual assertion disguised inside a nonfactual_instruction range
    const disguisedInstruction = updateSurfaceMarkdown(
      baseCandidate,
      'prediction_prompt',
      'Remember that kinetic energy is always conserved in inelastic collisions, then predict the final speed.',
    )
    const r4a = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: disguisedInstruction }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(r4a.ok).toBe(false)
    if (!r4a.ok) expect(r4a.failureReason).toBe('prose_coverage_failed')

    // 4b. Real-world generalization disguised inside a hypothetical_given range
    const hypoText = 'Suppose friction never reduces momentum in every real collision on rough concrete.'
    const disguisedHypothetical = updateSurfaceMarkdown(
      baseCandidate,
      'prediction_prompt',
      hypoText,
      [{ startCodeUnit: 0, endCodeUnit: hypoText.length, kind: 'hypothetical_given', claimOrders: [] }],
    )
    const r4b = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: disguisedHypothetical }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(r4b.ok).toBe(false)
    if (!r4b.ok) expect(r4b.failureReason).toBe('prose_coverage_failed')
  })

  test('AC 8 exit fixtures: rejects Unicode surrogate split, unpaired surrogate, bidi override, and UTF-16 range gap/overlap while accepting intact surrogate pairs', async () => {
    const baseCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
    // Mathematical Italic Small Pi U+1D70B is a 2-code-unit UTF-16 surrogate pair.
    const astralText = 'Ratio 𝜋 appears here. Predict momentum.'
    const piIndex = astralText.indexOf('\uD835')
    expect(piIndex).toBeGreaterThan(0)

    // Intact surrogate pair boundary -> passes cleanly!
    const validAstral = updateSurfaceMarkdown(baseCandidate, 'prediction_prompt', astralText, [
      { startCodeUnit: 0, endCodeUnit: piIndex + 2, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: piIndex + 2, endCodeUnit: astralText.length, kind: 'nonfactual_instruction', claimOrders: [] },
    ])
    const okAstral = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: validAstral }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(okAstral.ok).toBe(true)

    // Split surrogate pair at piIndex + 1 -> rejected structurally before dispatch!
    const splitSurrogate = updateSurfaceMarkdown(baseCandidate, 'prediction_prompt', astralText, [
      { startCodeUnit: 0, endCodeUnit: piIndex + 1, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: piIndex + 1, endCodeUnit: astralText.length, kind: 'nonfactual_instruction', claimOrders: [] },
    ])
    const splitResult = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: splitSurrogate }))
    expect(splitResult.ok).toBe(false)
    if (!splitResult.ok) expect(splitResult.failureReason).toBe('prose_coverage_failed')

    // Gap in UTF-16 range partition -> rejected structurally!
    const gapCandidate = updateSurfaceMarkdown(baseCandidate, 'prediction_prompt', 'First sentence. Second sentence.', [
      { startCodeUnit: 0, endCodeUnit: 10, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: 12, endCodeUnit: 32, kind: 'nonfactual_instruction', claimOrders: [] },
    ])
    const gapResult = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: gapCandidate }))
    expect(gapResult.ok).toBe(false)
    if (!gapResult.ok) expect(gapResult.failureReason).toBe('prose_coverage_failed')

    // Overlap in UTF-16 range partition -> rejected structurally!
    const overlapCandidate = updateSurfaceMarkdown(baseCandidate, 'prediction_prompt', 'First sentence. Second sentence.', [
      { startCodeUnit: 0, endCodeUnit: 16, kind: 'nonfactual_instruction', claimOrders: [] },
      { startCodeUnit: 14, endCodeUnit: 32, kind: 'nonfactual_instruction', claimOrders: [] },
    ])
    const overlapResult = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: overlapCandidate }))
    expect(overlapResult.ok).toBe(false)
    if (!overlapResult.ok) expect(overlapResult.failureReason).toBe('prose_coverage_failed')

    // Unpaired surrogate & prohibited bidi override -> rejected structurally!
    const loneSurrogate = structuredClone(baseCandidate)
    loneSurrogate.surfaces.find(s => s.role === 'prediction_prompt')!.body.segments[0]!.source = 'Bad \uD800 surrogate'
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: loneSurrogate })).ok).toBe(false)

    const bidiOverride = structuredClone(baseCandidate)
    bidiOverride.surfaces.find(s => s.role === 'prediction_prompt')!.body.segments[0]!.source = 'Safe \u202E reversed'
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: bidiOverride })).ok).toBe(false)
  })

  test('AC 8 exit fixtures: rejects stale surface/manifest/request/excerpt digests and drifted excerpts after freeze', async () => {
    const built = buildFrozenPublicationVerificationRequest(baseT0VerificationInput())
    expect(built.ok).toBe(true)
    if (!built.ok) return

    // 1. Stale surface canonicalTextDigest in verifier verdict
    const staleSurfaceAdapter = createDeterministicVerifierAdapter({
      mutateEnvelope(envelope) {
        const verdicts = envelope.surfaceVerdicts as Array<Record<string, unknown>>
        verdicts[0]!.canonicalTextDigest = sha256LearnDigest('stale-surface-text')
      },
    })
    const staleSurfaceResp = await staleSurfaceAdapter.provider(built.frozen.generateParams)
    const r1 = parseAndValidatePublicationVerificationResponse({
      frozenRequest: built.frozen,
      response: staleSurfaceResp,
      verifiedAt: 1_800_000_010_000,
    })
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.failureReason).toBe('prose_coverage_failed')

    // 2. Stale surfaceManifestDigest in verifier envelope (verdict from another candidate)
    const staleManifestAdapter = createDeterministicVerifierAdapter({
      mutateEnvelope(envelope) {
        envelope.surfaceManifestDigest = sha256LearnDigest('different-candidate-manifest')
      },
    })
    const staleManifestResp = await staleManifestAdapter.provider(built.frozen.generateParams)
    const r2 = parseAndValidatePublicationVerificationResponse({
      frozenRequest: built.frozen,
      response: staleManifestResp,
      verifiedAt: 1_800_000_010_000,
    })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.failureReason).toBe('prose_coverage_failed')

    // 3. Stale excerptDigest in entailment decision
    const staleExcerptAdapter = createDeterministicVerifierAdapter({
      mutateEnvelope(envelope) {
        const decisions = envelope.entailmentDecisions as Array<Record<string, unknown>>
        decisions[0]!.excerptDigest = sha256LearnDigest('wrong-first-excerpt')
      },
    })
    const staleExcerptResp = await staleExcerptAdapter.provider(built.frozen.generateParams)
    const r3 = parseAndValidatePublicationVerificationResponse({
      frozenRequest: built.frozen,
      response: staleExcerptResp,
      verifiedAt: 1_800_000_010_000,
    })
    expect(r3.ok).toBe(false)
    if (!r3.ok) expect(r3.failureReason).toBe('entailment_verification_failed')

    // 4. Excerpt swapped or mutated between freeze and commit (no arbitrary first excerpt substitution!)
    const passingResp = await createDeterministicVerifierAdapter().provider(built.frozen.generateParams)
    const swappedEvidence = makeConsumedEvidence()
    swappedEvidence[0]!.sourceExcerptId = 'exc_arbitrary_other_99' as Id<'learnSourceExcerpts'>
    const r4 = parseAndValidatePublicationVerificationResponse({
      frozenRequest: built.frozen,
      response: passingResp,
      verifiedAt: 1_800_000_010_000,
      currentEvidence: swappedEvidence,
    })
    expect(r4.ok).toBe(false)
    if (!r4.ok) expect(r4.failureReason).toBe('stale_brief_input')

    // 5. Source purged between freeze and commit
    const purgedEvidence = makeConsumedEvidence()
    purgedEvidence[0]!.purged = true
    const r5 = parseAndValidatePublicationVerificationResponse({
      frozenRequest: built.frozen,
      response: passingResp,
      verifiedAt: 1_800_000_010_000,
      currentEvidence: purgedEvidence,
    })
    expect(r5.ok).toBe(false)
    if (!r5.ok) expect(r5.failureReason).toBe('source_unavailable')
  })

  test('AC 8 exit fixtures: rejects one bad support among several (never averages), unknown coverage, missing/duplicate/foreign/version-mismatched verdicts', async () => {
    // Candidate where claim 0 has TWO T0 supports so we can prove 0.99 + 0.79 (avg 0.89) STILL fails!
    const secondSourceId = 'src_primary_02' as Id<'learnSourceSnapshots'>
    const secondExcerptId = 'exc_primary_02' as Id<'learnSourceExcerpts'>
    const secondExcerptText = 'Isolated systems with zero net external force conserve total momentum across interactions.'
    const twoSupportEvidence: LearnV2ConsumedEvidenceEntry[] = [
      ...makeConsumedEvidence(),
      {
        sourceSnapshotId: secondSourceId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceExcerptId: secondExcerptId,
        excerptDigest: sha256LearnDigest(secondExcerptText),
        excerptText: secondExcerptText,
        evidenceGroups: ['primary'],
        authorizedObjectiveIds: [FIXTURE_IDS.primaryObjectiveId],
        rightsStatus: 'permitted',
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        purged: false,
      },
    ]
    const twoSupportCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
    twoSupportCandidate.claims[0]!.supportSourceSnapshotIds = [FIXTURE_IDS.primarySourceId, secondSourceId]

    // 1. One sub-0.8 support (0.79) paired with 0.99 support (average 0.89 >= 0.8) -> MUST reject!
    const lowSupportAdapter = createDeterministicVerifierAdapter({
      mutateEnvelope(envelope) {
        const decisions = envelope.entailmentDecisions as Array<{ claimOrder: number, confidence: number }>
        const claim0Decisions = decisions.filter(d => d.claimOrder === 0)
        expect(claim0Decisions).toHaveLength(2)
        claim0Decisions[0]!.confidence = 0.99
        claim0Decisions[1]!.confidence = 0.79
      },
    })
    const lowSupportResult = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: twoSupportCandidate, consumedEvidence: twoSupportEvidence }),
      provider: lowSupportAdapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(lowSupportResult.ok).toBe(false)
    if (!lowSupportResult.ok) expect(lowSupportResult.failureReason).toBe('entailment_verification_failed')

    // 2. One not_entailed support paired with one entailed 0.99 support -> MUST reject!
    const notEntailedAdapter = createDeterministicVerifierAdapter({
      mutateEnvelope(envelope) {
        const decisions = envelope.entailmentDecisions as Array<{ claimOrder: number, decision: string, confidence: number }>
        const claim0Decisions = decisions.filter(d => d.claimOrder === 0)
        claim0Decisions[0]!.confidence = 0.99
        claim0Decisions[1]!.decision = 'not_entailed'
        claim0Decisions[1]!.confidence = 0.95
      },
    })
    const notEntailedResult = await executePublicationVerification({
      ...baseT0VerificationInput({ candidate: twoSupportCandidate, consumedEvidence: twoSupportEvidence }),
      provider: notEntailedAdapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(notEntailedResult.ok).toBe(false)
    if (!notEntailedResult.ok) expect(notEntailedResult.failureReason).toBe('entailment_verification_failed')

    // 3. Unknown surface coverage verdict (even with 0.95 confidence) -> prose_coverage_unverified!
    const unknownCoverageAdapter = createDeterministicVerifierAdapter({
      overrideSurfaceDecision: surface => surface.role === 'explanation_body'
        ? { decision: 'unknown', confidence: 0.95, reasonCodes: ['ambiguous_scope'] }
        : null,
    })
    const unknownResult = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: unknownCoverageAdapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(unknownResult.ok).toBe(false)
    if (!unknownResult.ok) expect(unknownResult.failureReason).toBe('prose_coverage_unverified')

    // 4. Duplicate, missing, foreign, and version-mismatched verdicts all fail closed!
    const edgeMutations: Array<[string, (env: Record<string, unknown>) => void, string]> = [
      ['missing surface verdict', env => { (env.surfaceVerdicts as unknown[]).pop() }, 'prose_coverage_failed'],
      ['duplicate surface verdict', env => {
        const list = env.surfaceVerdicts as Array<Record<string, unknown>>
        list[1] = structuredClone(list[0]!)
      }, 'prose_coverage_failed'],
      ['foreign surfaceId verdict', env => {
        const list = env.surfaceVerdicts as Array<Record<string, unknown>>
        list[0]!.surfaceId = 'surf_foreign_99'
      }, 'prose_coverage_failed'],
      ['wrong coverage verifierVersion', env => {
        const list = env.surfaceVerdicts as Array<Record<string, unknown>>
        list[0]!.verifierVersion = 'learn-v2.prose-coverage.v0'
      }, 'prose_coverage_failed'],
      ['wrong entailment verifierVersion', env => {
        const list = env.entailmentDecisions as Array<Record<string, unknown>>
        list[0]!.verifierVersion = 'learn-v2.entailment.v1'
      }, 'entailment_verification_failed'],
      ['foreign sourceAlias in entailment', env => {
        const list = env.entailmentDecisions as Array<Record<string, unknown>>
        list[0]!.sourceAlias = 'src_99'
      }, 'entailment_verification_failed'],
    ]

    for (const [label, mutateEnvelope, expectedCode] of edgeMutations) {
      const outcome = await executePublicationVerification({
        ...baseT0VerificationInput(),
        provider: createDeterministicVerifierAdapter({ mutateEnvelope }).provider,
        now: () => 1_800_000_010_000,
      })
      expect(outcome.ok, label).toBe(false)
      if (!outcome.ok) expect(outcome.failureReason, label).toBe(expectedCode)
    }
  })

  test('AC 8 exit fixtures: rejects tier laundering (T0->T2 downgrade, mixed tier, guide as T2, tierPolicyCompliant false, search-snippet T1)', async () => {
    const baseCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })

    // 1. Relabelling an unsupported T0 explanation surface + claim as T2 inside a t0_backed session -> tier_policy_failed!
    const t0ToT2 = structuredClone(baseCandidate)
    const expSurface = t0ToT2.surfaces.find(s => s.role === 'explanation_body')!
    const newT2ClaimOrder = t0ToT2.claims.length
    t0ToT2.claims.push({
      order: newT2ClaimOrder,
      claim: 'Illustrative explanation relabelled from unsupported T0.',
      provenanceTier: 'T2_illustrative_synthesis',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [],
      t1Attribution: null,
    })
    expSurface.provenanceTier = 'T2_illustrative_synthesis'
    expSurface.provenanceLabel = 'not_source_checked'
    expSurface.claimOrders = [newT2ClaimOrder]
    expSurface.body.segments.forEach(segment => { segment.claimOrders = [newT2ClaimOrder] })
    expSurface.ranges = [{ startCodeUnit: 0, endCodeUnit: expSurface.canonicalText.length, kind: 'assertion', claimOrders: [newT2ClaimOrder] }]
    t0ToT2.surfaceManifestDigest = computeSurfaceManifestDigest(t0ToT2.surfaces)

    const laundered = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: t0ToT2 }))
    expect(laundered.ok).toBe(false)
    if (!laundered.ok) expect(laundered.failureReason).toBe('tier_policy_failed')

    // 2. Guide surface labelled as T2 -> tier_policy_failed!
    const guideAsT2 = structuredClone(baseCandidate)
    const practiceGuide = guideAsT2.surfaces.find(s => s.role === 'practice_guide')!
    practiceGuide.provenanceTier = 'T2_illustrative_synthesis'
    practiceGuide.provenanceLabel = 'not_source_checked'
    guideAsT2.surfaceManifestDigest = computeSurfaceManifestDigest(guideAsT2.surfaces)
    const guideResult = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({ candidate: guideAsT2 }))
    expect(guideResult.ok).toBe(false)
    if (!guideResult.ok) expect(guideResult.failureReason).toBe('tier_policy_failed')

    // 3. Verifier flags tierPolicyCompliant: false -> tier_policy_failed!
    const tierFlagged = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: createDeterministicVerifierAdapter({
        overrideSurfaceDecision: surface => surface.role === 'worked_example_body'
          ? { tierPolicyCompliant: false, reasonCodes: ['unlabelled_model_knowledge'] }
          : null,
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(tierFlagged.ok).toBe(false)
    if (!tierFlagged.ok) expect(tierFlagged.failureReason).toBe('tier_policy_failed')

    // 4. T1 backed only by a search snippet (not fetched_publisher_content) -> tier_policy_failed!
    const snippetT1 = makeFetchedT1Evidence()
    snippetT1[0]!.contentKind = 'search_snippet'
    const lowerTierCandidate = createTeachingOnlyLowerTierCandidateV2()
    const snippetResult = buildFrozenPublicationVerificationRequest({
      candidate: lowerTierCandidate,
      primaryObjective: PRIMARY_OBJECTIVE,
      consumedEvidence: [],
      fetchedT1Evidence: snippetT1,
      allowTeachingOnlyLowerTiers: true,
      requestedModel: 'openrouter/anthropic/claude-verifier-requested',
    })
    expect(snippetResult.ok).toBe(false)
    if (!snippetResult.ok) expect(snippetResult.failureReason).toBe('tier_policy_failed')
  })

  test('AC 4 & AC 8 exit fixtures: remediation passes with changed reasoning + fresh cases, and rejects unchanged, encouragement-only, name-swap, paraphrase, failed-case reuse, and catalogue collisions', async () => {
    const remediationCandidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'selected' })
    const remediationCtx = makeRemediationContext()

    // 1. Valid targeted remediation passes cleanly
    const passing = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: remediationCandidate,
        remediation: remediationCtx,
        catalogueGate: makeCatalogueGate(),
      }),
      provider: createDeterministicVerifierAdapter().provider,
      now: () => 1_800_000_010_000,
    })
    expect(passing.ok).toBe(true)
    if (passing.ok) {
      expect(passing.receipt.remediationChangeVerified).toBe(true)
      expect(passing.remediationChangeVerdict?.changedReasoningVerified).toBe(true)
      expect(passing.remediationChangeVerdict?.freshCasesVerified).toBe(true)
    }

    // 2. Identical predecessor text -> rejected deterministically before dispatch!
    const predWorkedText = remediationCtx.predecessorTeaching.surfaces.find(s => s.role === 'worked_example_body')!.canonicalText
    const unchangedCandidate = updateSurfaceMarkdown(remediationCandidate, 'worked_example_body', predWorkedText)
    const rUnchanged = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: unchangedCandidate,
      remediation: remediationCtx,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(rUnchanged.ok).toBe(false)
    if (!rUnchanged.ok) expect(rUnchanged.failureReason).toBe('remediation_change_unverified')

    // 3. Encouragement-only wrapper around unchanged predecessor text -> rejected deterministically!
    const wrappedCandidate = updateSurfaceMarkdown(
      remediationCandidate,
      'worked_example_body',
      `Great effort! Let's review again. ${predWorkedText} You've got this!`,
    )
    expect(isTriviallyUnchangedRemediationText(predWorkedText, wrappedCandidate.surfaces.find(s => s.role === 'worked_example_body')!.canonicalText)).toEqual({
      unchanged: true,
      reason: 'encouragement_only_wrapper',
    })
    const rWrapped = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: wrappedCandidate,
      remediation: remediationCtx,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(rWrapped.ok).toBe(false)
    if (!rWrapped.ok) expect(rWrapped.failureReason).toBe('remediation_change_unverified')

    // 4. Name-only swap (trolley -> sled, identical reasoning & numbers) -> rejected deterministically!
    const nameSwappedText = predWorkedText.replace(/trolley/g, 'sled')
    expect(isTriviallyUnchangedRemediationText(predWorkedText, nameSwappedText)).toEqual({
      unchanged: true,
      reason: 'name_swap_only',
    })
    const nameSwappedCandidate = updateSurfaceMarkdown(remediationCandidate, 'worked_example_body', nameSwappedText)
    const rSwap = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: nameSwappedCandidate,
      remediation: remediationCtx,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(rSwap.ok).toBe(false)
    if (!rSwap.ok) expect(rSwap.failureReason).toBe('remediation_change_unverified')

    // 5. Semantic paraphrase rejected by independent verifier -> remediation_change_unverified!
    const paraphraseRejected = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: remediationCandidate,
        remediation: remediationCtx,
        catalogueGate: makeCatalogueGate(),
      }),
      provider: createDeterministicVerifierAdapter({
        mutateEnvelope(envelope) {
          envelope.remediationChangeVerdict = {
            decision: 'reject',
            basisAlias: 'basis_prior_01',
            predecessorContentDigest: remediationCtx.predecessorTeaching.contentDigest,
            changedReasoningVerified: false,
            freshCasesVerified: true,
            confidence: 0.92,
            reasonCodes: ['paraphrase_only'],
          }
        },
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(paraphraseRejected.ok).toBe(false)
    if (!paraphraseRejected.ok) expect(paraphraseRejected.failureReason).toBe('remediation_change_unverified')

    // 6. Failed-case text reuse in independent_application_prompt -> rejected!
    const failedCaseReused = updateSurfaceMarkdown(
      remediationCandidate,
      'independent_application_prompt',
      remediationCtx.predecessorTeaching.failedCaseTexts![0]!,
    )
    const rFailedCase = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: failedCaseReused,
      remediation: remediationCtx,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(rFailedCase.ok).toBe(false)
    if (!rFailedCase.ok) expect(rFailedCase.failureReason).toBe('remediation_change_unverified')

    // 7. Full catalogue gate rejects collision with reserved Measurement Item case AND concurrent catalogue publication!
    const appText = remediationCandidate.surfaces.find(s => s.role === 'independent_application_prompt')!.canonicalText
    const collidingCatalogue = makeCatalogueGate({
      existingCases: [
        {
          caseId: 'case_reserved_collision',
          usageClass: 'measurement_reserved',
          reservedAt: 1_799_000_000_000,
          scenarioFingerprint: computeCanonicalCaseScenarioFingerprint(appText),
          solutionFingerprint: computeCanonicalCaseScenarioFingerprint('2.5 m/s'),
        },
      ],
    })
    const rReserved = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remediationCandidate,
      remediation: remediationCtx,
      catalogueGate: collidingCatalogue,
    }))
    expect(rReserved.ok).toBe(false)
    if (!rReserved.ok) expect(rReserved.failureReason).toBe('remediation_change_unverified')

    const concurrentCatalogue = makeCatalogueGate({ catalogRevision: 4, currentCatalogRevision: 5 })
    const rConcurrent = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remediationCandidate,
      remediation: remediationCtx,
      catalogueGate: concurrentCatalogue,
    }))
    expect(rConcurrent.ok).toBe(false)
    if (!rConcurrent.ok) expect(rConcurrent.failureReason).toBe('stale_brief_input')

    // 8. Measurement Item remediation withholds causal answer/prompt excerpts strictly
    const leakedMeasurementRem: LearnV2RemediationVerificationContext = {
      ...remediationCtx,
      measurementContextWithheld: true,
    }
    const rWithheldLeak = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remediationCandidate,
      remediation: leakedMeasurementRem,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(rWithheldLeak.ok).toBe(false)
    if (!rWithheldLeak.ok) expect(rWithheldLeak.failureReason).toBe('measurement_context_withheld')
  })

  test('AC 5: retrieval checks actual chosen capability and its own evidence group, not merely a matching alias', async () => {
    // 1. Verifier rejects matching alias attached to a primary-objective question (elicitsTargetCapability: false)
    const aliasOnly = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: createDeterministicVerifierAdapter({
        mutateEnvelope(envelope) {
          const ret = envelope.retrievalTargetVerdict as Record<string, unknown>
          ret.elicitsTargetCapability = false
          ret.reasonCodes = ['alias_only_primary_prompt']
        },
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(aliasOnly.ok).toBe(false)
    if (!aliasOnly.ok) expect(aliasOnly.failureReason).toBe('retrieval_evidence_unavailable')

    // 2. Retrieval claim citing a primary-only source outside retrieval objective's own evidence group -> rejected!
    const primaryOnlyEvidence = makeConsumedEvidence()
    primaryOnlyEvidence[1]!.evidenceGroups = ['primary']
    primaryOnlyEvidence[1]!.authorizedObjectiveIds = [FIXTURE_IDS.primaryObjectiveId]
    const wrongGroup = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      consumedEvidence: primaryOnlyEvidence,
    }))
    expect(wrongGroup.ok).toBe(false)
    if (!wrongGroup.ok) expect(wrongGroup.failureReason).toBe('retrieval_evidence_unavailable')
  })

  test('AC 2 & AC 6: oversize verifier request blocks without truncation or dispatch, self-verdict is forbidden, and ambiguous post-dispatch outcomes require reconciliation', async () => {
    // 1. Oversize blocks before dispatch with zero provider calls and zero truncation!
    const adapter = createDeterministicVerifierAdapter()
    const oversize = await executePublicationVerification({
      ...baseT0VerificationInput({ providerMaxRequestBytes: 4_000 }),
      provider: adapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(adapter.getCallCount()).toBe(0)
    expect(oversize.ok).toBe(false)
    if (!oversize.ok) expect(oversize.failureReason).toBe('verification_input_too_large')

    // 2. Generator self-verdict (verifier responseId === generatorResponseId) -> rejected!
    const selfVerdict = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: createDeterministicVerifierAdapter({ responseId: 'gen_resp_separate_01' }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(selfVerdict.ok).toBe(false)
    if (!selfVerdict.ok) expect(selfVerdict.failureReason).toBe('prose_coverage_unverified')

    // 3. Post-dispatch timeout -> classified as reconciliation_required (blocked), preserving frozen digests!
    const timedOut = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: async () => {
        throw Object.assign(new Error('Gateway 504 timeout'), { aiGatewayFailureKind: 'outcome_unknown' })
      },
      now: () => 1_800_000_010_000,
    })
    expect(timedOut.ok).toBe(false)
    if (!timedOut.ok) {
      expect(timedOut.failureReason).toBe('reconciliation_required')
      expect(timedOut.sessionStatus).toBe('blocked')
      expect(timedOut.reconciliation?.reconciliationState).toBe('required')
      expect(timedOut.reconciliation?.preservedRequestDigest).toBe(timedOut.frozenRequest?.verifierRequestDigest)
    }
  })

  test('AC 7 & AC 8 exit fixture: declared lower-tier teaching-only candidate verifies without Phase G or invented T0 supports and CANNOT grant mastery', async () => {
    const lowerTier = createTeachingOnlyLowerTierCandidateV2()
    const adapter = createDeterministicVerifierAdapter()

    // Rejected when lower-tier lane is not explicitly declared
    const undeclared = buildFrozenPublicationVerificationRequest({
      candidate: lowerTier,
      primaryObjective: PRIMARY_OBJECTIVE,
      consumedEvidence: [],
      fetchedT1Evidence: makeFetchedT1Evidence(),
      requestedModel: 'openrouter/anthropic/claude-verifier-requested',
    })
    expect(undeclared.ok).toBe(false)
    if (!undeclared.ok) expect(undeclared.failureReason).toBe('tier_policy_failed')

    // Verified when explicitly declared; zero T0 pairs, Phase G stays off, mastery strictly denied!
    const outcome = await executePublicationVerification({
      candidate: lowerTier,
      primaryObjective: PRIMARY_OBJECTIVE,
      consumedEvidence: [],
      fetchedT1Evidence: makeFetchedT1Evidence(),
      allowTeachingOnlyLowerTiers: true,
      requestedModel: 'openrouter/anthropic/claude-verifier-requested',
      provider: adapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(adapter.getCallCount()).toBe(1)
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    expect(outcome.receipt.entailmentPairCount).toBe(0)
    expect(outcome.receipt.surfaceVerdictCount).toBe(2)
    expect(outcome.teachingAvailability).toBe('teaching_only_t1_t2')
    expect(outcome.assessmentEligibility).toBe('ineligible_no_t0')
    expect(outcome.canGrantMastery).toBe(false)
    expect(outcome.phaseGActivated).toBe(false)
    expect(canVerificationOutcomeGrantMastery(outcome)).toBe(false)
    expect(() => assertVerificationOutcomeCanGrantMastery(outcome)).toThrow(/tier_policy_failed/)
  })

  test('shared primary+retrieval evidence deduplicates once, rejects post-dispatch revocation or catalogue drift, and supports withheld measurement remediation', async () => {
    // 1. Shared source snapshot across BOTH primary and retrieval groups appears ONCE in evidenceDictionary.
    const sharedEvidence: LearnV2ConsumedEvidenceEntry[] = [
      {
        sourceSnapshotId: FIXTURE_IDS.primarySourceId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceExcerptId: 'exc_shared_01' as Id<'learnSourceExcerpts'>,
        excerptDigest: sha256LearnDigest(PRIMARY_EXCERPT_TEXT),
        excerptText: PRIMARY_EXCERPT_TEXT,
        evidenceGroups: ['primary'],
        authorizedObjectiveIds: [FIXTURE_IDS.primaryObjectiveId],
        rightsStatus: 'permitted',
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        purged: false,
      },
      {
        sourceSnapshotId: FIXTURE_IDS.primarySourceId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceExcerptId: 'exc_shared_01' as Id<'learnSourceExcerpts'>,
        excerptDigest: sha256LearnDigest(PRIMARY_EXCERPT_TEXT),
        excerptText: PRIMARY_EXCERPT_TEXT,
        evidenceGroups: ['retrieval'],
        authorizedObjectiveIds: [FIXTURE_IDS.retrievalObjectiveId],
        rightsStatus: 'permitted',
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        purged: false,
      },
    ]
    const sharedCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
    for (const claim of sharedCandidate.claims) {
      if (claim.evidenceGroup === 'retrieval') {
        claim.supportSourceSnapshotIds = [FIXTURE_IDS.primarySourceId]
      }
    }
    let observedDictCount = 0
    const dedupAdapter = createDeterministicVerifierAdapter({
      inspectPayload(payload) {
        const dict = (payload as unknown as { evidenceDictionary: Array<{ evidenceGroups: string[] }> }).evidenceDictionary
        observedDictCount = dict.length
        expect(dict[0]!.evidenceGroups).toEqual(['primary', 'retrieval'])
      },
    })
    const dedupOutcome = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: sharedCandidate,
        consumedEvidence: sharedEvidence,
        retrievalTarget: {
          ...RETRIEVAL_TARGET,
          allowedSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
        },
      }),
      provider: dedupAdapter.provider,
      now: () => 1_800_000_010_000,
    })
    expect(dedupOutcome.ok).toBe(true)
    expect(observedDictCount).toBe(1)

    // 2. Post-dispatch revocation of retrieval group link rejects commit with retrieval_evidence_unavailable!
    const revokedAfterDispatch = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: sharedCandidate,
        consumedEvidence: sharedEvidence,
        retrievalTarget: {
          ...RETRIEVAL_TARGET,
          allowedSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
        },
      }),
      provider: createDeterministicVerifierAdapter().provider,
      loadCurrentPinsAfterDispatch: () => ({
        currentEvidence: [sharedEvidence[0]!],
      }),
      now: () => 1_800_000_010_000,
    })
    expect(revokedAfterDispatch.ok).toBe(false)
    if (!revokedAfterDispatch.ok) {
      expect(revokedAfterDispatch.failureReason).toBe('retrieval_evidence_unavailable')
    }

    // 3. Remediation with measurementContextWithheld: true passes cleanly without leaking causal excerpts,
    //    AND rejects post-dispatch catalogue revision advancement + rejects name-swapped failed-case reuse.
    const remCandidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'no_prior_teaching' })
    const withheldRemediation = makeRemediationContext()
    withheldRemediation.measurementContextWithheld = true
    withheldRemediation.causalAnswerExcerpt = null
    withheldRemediation.causalPromptExcerpt = null
    const withheldOk = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: remCandidate,
        retrievalTarget: null,
        remediation: withheldRemediation,
        catalogueGate: makeCatalogueGate(),
      }),
      provider: createDeterministicVerifierAdapter({
        inspectPayload(payload) {
          const serialized = JSON.stringify(payload)
          expect(serialized).not.toContain('causalAnswerExcerpt')
          expect(serialized).not.toContain('causalPromptExcerpt')
        },
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(withheldOk.ok).toBe(true)

    const driftedCatalog = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: remCandidate,
        retrievalTarget: null,
        remediation: withheldRemediation,
        catalogueGate: makeCatalogueGate(),
      }),
      provider: createDeterministicVerifierAdapter().provider,
      loadCurrentPinsAfterDispatch: () => ({
        currentCatalogState: { catalogRevision: 5, historyCoverageWatermark: 'watermark.v1:5' },
      }),
      now: () => 1_800_000_010_000,
    })
    expect(driftedCatalog.ok).toBe(false)
    if (!driftedCatalog.ok) {
      expect(driftedCatalog.failureReason).toBe('stale_brief_input')
    }

    // Name-swapped copy of failedCaseTexts on independent_application_prompt -> rejected deterministically!
    const failedCaseNameSwap = updateSurfaceMarkdown(
      remCandidate,
      'independent_application_prompt',
      'Two magnetic sleds collide and stick together on an air track.',
    )
    const nameSwapBlocked = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: failedCaseNameSwap,
      retrievalTarget: null,
      remediation: withheldRemediation,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(nameSwapBlocked.ok).toBe(false)
    if (!nameSwapBlocked.ok) {
      expect(nameSwapBlocked.failureReason).toBe('remediation_change_unverified')
    }
  })
})

describe('Phase D9 authenticated Convex read helpers: exact pinned excerpts and bounded full catalogue gate', () => {
  test('loadConsumedEvidenceDictionaryForOwner selects the exact pinned excerpt (not an arbitrary first excerpt) and enforces owner/live/link authority', async () => {
    const t = convexTest(schema, modules)
    const userId = 'token|owner-d9'
    const otherUserId = 'token|other-user'
    const now = 1_800_000_000_000

    const seeded = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', {
        userId,
        name: 'Physics Notes',
        documentCount: 1,
        updatedAt: now,
      })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        title: 'Classical Mechanics',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        createdAt: now,
        updatedAt: now,
      })
      const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        order: 0,
        title: PRIMARY_OBJECTIVE.title,
        capability: PRIMARY_OBJECTIVE.capability,
        depth: 'working',
      })
      const retrievalObjectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        order: 1,
        title: RETRIEVAL_TARGET.title,
        capability: RETRIEVAL_TARGET.capability,
        depth: 'foundational',
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'user_url',
        externalKey: 'https://physics.example.org/textbook-ch4',
        canonicalUrl: 'https://physics.example.org/textbook-ch4',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 2,
        recordRevision: 3,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        privateLocator: 'https://physics.example.org/textbook-ch4',
        contentHash: 'a'.repeat(64),
        createdAt: now,
      })
      // Two excerpts for the SAME snapshot — verify the helper reads the EXACT pinned 2nd excerpt!
      const firstExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: snapshotId,
        locator: 'section-1',
        excerpt: 'Arbitrary first excerpt about kinematics.',
        rightsStatus: 'permitted',
      })
      const secondExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: snapshotId,
        locator: 'section-4',
        excerpt: PRIMARY_EXCERPT_TEXT,
        rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId: primaryObjectiveId,
        sourceSnapshotId: snapshotId,
        coverage: 'strong',
      })
      return {
        learningVoidId,
        blueprintRevisionId,
        primaryObjectiveId,
        retrievalObjectiveId,
        snapshotId,
        firstExcerptId,
        secondExcerptId,
      }
    })

    // Loads exact 2nd pinned excerpt (never defaults to firstExcerptId).
    const loaded = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
        },
      ],
    }))
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.entries).toHaveLength(1)
      expect(loaded.entries[0]!.sourceExcerptId).toBe(String(seeded.secondExcerptId))
      expect(loaded.entries[0]!.excerptText).toBe(PRIMARY_EXCERPT_TEXT)
      expect(loaded.entries[0]!.sourceSnapshotRevision).toBe(2)
      expect(loaded.entries[0]!.sourceRecordRevision).toBe(3)
    }

    // Denies cross-owner access.
    const crossOwner = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, otherUserId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
        },
      ],
    }))
    expect(crossOwner.ok).toBe(false)
    if (!crossOwner.ok) expect(crossOwner.failureReason).toBe('source_unavailable')

    // Denies retrieval group when snapshot is NOT linked to retrievalObjectiveId.
    const unlinkedRetrieval = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['retrieval'],
          targetObjectiveIds: [seeded.retrievalObjectiveId],
        },
      ],
    }))
    expect(unlinkedRetrieval.ok).toBe(false)
    if (!unlinkedRetrieval.ok) expect(unlinkedRetrieval.failureReason).toBe('retrieval_evidence_unavailable')

    // Folder-document source path verifies matching document revision/contentHash and fails closed on drift!
    const folderSeed = await t.run(async (ctx) => {
      const folder = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', userId)).first()
      const docId = await ctx.db.insert('documents', {
        userId,
        folderId: folder!._id,
        filename: 'chapter4.pdf',
        status: 'success',
        fileSize: 2048,
        contentHash: 'hash-ch4-v1',
        sourceRevision: 'rev-1',
      })
      const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId: seeded.learningVoidId,
        origin: 'folder_document',
        externalKey: `doc:${docId}`,
        folderDocumentId: docId,
      })
      const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId: folderIdentityId,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'unknown',
        conflictStatus: 'clear',
        contentHash: 'hash-ch4-v1',
        sourceRevision: 'rev-1',
        createdAt: now,
      })
      const folderExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: folderSnapshotId,
        locator: 'page-12',
        rightsStatus: 'unknown',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId: seeded.primaryObjectiveId,
        sourceSnapshotId: folderSnapshotId,
        coverage: 'strong',
      })
      return { docId, folderSnapshotId, folderExcerptId }
    })

    const folderLoaded = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: folderSeed.folderSnapshotId,
          sourceExcerptId: folderSeed.folderExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
          resolvedFolderExcerptText: PRIMARY_EXCERPT_TEXT,
        },
      ],
    }))
    expect(folderLoaded.ok).toBe(true)
    if (folderLoaded.ok) {
      expect(folderLoaded.entries[0]!.contentHash).toBe('hash-ch4-v1')
      expect(folderLoaded.entries[0]!.sourceRevision).toBe('rev-1')
    }

    // Mutate folder document contentHash -> must fail closed!
    await t.run(async (ctx) => {
      await ctx.db.patch(folderSeed.docId, { contentHash: 'hash-ch4-v2-mutated' })
    })
    const folderDrifted = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: folderSeed.folderSnapshotId,
          sourceExcerptId: folderSeed.folderExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
          resolvedFolderExcerptText: PRIMARY_EXCERPT_TEXT,
        },
      ],
    }))
    expect(folderDrifted.ok).toBe(false)
    if (!folderDrifted.ok) expect(folderDrifted.failureReason).toBe('source_unavailable')

    // Finding 6 regression: rejects draft/superseded blueprint revisions and > 15 unique targetObjectiveIds
    const extraBp = await t.run(async (ctx) => {
      const bp = await ctx.db.query('learnBlueprints').withIndex('by_userId', q => q.eq('userId', userId)).first()
      const draftBpId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId: bp!._id,
        learningVoidId: seeded.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      })
      const extraObjectiveIds: Id<'learnObjectives'>[] = []
      for (let i = 0; i < 16; i++) {
        extraObjectiveIds.push(await ctx.db.insert('learnObjectives', {
          userId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          order: 10 + i,
          title: `Extra Objective ${i}`,
          capability: `Extra capability ${i}`,
          depth: 'foundational',
        }))
      }
      return { draftBpId, extraObjectiveIds }
    })

    const draftBpResult = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: extraBp.draftBpId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
        },
      ],
    }))
    expect(draftBpResult.ok).toBe(false)
    if (!draftBpResult.ok) expect(draftBpResult.failureReason).toBe('source_unavailable')

    // Deduplicated duplicate objective IDs stay under limit (1 unique objective passes)
    const dedupObjOk = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary', 'primary'],
          targetObjectiveIds: Array.from({ length: 16 }, () => seeded.primaryObjectiveId),
        },
      ],
    }))
    expect(dedupObjOk.ok).toBe(true)
    if (dedupObjOk.ok) {
      expect(dedupObjOk.entries[0]!.authorizedObjectiveIds).toHaveLength(1)
      expect(dedupObjOk.entries[0]!.evidenceGroups).toEqual(['primary'])
    }

    // 16 distinct targetObjectiveIds fails closed with verification_input_too_large
    const overflowObjs = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: extraBp.extraObjectiveIds,
        },
      ],
    }))
    expect(overflowObjs.ok).toBe(false)
    if (!overflowObjs.ok) expect(overflowObjs.failureReason).toBe('verification_input_too_large')

    // Stage B P2 regression: folder_document pilot-scope parity & retiring folder fail closed
    await t.run(async (ctx) => {
      await ctx.db.patch(folderSeed.docId, { contentHash: 'hash-ch4-v1', pilotScoped: true })
    })
    const pilotDocInOrdinaryVoid = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: folderSeed.folderSnapshotId,
          sourceExcerptId: folderSeed.folderExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
          resolvedFolderExcerptText: PRIMARY_EXCERPT_TEXT,
        },
      ],
    }))
    expect(pilotDocInOrdinaryVoid.ok).toBe(false)
    if (!pilotDocInOrdinaryVoid.ok) expect(pilotDocInOrdinaryVoid.failureReason).toBe('source_unavailable')

    await t.run(async (ctx) => {
      await ctx.db.patch(folderSeed.docId, { pilotScoped: undefined })
      const folder = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', userId)).first()
      await ctx.db.insert('learnPilotFolderTombstones', {
        folderId: folder!._id,
        userId,
        retirement: { phase: 'discover', table: 0, cursor: null, found: false },
        retirementUpdatedAt: now,
      })
    })
    const retiringDocFolder = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: folderSeed.folderSnapshotId,
          sourceExcerptId: folderSeed.folderExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
          resolvedFolderExcerptText: PRIMARY_EXCERPT_TEXT,
        },
      ],
    }))
    expect(retiringDocFolder.ok).toBe(false)
    if (!retiringDocFolder.ok) expect(retiringDocFolder.failureReason).toBe('source_unavailable')

    // Stage B P3 regression: duplicate learnObjectiveSources rows return { ok: false, failureReason } instead of throwing
    await t.run(async (ctx) => {
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId: seeded.primaryObjectiveId,
        sourceSnapshotId: seeded.snapshotId,
        coverage: 'strong',
      })
    })
    const duplicateObjLink = await t.run(ctx => loadConsumedEvidenceDictionaryForOwner(ctx, userId, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      pinnedExcerpts: [
        {
          sourceSnapshotId: seeded.snapshotId,
          sourceExcerptId: seeded.secondExcerptId,
          evidenceGroups: ['primary'],
          targetObjectiveIds: [seeded.primaryObjectiveId],
        },
      ],
    }))
    expect(duplicateObjLink.ok).toBe(false)
    if (!duplicateObjLink.ok) expect(duplicateObjLink.failureReason).toBe('source_unavailable')
  })

  test('loadFullCatalogueGateForOwner reads bounded owner catalogue, matches artifact-lineage fingerprints, and flags overflow above 256 cases', async () => {
    const t = convexTest(schema, modules)
    const userId = 'token|owner-catalogue'
    const now = 1_800_000_000_000
    const reservedText = 'Reserved case: a 9 kg sled slides into a 3 kg sled.'
    const artifactFingerprint = await normalizedInstructionalCaseFingerprint(reservedText)
    expect(computeCanonicalCaseScenarioFingerprint(reservedText)).toBe(artifactFingerprint)

    const catalogId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnAssessmentCatalogs', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        catalogRevision: 7,
        instrumentationEpoch: 'epoch.v1',
        historyBasisVersion: 'history.v1',
        historyCoverageWatermark: 'watermark.v1:7',
        historyCompleteness: 'prospective_complete',
        createdAt: now,
      })
      await ctx.db.insert('learnAssessmentCases', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        caseKey: 'reserved-01',
        scenarioFingerprint: artifactFingerprint,
        solutionFingerprint: await normalizedInstructionalCaseFingerprint('solution'),
        identityPolicyVersion: 'learn-v2.instructional-case.v1',
        usageClass: 'unknown',
        reservedAt: now,
        createdAt: now,
      })
      return id
    })

    // Finding 2 regression: semanticSeparationDecision defaults explicitly to null, or propagates caller decision
    const gate = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId))
    expect(gate.ok).toBe(true)
    if (!gate.ok) return
    expect(gate.gate.catalogRevision).toBe(7)
    expect(gate.gate.corpusOverflow).toBe(false)
    expect(gate.gate.existingCases).toHaveLength(1)
    expect(gate.gate.existingCases[0]!.scenarioFingerprint).toBe(artifactFingerprint)
    expect(gate.gate.semanticSeparationDecision).toBeNull()

    const gateWithDecision = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, {
      semanticSeparationDecision: { decision: 'pass', coverage: 'complete' },
    }))
    expect(gateWithDecision.ok).toBe(true)
    if (gateWithDecision.ok) {
      expect(gateWithDecision.gate.semanticSeparationDecision).toEqual({ decision: 'pass', coverage: 'complete' })
    }

    // Finding 3 regression: historyCompleteness === 'unknown' or blank provenance fails closed
    await t.run(async (ctx) => {
      await ctx.db.patch(catalogId, { historyCompleteness: 'unknown' })
    })
    const unknownHistory = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId))
    expect(unknownHistory.ok).toBe(false)
    if (!unknownHistory.ok) expect(unknownHistory.failureReason).toBe('remediation_change_unverified')

    await t.run(async (ctx) => {
      await ctx.db.patch(catalogId, { historyCompleteness: 'prospective_complete', historyCoverageWatermark: '   ' })
    })
    const blankWatermark = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId))
    expect(blankWatermark.ok).toBe(false)
    if (!blankWatermark.ok) expect(blankWatermark.failureReason).toBe('remediation_change_unverified')

    await t.run(async (ctx) => {
      await ctx.db.patch(catalogId, { historyCoverageWatermark: 'watermark.v1:7' })
    })

    // Finding 3 regression: pilotSpaceId applies publicationCatalog(catalog, pilot) and denies cross-owner/archived/retiring pilots
    const pilotIds = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot Folder', documentCount: 0, updatedAt: now })
      const pilotVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        pilotScoped: true,
        pilotCatalogRevision: 19,
        title: 'Pilot Void',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const archivedVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        pilotScoped: true,
        pilotCatalogRevision: 20,
        title: 'Archived Pilot Void',
        status: 'archived',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const otherFolderId = await ctx.db.insert('folders', { userId: 'token|someone-else', name: 'Other', documentCount: 0, updatedAt: now })
      const otherVoidId = await ctx.db.insert('learningVoids', {
        userId: 'token|someone-else',
        folderId: otherFolderId,
        pilotScoped: true,
        pilotCatalogRevision: 21,
        title: 'Other Owner Pilot Void',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      return { folderId, pilotVoidId, archivedVoidId, otherVoidId }
    })

    const pilotGate = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: pilotIds.pilotVoidId }))
    expect(pilotGate.ok).toBe(true)
    if (pilotGate.ok) {
      expect(pilotGate.gate.catalogRevision).toBe(19)
      expect(pilotGate.gate.currentCatalogRevision).toBe(19)
    }

    const archivedPilot = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: pilotIds.archivedVoidId }))
    expect(archivedPilot.ok).toBe(false)
    if (!archivedPilot.ok) expect(archivedPilot.failureReason).toBe('remediation_change_unverified')

    const foreignPilot = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: pilotIds.otherVoidId }))
    expect(foreignPilot.ok).toBe(false)
    if (!foreignPilot.ok) expect(foreignPilot.failureReason).toBe('remediation_change_unverified')

    // Retiring pilot tombstone blocks catalogue gate
    await t.run(async (ctx) => {
      await ctx.db.insert('learnPilotFolderTombstones', {
        folderId: pilotIds.folderId,
        userId,
        learningVoidId: pilotIds.pilotVoidId,
        retirement: { phase: 'discover', table: 0, cursor: null, found: false },
        retirementUpdatedAt: now,
      })
    })
    const retiringPilot = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: pilotIds.pilotVoidId }))
    expect(retiringPilot.ok).toBe(false)
    if (!retiringPilot.ok) expect(retiringPilot.failureReason).toBe('remediation_change_unverified')

    // Stage B P1 regression: ordinary (non-pilot) learningVoidId and pilot void with deleted backing folder MUST fail closed!
    const extraPilotChecks = await t.run(async (ctx) => {
      const ordinaryFolderId = await ctx.db.insert('folders', { userId, name: 'Ordinary Folder', documentCount: 0, updatedAt: now })
      const ordinaryVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId: ordinaryFolderId,
        title: 'Ordinary Non-Pilot Void',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const deletedFolderId = await ctx.db.insert('folders', { userId, name: 'Deleted Pilot Folder', documentCount: 0, updatedAt: now })
      const orphanedPilotVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId: deletedFolderId,
        pilotScoped: true,
        pilotCatalogRevision: 25,
        title: 'Orphaned Pilot Void',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.delete(deletedFolderId)
      return { ordinaryVoidId, orphanedPilotVoidId }
    })

    const ordinaryPassedAsPilot = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: extraPilotChecks.ordinaryVoidId }))
    expect(ordinaryPassedAsPilot.ok).toBe(false)
    if (!ordinaryPassedAsPilot.ok) expect(ordinaryPassedAsPilot.failureReason).toBe('remediation_change_unverified')

    const deletedFolderPilot = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId, { pilotSpaceId: extraPilotChecks.orphanedPilotVoidId }))
    expect(deletedFolderPilot.ok).toBe(false)
    if (!deletedFolderPilot.ok) expect(deletedFolderPilot.failureReason).toBe('remediation_change_unverified')

    // Overflow sentinel: 257th case flips corpusOverflow to true without calling .collect()
    await t.run(async (ctx) => {
      for (let i = 0; i < 256; i++) {
        await ctx.db.insert('learnAssessmentCases', {
          userId,
          storageVersion: 'learn-v2.measurement-storage.v1',
          caseKey: `case-${i}`,
          scenarioFingerprint: computeCanonicalCaseScenarioFingerprint(`case-${i}`),
          solutionFingerprint: computeCanonicalCaseScenarioFingerprint(`sol-${i}`),
          identityPolicyVersion: 'learn-v2.instructional-case.v1',
          usageClass: 'unknown',
          createdAt: now,
        })
      }
    })
    const overflowGate = await t.run(ctx => loadFullCatalogueGateForOwner(ctx, userId))
    expect(overflowGate.ok).toBe(true)
    if (overflowGate.ok) {
      expect(overflowGate.gate.corpusOverflow).toBe(true)
      expect(overflowGate.gate.existingCases).toHaveLength(256)
    }
  })

  test('Stage A review regressions (Findings 2, 4, 5, 7): fail-closed separation, timeout signal + preserved responseId, pair-exact evidence liveness, and deterministic remediation hardening', async () => {
    // Finding 2: reserved cases with semanticSeparationDecision omitted (undefined) MUST fail closed!
    const remCandidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'no_prior_teaching' })
    const gateWithoutDecision = makeCatalogueGate()
    delete gateWithoutDecision.semanticSeparationDecision
    const missingSeparation = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: makeRemediationContext(),
      catalogueGate: gateWithoutDecision,
    }))
    expect(missingSeparation.ok).toBe(false)
    if (!missingSeparation.ok) expect(missingSeparation.failureReason).toBe('remediation_change_unverified')

    // Finding 4: default AbortSignal is attached at dispatch without altering frozen verifierRequestDigest,
    // AND response.id is preserved in reconciliation.preservedResponseId when post-dispatch pin loading throws!
    let receivedSignal: AbortSignal | undefined
    const signalAdapter = createDeterministicVerifierAdapter({
      responseId: 'verif_resp_captured_before_throw_01',
      inspectPayload(_payload, params) {
        receivedSignal = params.signal
      },
    })
    const postDispatchThrow = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: signalAdapter.provider,
      loadCurrentPinsAfterDispatch: async () => {
        throw new Error('Convex read failed after provider returned response')
      },
      now: () => 1_800_000_010_000,
    })
    expect(receivedSignal).toBeInstanceOf(AbortSignal)
    expect(postDispatchThrow.ok).toBe(false)
    if (!postDispatchThrow.ok) {
      expect(postDispatchThrow.failureReason).toBe('reconciliation_required')
      expect(postDispatchThrow.sessionStatus).toBe('blocked')
      expect(postDispatchThrow.reconciliation?.preservedResponseId).toBe('verif_resp_captured_before_throw_01')
    }

    // Finding 5: flat-set blurring across (evidenceGroup, objectiveId) pairs is prevented on freeze AND post-dispatch,
    // and a purged/revoked duplicate currentEvidence entry fails closed!
    const blurredEvidence: LearnV2ConsumedEvidenceEntry[] = [
      {
        sourceSnapshotId: FIXTURE_IDS.primarySourceId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceExcerptId: 'exc_blur_01' as Id<'learnSourceExcerpts'>,
        excerptDigest: sha256LearnDigest(PRIMARY_EXCERPT_TEXT),
        excerptText: PRIMARY_EXCERPT_TEXT,
        evidenceGroups: ['primary'],
        authorizedObjectiveIds: [FIXTURE_IDS.primaryObjectiveId],
        rightsStatus: 'permitted',
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        purged: false,
      },
      {
        sourceSnapshotId: FIXTURE_IDS.primarySourceId,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceExcerptId: 'exc_blur_01' as Id<'learnSourceExcerpts'>,
        excerptDigest: sha256LearnDigest(PRIMARY_EXCERPT_TEXT),
        excerptText: PRIMARY_EXCERPT_TEXT,
        evidenceGroups: ['retrieval'],
        authorizedObjectiveIds: ['obj_unrelated_99'],
        rightsStatus: 'permitted',
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        purged: false,
      },
    ]
    // Snapshot has ('primary', primaryObj) and ('retrieval', obj_unrelated_99) — NOT ('retrieval', retrievalObj)!
    const blurCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
    for (const claim of blurCandidate.claims) {
      if (claim.evidenceGroup === 'retrieval') claim.supportSourceSnapshotIds = [FIXTURE_IDS.primarySourceId]
    }
    const blurredFreeze = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: blurCandidate,
      consumedEvidence: blurredEvidence,
      retrievalTarget: {
        ...RETRIEVAL_TARGET,
        allowedSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      },
    }))
    expect(blurredFreeze.ok).toBe(false)
    if (!blurredFreeze.ok) expect(blurredFreeze.failureReason).toBe('retrieval_evidence_unavailable')

    // Post-dispatch duplicate currentEvidence entry where the 2nd duplicate is purged -> MUST reject!
    const validSharedEvidence: LearnV2ConsumedEvidenceEntry[] = [
      blurredEvidence[0]!,
      {
        ...blurredEvidence[1]!,
        authorizedObjectiveIds: [FIXTURE_IDS.retrievalObjectiveId],
      },
    ]
    const purgedDuplicateAfterDispatch = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: blurCandidate,
        consumedEvidence: validSharedEvidence,
        retrievalTarget: {
          ...RETRIEVAL_TARGET,
          allowedSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
        },
      }),
      provider: createDeterministicVerifierAdapter().provider,
      loadCurrentPinsAfterDispatch: () => ({
        currentEvidence: [
          validSharedEvidence[0]!,
          { ...validSharedEvidence[1]!, purged: true },
        ],
      }),
      now: () => 1_800_000_010_000,
    })
    expect(purgedDuplicateAfterDispatch.ok).toBe(false)
    if (!purgedDuplicateAfterDispatch.ok) expect(purgedDuplicateAfterDispatch.failureReason).toBe('source_unavailable')

    // Post-dispatch cross-group pair swap: ('primary', retrievalObj) + ('retrieval', primaryObj) must NOT satisfy ('retrieval', retrievalObj)!
    const swappedPairAfterDispatch = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: blurCandidate,
        consumedEvidence: validSharedEvidence,
        retrievalTarget: {
          ...RETRIEVAL_TARGET,
          allowedSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
        },
      }),
      provider: createDeterministicVerifierAdapter().provider,
      loadCurrentPinsAfterDispatch: () => ({
        currentEvidence: [
          { ...validSharedEvidence[0]!, evidenceGroups: ['primary'], authorizedObjectiveIds: [FIXTURE_IDS.retrievalObjectiveId] },
          { ...validSharedEvidence[1]!, evidenceGroups: ['retrieval'], authorizedObjectiveIds: [FIXTURE_IDS.primaryObjectiveId] },
        ],
      }),
      now: () => 1_800_000_010_000,
    })
    expect(swappedPairAfterDispatch.ok).toBe(false)
    if (!swappedPairAfterDispatch.ok) expect(swappedPairAfterDispatch.failureReason).toBe('source_unavailable')

    // Finding 7: deterministic predecessor sorting + strict validation of predecessor roles/text,
    // required changed teaching predecessor coverage, criterion keys, scorerVersion, and causal excerpt bounds!
    const remA = makeRemediationContext()
    const remB = makeRemediationContext()
    remB.predecessorTeaching.surfaces = [...remB.predecessorTeaching.surfaces].reverse()
    const frozenA = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: remA,
      catalogueGate: makeCatalogueGate(),
    }))
    const frozenB = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: remB,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(frozenA.ok && frozenB.ok).toBe(true)
    if (frozenA.ok && frozenB.ok) {
      expect(frozenA.frozen.remediationComparisonDigest).toBe(frozenB.frozen.remediationComparisonDigest)
      expect(frozenA.frozen.verifierRequestDigest).toBe(frozenB.frozen.verifierRequestDigest)
    }

    // Missing predecessor surface for one of the declared changed teaching roles -> rejected!
    const missingPredTeachingRole = makeRemediationContext()
    missingPredTeachingRole.predecessorTeaching.surfaces = missingPredTeachingRole.predecessorTeaching.surfaces
      .filter(s => s.role !== 'worked_example_body')
    const missingPredResult = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: missingPredTeachingRole,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(missingPredResult.ok).toBe(false)
    if (!missingPredResult.ok) expect(missingPredResult.failureReason).toBe('remediation_change_unverified')

    // Blank predecessor surface canonicalText -> rejected!
    const blankPred = makeRemediationContext()
    blankPred.predecessorTeaching.surfaces[0]!.canonicalText = '   '
    blankPred.predecessorTeaching.surfaces[0]!.canonicalTextDigest = sha256LearnDigest('   ')
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: blankPred,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    // Invalid failedCriterionKeys (> 8 or invalid chars), empty scorerVersion, and oversize causal excerpts -> rejected!
    const badKeys = makeRemediationContext()
    badKeys.failedCriterionKeys = ['INVALID KEY WITH SPACES']
    const badKeysRes = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: badKeys,
      catalogueGate: makeCatalogueGate(),
    }))
    expect(badKeysRes.ok).toBe(false)
    if (!badKeysRes.ok) expect(badKeysRes.failureReason).toBe('remediation_context_unavailable')

    const tooManyKeys = makeRemediationContext()
    tooManyKeys.failedCriterionKeys = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9']
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: tooManyKeys,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    const emptyScorer = makeRemediationContext()
    emptyScorer.scorerVersion = '   '
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: emptyScorer,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    const oversizeCausalAnswer = makeRemediationContext()
    oversizeCausalAnswer.causalAnswerExcerpt = { text: 'a'.repeat(769), sourceDigest: sha256LearnDigest('a') }
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: oversizeCausalAnswer,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    const oversizeCausalPrompt = makeRemediationContext()
    oversizeCausalPrompt.causalPromptExcerpt = { text: 'p'.repeat(513), sourceDigest: sha256LearnDigest('p') }
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: oversizeCausalPrompt,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    // Invalid causal sourceDigest and unregistered predecessor role -> rejected!
    const badCausalDigest = makeRemediationContext()
    badCausalDigest.causalAnswerExcerpt = { text: 'valid length', sourceDigest: 'not-a-sha256-digest' }
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: badCausalDigest,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    const unregisteredPredRole = makeRemediationContext()
    unregisteredPredRole.predecessorTeaching.surfaces = [
      ...unregisteredPredRole.predecessorTeaching.surfaces,
      {
        role: 'unknown_role' as unknown as LearnV2TeachingCandidateV2['surfaces'][number]['role'],
        canonicalText: 'Unregistered predecessor surface.',
        canonicalTextDigest: sha256LearnDigest('Unregistered predecessor surface.'),
        caseAlias: null,
      },
    ]
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: unregisteredPredRole,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    // Stage B P2/P3 regressions: locked ZDR/deny-data-collection, Object.hasOwn alias lookup, trimmed generatorResponseId,
    // normalizedPrompt hygiene & explicit non-passing semanticSeparationDecision with 0 reserved cases, and unique errorTags/criterionKeys!
    const verifierDisableZdr = buildFrozenPublicationVerificationRequest({
      ...baseT0VerificationInput(),
      requireZeroDataRetention: false as unknown as true,
    })
    expect(verifierDisableZdr.ok).toBe(false)
    if (!verifierDisableZdr.ok) expect(verifierDisableZdr.failureReason).toBe('candidate_invalid')

    const protoAliasRetrieval = await executePublicationVerification({
      ...baseT0VerificationInput(),
      provider: createDeterministicVerifierAdapter({
        mutateEnvelope(envelope) {
          ;(envelope.retrievalTargetVerdict as Record<string, unknown>).targetObjectiveAlias = 'toString'
        },
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(protoAliasRetrieval.ok).toBe(false)
    if (!protoAliasRetrieval.ok) expect(protoAliasRetrieval.failureReason).toBe('retrieval_evidence_unavailable')

    const protoAliasRemediation = await executePublicationVerification({
      ...baseT0VerificationInput({
        candidate: remCandidate,
        retrievalTarget: null,
        remediation: makeRemediationContext(),
        catalogueGate: makeCatalogueGate(),
      }),
      provider: createDeterministicVerifierAdapter({
        mutateEnvelope(envelope) {
          ;(envelope.remediationChangeVerdict as Record<string, unknown>).basisAlias = 'constructor'
        },
      }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(protoAliasRemediation.ok).toBe(false)
    if (!protoAliasRemediation.ok) expect(protoAliasRemediation.failureReason).toBe('remediation_change_unverified')

    const paddedSelfVerdict = await executePublicationVerification({
      ...baseT0VerificationInput({
        generatorExecutionPin: {
          generatorResponseId: '  verif_resp_deterministic_01  ',
          generatorObservedModel: 'openrouter/anthropic/claude-generator-observed',
          generatorRequestDigest: sha256LearnDigest('gen-req-padded'),
        },
      }),
      provider: createDeterministicVerifierAdapter({ responseId: 'verif_resp_deterministic_01' }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(paddedSelfVerdict.ok).toBe(false)
    if (!paddedSelfVerdict.ok) expect(paddedSelfVerdict.failureReason).toBe('prose_coverage_unverified')

    // Explicit non-passing semanticSeparationDecision fails closed even when reservedCases is empty!
    const nonPassingNoReserved = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: makeRemediationContext(),
      catalogueGate: makeCatalogueGate({
        existingCases: [],
        semanticSeparationDecision: { decision: 'reject', coverage: 'complete' },
      }),
    }))
    expect(nonPassingNoReserved.ok).toBe(false)
    if (!nonPassingNoReserved.ok) expect(nonPassingNoReserved.failureReason).toBe('remediation_change_unverified')

    // Whitespace-only normalizedPrompt does not falsely match unrelated prose; unnormalized uppercase prompt DOES match!
    const whitespacePromptOk = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: makeRemediationContext(),
      catalogueGate: makeCatalogueGate({
        existingCases: [
          {
            caseId: 'case_whitespace',
            usageClass: 'measurement_reserved',
            reservedAt: 1_799_000_000_000,
            scenarioFingerprint: computeCanonicalCaseScenarioFingerprint('completely unrelated scenario'),
            normalizedPrompt: '   ',
          },
        ],
      }),
    }))
    expect(whitespacePromptOk.ok).toBe(true)

    const remWorkedText = remCandidate.surfaces.find(s => s.role === 'worked_example_body')!.canonicalText
    const unnormalizedCollision = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: makeRemediationContext(),
      catalogueGate: makeCatalogueGate({
        existingCases: [
          {
            caseId: 'case_upper',
            usageClass: 'measurement_reserved',
            reservedAt: 1_799_000_000_000,
            scenarioFingerprint: computeCanonicalCaseScenarioFingerprint('different fp'),
            normalizedPrompt: `  ${remWorkedText.toUpperCase()}  `,
          },
        ],
      }),
    }))
    expect(unnormalizedCollision.ok).toBe(false)
    if (!unnormalizedCollision.ok) expect(unnormalizedCollision.failureReason).toBe('remediation_change_unverified')

    // Duplicate errorTags and duplicate failedCriterionKeys -> rejected!
    const dupErrorTags = makeRemediationContext()
    dupErrorTags.errorTags = ['calculation_or_unit_error', 'calculation_or_unit_error']
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: dupErrorTags,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)

    const dupCriterionKeys = makeRemediationContext()
    dupCriterionKeys.failedCriterionKeys = ['application', 'application']
    expect(buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      candidate: remCandidate,
      retrievalTarget: null,
      remediation: dupCriterionKeys,
      catalogueGate: makeCatalogueGate(),
    })).ok).toBe(false)
  })

  test('routed R4 verifier accepts exact/approved alias observedModel and fails closed on unexpected model substitution (#829)', async () => {
    const r4Route = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: '',
      enabled: true,
      env: {},
    })
    expect(r4Route.mode).toBe('open_weight_default')
    expect(r4Route.model).toBe('mistralai/mistral-small-2603')

    // 1. Exact match passes
    const exactOutcome = await executePublicationVerification({
      ...baseT0VerificationInput({
        requestedModel: r4Route.model,
        modelRoute: r4Route,
      }),
      provider: createDeterministicVerifierAdapter({ observedModel: 'mistralai/mistral-small-2603' }).provider,
      now: () => 1_800_000_010_000,
    })
    expect(exactOutcome.ok).toBe(true)

    // 2. Approved dated snapshot & vendor-stripped alias pass while preserving requestedModel separately
    for (const validObserved of [
      'mistralai/mistral-small-2603-20260317',
      'mistral-small-2603',
      'openrouter/mistralai/mistral-small-2603',
    ]) {
      const aliasOutcome = await executePublicationVerification({
        ...baseT0VerificationInput({
          requestedModel: r4Route.model,
          modelRoute: r4Route,
        }),
        provider: createDeterministicVerifierAdapter({ observedModel: validObserved }).provider,
        now: () => 1_800_000_010_000,
      })
      expect(aliasOutcome.ok, `expected valid alias ${validObserved} to pass`).toBe(true)
      if (aliasOutcome.ok) {
        expect(aliasOutcome.requestedExecution.requestedModel).toBe('mistralai/mistral-small-2603')
        expect(aliasOutcome.observedExecution.observedModel).toBe(validObserved)
      }
    }

    // 3. Unexpected model substitution & impossible calendar dates fail closed with prose_coverage_unverified
    for (const substitutedObserved of [
      'openai/gpt-4o-mini',
      'qwen/qwen3-32b',
      'mistralai/mistral-small-2603-mini',
      'spoofed/mistral-small-2603',
      'mistralai/mistral-small-2603-2026-02-30',
      'mistralai/mistral-small-2603-2026-99-00',
    ]) {
      const blockedOutcome = await executePublicationVerification({
        ...baseT0VerificationInput({
          requestedModel: r4Route.model,
          modelRoute: r4Route,
        }),
        provider: createDeterministicVerifierAdapter({ observedModel: substitutedObserved }).provider,
        now: () => 1_800_000_010_000,
      })
      expect(blockedOutcome.ok, `expected substituted model ${substitutedObserved} to fail closed`).toBe(false)
      if (!blockedOutcome.ok) {
        expect(blockedOutcome.failureReason).toBe('prose_coverage_unverified')
      }
    }

    // 4. Explicit enforceObservedModelIdentity=true rejects model substitution even when frozen request mode is legacy_passthrough (#836 R1)
    const legacyFrozen = buildFrozenPublicationVerificationRequest(baseT0VerificationInput({
      requestedModel: 'openai/gpt-4o',
      modelRoute: resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: 'openai/gpt-4o', enabled: false }),
    }))
    expect(legacyFrozen.ok).toBe(true)
    if (legacyFrozen.ok) {
      const fakeResponse = await createDeterministicVerifierAdapter({ observedModel: 'openai/gpt-4o-mini' }).provider(
        legacyFrozen.frozen.generateParams,
      )
      const enforced = parseAndValidatePublicationVerificationResponse({
        frozenRequest: legacyFrozen.frozen,
        response: fakeResponse,
        verifiedAt: 1_800_000_010_000,
        enforceObservedModelIdentity: true,
      })
      expect(enforced.ok).toBe(false)
      if (!enforced.ok) {
        expect(enforced.failureReason).toBe('prose_coverage_unverified')
      }
    }
  })
})
