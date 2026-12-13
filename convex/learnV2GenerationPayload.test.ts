import { describe, expect, test } from 'vitest'
import { serializeCompletionRequest } from '../server/utils/ai-gateway'
import { LEARN_RICH_CONTENT_VERSION } from '../shared/learn-rich-content'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from '../shared/learn-v2-scheduling'
import {
  LEARN_V2_GENERATOR_VERSION_V2,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  normalizeAndValidateHeldOutApplicationOutput,
} from '../shared/learn-v2-session-content'
import {
  LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  LEARN_V2_GENERATION_RECONCILIATION_VERSION,
  buildLearnerBrief,
  sha256LearnDigest,
  type LearnGenerationProviderPayload,
} from '../shared/learn-v2-learner-brief'
import { FIXTURE_IDS } from '../tests/fixtures/learn-v2-teaching-contracts'
import {
  LEARN_V2_GENERATOR_PROMPT_VERSION,
  LEARN_V2_GENERATOR_SCHEMA_VERSION,
  LEARN_V2_GENERATOR_STATIC_SYSTEM_PROMPT,
  LEARN_V2_PROVIDER_DISPATCH_LIMITS,
  buildFrozenGenerationRequest,
  buildRequestedProviderExecution,
  classifyProviderDispatchFailure,
  extractObservedProviderExecution,
  findLeakedInternalIds,
  hasProtectedGenerationPayloadContent,
  resolveEffectiveRequestByteLimit,
  verifyProviderCallbackFence,
  type LearnTeachingOnlyGenerationPayload,
} from './lib/learnV2GenerationPayload'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './lib/learnV2TeachingEpochRegistry'

function buildSampleBrief(options: { withRetrieval?: boolean } = {}) {
  const built = buildLearnerBrief({
    asOfUtcMs: 1_800_000_000_000,
    purpose: 'first_lesson',
    followUpReason: 'initial_sequence',
    workload: {
      treatment: 'standard',
      effectiveScheduledMinutes: 25,
      calibrationProof: {
        status: 'none',
        policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
        reasonCode: 'standard_workload',
      },
    },
    goal: {
      desiredOutcome: 'Compute final velocities in isolated collisions.',
      voidTitle: 'Classical Mechanics',
      mode: 'apply',
      desiredDepth: 'working',
      primaryObjective: {
        objectiveId: FIXTURE_IDS.primaryObjectiveId,
        title: 'Apply conservation of momentum',
        capability: 'Compute shared velocity in one-dimensional isolated collisions.',
        depth: 'working',
      },
      originatingThread: null,
    },
    prerequisites: [],
    observations: [],
    retrievalTarget: options.withRetrieval
      ? {
          status: 'selected',
          selectionMode: 'explicit_link',
          objectiveId: FIXTURE_IDS.retrievalObjectiveId,
          title: 'Impulse and Momentum Change',
          capability: 'Relate net force duration to momentum change.',
          depth: 'foundational',
          priorDeliveryExposureId: FIXTURE_IDS.priorExposureId,
          priorDeliveredAt: 1_799_000_000_000,
          sourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
        }
      : { status: 'not_applicable_no_prior_teaching' },
    allSourceSnapshotIds: options.withRetrieval
      ? [FIXTURE_IDS.primarySourceId, FIXTURE_IDS.retrievalSourceId]
      : [FIXTURE_IDS.primarySourceId],
  })
  if (!built.ok) throw new Error(built.message)
  return built
}

function makeT0Payload(options: { withRetrieval?: boolean, excerptText?: string } = {}): {
  payload: LearnGenerationProviderPayload
  sourceAliases: Record<string, string>
  objectiveAliases: Record<string, string>
} {
  const built = buildSampleBrief({ withRetrieval: options.withRetrieval })
  const primaryAlias = built.sourceAliases[FIXTURE_IDS.primarySourceId]!
  const primaryExcerpt = options.excerptText ?? 'Total linear momentum remains constant in a closed system with zero net external force.'
  const retrievalSources = options.withRetrieval
    ? [{
        alias: built.sourceAliases[FIXTURE_IDS.retrievalSourceId]!,
        excerpt: 'Impulse equals net force multiplied by contact duration and equals the change in momentum.',
        excerptDigest: sha256LearnDigest('Impulse equals net force multiplied by contact duration and equals the change in momentum.'),
      }]
    : []

  return {
    payload: {
      policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      purpose: 'first_lesson',
      workload: 'standard',
      brief: built.brief,
      primarySources: [
        {
          alias: primaryAlias,
          excerpt: primaryExcerpt,
          excerptDigest: sha256LearnDigest(primaryExcerpt),
        },
      ],
      retrievalSources,
      assessmentContract: {
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: 'Compute the final velocity and justify momentum conservation.',
        passingScorePercent: 80,
        criteriaKeys: ['invariant', 'application'],
      },
    },
    sourceAliases: built.sourceAliases,
    objectiveAliases: built.objectiveAliases,
  }
}

describe('Phase D9 learnV2GenerationPayload: policy, freezing, wire bounds, lower-tier contract, and reconciliation', () => {
  test('preserves Phase D default-off admission controls and empty approved epoch registry', () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      phaseEAdmission: false,
    })
  })

  test('freezes T0 generation request with static system prompt, wire byte verification, and separate requested/observed identity', () => {
    const { payload } = makeT0Payload({ withRetrieval: true })
    const result = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
      forbiddenRawIds: [
        'user_token_owner_01',
        FIXTURE_IDS.primaryObjectiveId,
        FIXTURE_IDS.retrievalObjectiveId,
        FIXTURE_IDS.primarySourceId,
        FIXTURE_IDS.retrievalSourceId,
      ],
      commandIntentDigest: sha256LearnDigest('command-intent-1'),
      executionInputDigest: sha256LearnDigest('execution-input-1'),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.frozen.policyVersion).toBe(LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION)
    expect(result.frozen.promptVersion).toBe(LEARN_V2_GENERATOR_PROMPT_VERSION)
    expect(result.frozen.schemaVersion).toBe(LEARN_V2_GENERATOR_SCHEMA_VERSION)
    expect(result.frozen.phaseGActivated).toBe(false)
    expect(result.frozen.teachingAvailability).toBe('t0_backed')
    expect(result.frozen.assessmentEligibility).toBe('eligible_t0')
    expect(result.frozen.wireRequestBytes).toBeLessThanOrEqual(LEARN_V2_PROVIDER_DISPATCH_LIMITS.maxGenerationRequestBytes)
    expect(result.frozen.requestedExecution).toMatchObject({
      role: 'generator',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      temperature: 0,
      maxAttempts: 1,
      allowProviderFallbacks: false,
      collectLogPayload: false,
      skipGatewayCache: true,
    })

    // System prompt is static and NEVER interpolates untrusted learner/source prose.
    expect(result.frozen.generateParams.messages[0]).toEqual({
      role: 'system',
      content: LEARN_V2_GENERATOR_STATIC_SYSTEM_PROMPT,
    })
    expect(result.frozen.generateParams.messages[0]!.content).not.toContain('Compute final velocities')
    expect(result.frozen.generateParams.messages[0]!.content).not.toContain('Total linear momentum')

    // Observed execution identity is captured separately from requested configuration.
    const observed = extractObservedProviderExecution('generator', {
      id: 'gen_resp_observed_01',
      model: 'openrouter/anthropic/claude-generator-observed-202611',
      choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 420, completion_tokens: 310, total_tokens: 730 },
    }, 1_800_000_005_000)
    expect(observed.ok).toBe(true)
    if (!observed.ok) return
    expect(observed.observed.role).toBe('generator')
    expect(observed.observed.responseId).toBe('gen_resp_observed_01')
    expect(observed.observed.observedModel).toBe('openrouter/anthropic/claude-generator-observed-202611')
    expect(observed.observed.observedModel).not.toBe(result.frozen.requestedExecution.requestedModel)
  })

  test('blocks oversized generation wire requests against 48,000-byte or tighter provider limits without truncation', () => {
    const { payload } = makeT0Payload({ excerptText: 'A'.repeat(3_500) })
    const tighterCap = 2_000
    const blocked = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      providerMaxRequestBytes: tighterCap,
      payload,
    })
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.failureReason).toBe('generation_input_too_large')
  })

  test('blocks protected content and leaked internal database IDs in generation payloads', () => {
    const { payload } = makeT0Payload({
      excerptText: 'Contact alice.secret@example.com or open /etc/passwd for answers.',
    })
    const protectedBlocked = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
    })
    expect(protectedBlocked.ok).toBe(false)
    if (!protectedBlocked.ok) {
      expect(protectedBlocked.failureReason).toBe('protected_payload_blocked')
    }

    const leakedIdPayload = makeT0Payload({
      excerptText: `Momentum note referencing raw id ${FIXTURE_IDS.primaryObjectiveId} verbatim.`,
    }).payload
    const leakBlocked = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload: leakedIdPayload,
      forbiddenRawIds: [FIXTURE_IDS.primaryObjectiveId],
    })
    expect(leakBlocked.ok).toBe(false)
    if (!leakBlocked.ok) {
      expect(leakBlocked.failureReason).toBe('protected_payload_blocked')
    }

    expect(hasProtectedGenerationPayloadContent('safe text')).toBe(false)
    expect(hasProtectedGenerationPayloadContent('bidi \u202E override')).toBe(true)
    expect(hasProtectedGenerationPayloadContent('lone \uD800 surrogate')).toBe(true)
    expect(findLeakedInternalIds('{"obj":"obj_01"}', ['obj_primary_01', 'obj_01'], new Set(['obj_01']))).toEqual([])
    expect(resolveEffectiveRequestByteLimit(48_000, 24_000)).toBe(24_000)
    expect(resolveEffectiveRequestByteLimit(48_000, 96_000)).toBe(48_000)
    expect(resolveEffectiveRequestByteLimit(48_000, 0)).toBeNull()
  })

  test('supports declared lower-tier teaching-only generation payload without activating Phase G or fabricating T0 supports', () => {
    const built = buildSampleBrief({ withRetrieval: false })
    const teachingOnlyPayload: LearnTeachingOnlyGenerationPayload = {
      policyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      teachingAvailability: 'teaching_only_t1_t2',
      assessmentEligibility: 'ineligible_no_t0',
      purpose: 'first_lesson',
      workload: 'standard',
      brief: built.brief,
      primarySources: [],
      retrievalSources: [],
      fetchedT1Sources: [
        {
          alias: 't1_01',
          fetchedRevision: 2,
          canonicalLocator: 'https://physics.example.org/momentum-notes',
          contentDigest: sha256LearnDigest('fetched-t1-notes'),
          attributionLabel: 'Open Physics Notes (fetched, not user-accepted)',
          contentKind: 'fetched_publisher_content',
          excerpt: 'Open Physics Notes defines momentum as mass times velocity.',
        },
      ],
      assessmentContract: null,
    }

    // Denied by default unless allowTeachingOnlyLowerTiers is explicitly declared.
    const denied = buildFrozenGenerationRequest({
      teachingAvailability: 'teaching_only_t1_t2',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload: teachingOnlyPayload,
    })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.failureReason).toBe('tier_policy_failed')

    // Allowed when explicitly declared; assessmentEligibility stays ineligible_no_t0 and phaseGActivated stays false.
    const allowed = buildFrozenGenerationRequest({
      teachingAvailability: 'teaching_only_t1_t2',
      allowTeachingOnlyLowerTiers: true,
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload: teachingOnlyPayload,
    })
    expect(allowed.ok).toBe(true)
    if (!allowed.ok) return
    expect(allowed.frozen.teachingAvailability).toBe('teaching_only_t1_t2')
    expect(allowed.frozen.assessmentEligibility).toBe('ineligible_no_t0')
    expect(allowed.frozen.phaseGActivated).toBe(false)
  })

  test('classifies ambiguous post-dispatch outcomes for reconciliation, blocks legacy shortcuts, and fences late callbacks', () => {
    const requested = buildRequestedProviderExecution({
      role: 'verifier',
      requestedModel: 'openrouter/anthropic/claude-verifier-pinned',
      promptVersion: 'learn-v2.publication-verifier-prompt.v1',
      schemaVersion: 'learn-v2.publication-verifier-schema.v1',
      payloadPolicyVersion: 'learn-v2.verifier-minimized-payload.v1',
      maxRequestBytes: 48_000,
    })
    expect(requested.ok).toBe(true)
    if (!requested.ok) return

    const requestDigest = sha256LearnDigest('frozen-verifier-request')
    const candidateDigest = sha256LearnDigest('frozen-candidate')
    const surfaceDigest = sha256LearnDigest('frozen-surfaces')

    // Post-dispatch timeout -> reconciliation_required / blocked
    const timeoutError = Object.assign(new Error('Provider timed out'), { aiGatewayFailureKind: 'outcome_unknown' })
    const ambiguous = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: timeoutError,
      frozenRequestDigest: requestDigest,
      candidateDigest,
      surfaceManifestDigest: surfaceDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 1,
    })
    expect(ambiguous.reconciliationVersion).toBe(LEARN_V2_GENERATION_RECONCILIATION_VERSION)
    expect(ambiguous.reconciliationState).toBe('required')
    expect(ambiguous.sessionStatus).toBe('blocked')
    expect(ambiguous.failureReason).toBe('reconciliation_required')
    expect(ambiguous.reconciliationPolicy.action).toBe('block_reconciliation_required')
    expect(ambiguous.preservedRequestDigest).toBe(requestDigest)
    expect(ambiguous.preservedCandidateDigest).toBe(candidateDigest)

    // Pre-dispatch definitive error -> retry_same_frozen_input when attempts < 2
    const notDispatchedError = Object.assign(new Error('Missing config'), { aiGatewayFailureKind: 'not_dispatched' })
    const preDispatch = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: notDispatchedError,
      frozenRequestDigest: requestDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 1,
    })
    expect(preDispatch.stage).toBe('pre_dispatch')
    expect(preDispatch.reconciliationState).toBe('not_required')
    expect(preDispatch.reconciliationPolicy.action).toBe('retry_same_frozen_input')

    // Legacy shortcut without reconciliationRecordDigest -> forbidden
    const shortcut = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: timeoutError,
      frozenRequestDigest: requestDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 1,
      requestedShortcutReason: 'provider_outcome_reviewed_no_candidate',
      reconciliationRecordDigest: null,
    })
    expect(shortcut.reconciliationPolicy).toEqual({
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'block_terminal',
      reasonCode: 'shortcut_forbidden',
    })

    // Exhausted budget cannot be reset by a new idempotency key
    const exhaustedNewKey = classifyProviderDispatchFailure({
      stage: 'pre_dispatch',
      error: notDispatchedError,
      frozenRequestDigest: requestDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 2,
      requestedNewIdempotencyKey: true,
    })
    expect(exhaustedNewKey.reconciliationPolicy).toEqual({
      version: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      action: 'block_terminal',
      reasonCode: 'key_cannot_reset_budget',
    })

    // Callback fencing catches stale revision, lease mismatch, expired lease, and digest drift
    const baseFence = {
      expectedJobRevision: 3,
      observedJobRevision: 3,
      expectedLeaseToken: 'lease_abc',
      observedLeaseToken: 'lease_abc',
      expectedRequestDigest: requestDigest,
      observedRequestDigest: requestDigest,
      expectedCandidateDigest: candidateDigest,
      observedCandidateDigest: candidateDigest,
      leaseExpiresAt: 2_000_000,
      now: 1_900_000,
    }
    expect(verifyProviderCallbackFence(baseFence)).toEqual({ fenced: false })
    expect(verifyProviderCallbackFence({ ...baseFence, observedJobRevision: 2 })).toEqual({ fenced: true, reasonCode: 'stale_revision' })
    expect(verifyProviderCallbackFence({ ...baseFence, observedLeaseToken: 'lease_old' })).toEqual({ fenced: true, reasonCode: 'lease_mismatch' })
    expect(verifyProviderCallbackFence({ ...baseFence, now: 2_000_000 })).toEqual({ fenced: true, reasonCode: 'lease_expired' })
    expect(verifyProviderCallbackFence({ ...baseFence, observedRequestDigest: sha256LearnDigest('other') })).toEqual({ fenced: true, reasonCode: 'request_digest_mismatch' })
    expect(verifyProviderCallbackFence({ ...baseFence, observedCandidateDigest: sha256LearnDigest('other-cand') })).toEqual({ fenced: true, reasonCode: 'candidate_digest_mismatch' })

    // Finding 8: NaN/Infinity timestamps and empty request digests fail closed
    expect(verifyProviderCallbackFence({ ...baseFence, leaseExpiresAt: Number.NaN })).toEqual({ fenced: true, reasonCode: 'lease_expired' })
    expect(verifyProviderCallbackFence({ ...baseFence, now: Number.NaN })).toEqual({ fenced: true, reasonCode: 'lease_expired' })
    expect(verifyProviderCallbackFence({ ...baseFence, leaseExpiresAt: Number.POSITIVE_INFINITY })).toEqual({ fenced: true, reasonCode: 'lease_expired' })
    expect(verifyProviderCallbackFence({ ...baseFence, expectedRequestDigest: '', observedRequestDigest: '' })).toEqual({ fenced: true, reasonCode: 'request_digest_mismatch' })

    // Finding 4: post-dispatch invalid_response -> unknown_outcome + reconciliation_required / blocked
    const invalidRespError = Object.assign(new Error('Malformed JSON body'), { aiGatewayFailureKind: 'invalid_response' })
    const postDispatchInvalid = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: invalidRespError,
      frozenRequestDigest: requestDigest,
      candidateDigest,
      surfaceManifestDigest: surfaceDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 1,
    })
    expect(postDispatchInvalid.gatewayFailureKind).toBe('invalid_response')
    expect(postDispatchInvalid.outcome).toBe('unknown_outcome')
    expect(postDispatchInvalid.reconciliationState).toBe('required')
    expect(postDispatchInvalid.sessionStatus).toBe('blocked')
    expect(postDispatchInvalid.failureReason).toBe('reconciliation_required')
    expect(postDispatchInvalid.reconciliationPolicy.action).toBe('block_reconciliation_required')

    // Finding 4: post-dispatch definitive_failure when policy demands reconciliation aligns state cleanly (no contradiction)
    const definitivePostDispatchError = Object.assign(new Error('HTTP 400 upstream'), { aiGatewayFailureKind: 'definitive_failure' })
    const postDispatchDefinitive = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: definitivePostDispatchError,
      frozenRequestDigest: requestDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 1,
    })
    expect(postDispatchDefinitive.reconciliationPolicy.action).toBe('block_reconciliation_required')
    expect(postDispatchDefinitive.reconciliationState).toBe('required')
    expect(postDispatchDefinitive.sessionStatus).toBe('blocked')
    expect(postDispatchDefinitive.failureReason).toBe('reconciliation_required')

    // Exhausted post-dispatch definitive_failure hits block_terminal cleanly without claiming reconciliation_required
    const postDispatchExhausted = classifyProviderDispatchFailure({
      stage: 'verifier_dispatched',
      error: definitivePostDispatchError,
      frozenRequestDigest: requestDigest,
      requestedExecution: requested.execution,
      attemptsUsed: 2,
    })
    expect(postDispatchExhausted.reconciliationPolicy.action).toBe('block_terminal')
    expect(postDispatchExhausted.reconciliationState).toBe('not_required')
    expect(postDispatchExhausted.sessionStatus).toBe('generation_failed')
    expect(postDispatchExhausted.failureReason).toBe('prose_coverage_unverified')
  })

  test('Finding 1 regression: wire payload always emits response_format and strict ZDR/no-fallback/deny-data-collection provider flags with or without jsonSchema', () => {
    const { payload } = makeT0Payload({ withRetrieval: false })

    // Without jsonSchema -> jsonMode fallback emits json_object + strict provider policy
    const withoutSchema = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
    })
    expect(withoutSchema.ok).toBe(true)
    if (!withoutSchema.ok) return
    const wireWithoutSchema = JSON.parse(serializeCompletionRequest(withoutSchema.frozen.generateParams)) as {
      response_format: { type: string }
      provider: Record<string, unknown>
    }
    expect(wireWithoutSchema.response_format).toEqual({ type: 'json_object' })
    expect(wireWithoutSchema.provider).toEqual({
      require_parameters: true,
      allow_fallbacks: false,
      zdr: true,
      data_collection: 'deny',
    })

    // With jsonSchema -> json_schema + strict provider policy
    const withSchema = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
      jsonSchema: {
        name: 'learn_v2_session_content_v2',
        strict: true,
        schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
      },
    })
    expect(withSchema.ok).toBe(true)
    if (!withSchema.ok) return
    const wireWithSchema = JSON.parse(serializeCompletionRequest(withSchema.frozen.generateParams)) as {
      response_format: { type: string, json_schema?: { name: string } }
      provider: Record<string, unknown>
    }
    expect(wireWithSchema.response_format.type).toBe('json_schema')
    expect(wireWithSchema.response_format.json_schema?.name).toBe('learn_v2_session_content_v2')
    expect(wireWithSchema.provider).toEqual({
      require_parameters: true,
      allow_fallbacks: false,
      zdr: true,
      data_collection: 'deny',
    })

    // Stage B P2 regression: callers cannot disable requireZeroDataRetention or denyProviderDataCollection
    const disableZdr = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
      requireZeroDataRetention: false as unknown as true,
    })
    expect(disableZdr.ok).toBe(false)
    if (!disableZdr.ok) expect(disableZdr.failureReason).toBe('candidate_invalid')

    const disableDenyCollection = buildFrozenGenerationRequest({
      teachingAvailability: 't0_backed',
      requestedModel: 'openrouter/anthropic/claude-generator-pinned',
      payload,
      denyProviderDataCollection: false as unknown as true,
    })
    expect(disableDenyCollection.ok).toBe(false)
    if (!disableDenyCollection.ok) expect(disableDenyCollection.failureReason).toBe('candidate_invalid')
  })

  test('F8 wire-parser alignment: held-out application strict parser rejects matching provider-supplied generatorVersion and canonicalTextDigest to match JSON schema', () => {
    const promptText = 'A 4 kg glider at 3 m/s couples with a 2 kg glider at rest. Compute the final velocity.'
    const baseOutput = {
      version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      purpose: 'first_lesson',
      primaryObjectiveId: 'obj_01',
      surface: {
        surfaceId: 'provider_app',
        role: 'independent_application_prompt',
        path: 'surfaces.independent_application_prompt',
        targetObjectiveId: 'obj_01',
        evidenceGroup: 'primary',
        caseRole: 'independent_application_b',
        caseAlias: 'case_b',
        releaseBoundary: 'after_practice_response',
        provenanceTier: 'T0_accepted_evidence',
        provenanceLabel: 'source_checked',
        t1Attribution: null,
        body: {
          version: LEARN_RICH_CONTENT_VERSION,
          segments: [{ kind: 'markdown', source: promptText, claimOrders: [0] }],
        },
        canonicalText: promptText,
        ranges: [{ startCodeUnit: 0, endCodeUnit: promptText.length, kind: 'assertion', claimOrders: [0] }],
        claimOrders: [0],
        comparisonGuide: null,
        fadedPractice: null,
      },
      claims: [{
        order: 0,
        claim: 'Total linear momentum is conserved in isolated collisions.',
        provenanceTier: 'T0_accepted_evidence',
        evidenceGroup: 'primary',
        targetObjectiveId: 'obj_01',
        supportSourceSnapshotIds: ['src_01'],
        t1Attribution: null,
      }],
    }
    const ctx = {
      primaryObjectiveId: 'obj-1',
      sourceAliases: new Map([['src_01', 'snap-1']]),
      objectiveAliases: new Map([['obj_01', 'obj-1']]),
      acceptedPrimarySourceSnapshotIds: ['snap-1'],
      expectedPurpose: 'first_lesson' as const,
    }
    expect(() => normalizeAndValidateHeldOutApplicationOutput(baseOutput, ctx)).not.toThrow()
    expect(() => normalizeAndValidateHeldOutApplicationOutput({
      ...baseOutput,
      generatorVersion: LEARN_V2_GENERATOR_VERSION_V2,
    }, ctx)).toThrow('protected_payload_blocked')
    expect(() => normalizeAndValidateHeldOutApplicationOutput({
      ...baseOutput,
      surface: {
        ...baseOutput.surface,
        canonicalTextDigest: sha256LearnDigest(promptText),
      },
    }, ctx)).toThrow('protected_payload_blocked')
  })
})
