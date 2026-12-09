import { describe, expect, test, vi } from 'vitest'
import {
  OPEN_WEIGHT_R5_SCORER_EPOCH,
  OPEN_WEIGHT_R5_SCORER_VERSION,
  OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2,
  OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_VERSION,
  buildOpenWeightMasteryCascadeRequests,
  buildOpenWeightMasteryScoringRequest,
  createOpenWeightR5SealedScorerService,
  evaluateEssentialMasteryPass,
  evaluateOpenWeightMasteryCascade,
  executeOpenWeightMasteryScoringCascade,
  isOpenWeightR5ScorerEnabled,
  parseOpenWeightMasteryScoringResponse,
  resolveCertifiedOpenWeightR5Pair,
  sealOpenWeightR5ScorerConfiguration,
  sealOpenWeightR5ScorerConfigurationForPair,
  toEssentialCriteriaSpecs,
} from './learn-open-weight-scorer'
import type { GenerateParams } from './ai-gateway'
import type { LearnModelCostTelemetry } from './learn-model-router'
import { ADAPTIVE_MISCONCEPTION_TAGS } from '../../shared/adaptive-controlled-feedback'

describe('server/utils/learn-open-weight-scorer', () => {
  test('constrains misconceptionTags to ADAPTIVE_MISCONCEPTION_TAGS enum in v2 schema and request', () => {
    expect(OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_VERSION).toBe('learn-v2.mastery-response-schema.v2')
    expect(OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2.properties.misconceptionTags.items.enum)
      .toEqual([...ADAPTIVE_MISCONCEPTION_TAGS])

    const signal = new AbortController().signal
    const request = buildOpenWeightMasteryScoringRequest('qwen/qwen3-32b', '{"rubric":{}}', signal, {
      providerOrder: ['DeepInfra'],
      disableReasoning: true,
      maxPrice: { prompt: 0.35, completion: 0.80 },
    })

    expect(request.model).toBe('qwen/qwen3-32b')
    expect(request.denyProviderDataCollection).toBe(true)
    expect(request.requireZeroDataRetention).toBe(true)
    expect(request.captureScoringProvenance).toBe(true)
    expect(request.strictErrors).toBe(true)
    expect(request.reasoning).toEqual({ enabled: false })
    expect(request.providerOrder).toEqual(['DeepInfra'])
    expect(request.jsonSchema?.schema).toBe(OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2)
    for (const tag of ADAPTIVE_MISCONCEPTION_TAGS) {
      expect(request.messages[0]?.content).toContain(tag)
    }
  })

  test('builds distinct-family primary and guard cascade requests with independent provider pins and provenance', () => {
    const { primary, guard } = buildOpenWeightMasteryCascadeRequests(
      '{"rubric":{}}',
      new AbortController().signal,
      new AbortController().signal,
      {},
    )
    expect(primary.model).toBe('qwen/qwen3-32b')
    expect(guard.model).toBe('deepseek/deepseek-v3.2')
    expect(primary.providerOrder).toEqual(['DeepInfra'])
    expect(guard.providerOrder).toBeUndefined()
    expect(primary.captureScoringProvenance).toBe(true)
    expect(guard.captureScoringProvenance).toBe(true)
    expect(primary.strictErrors).toBe(true)
    expect(guard.strictErrors).toBe(true)
    expect(primary.requireZeroDataRetention).toBe(true)
    expect(guard.requireZeroDataRetention).toBe(true)
    expect(primary.reasoning).toEqual({ enabled: false })
    expect(guard.reasoning).toEqual({ enabled: false })

    // Env override to deepseek family must NOT collapse primary and guard onto same family
    const overridden = buildOpenWeightMasteryCascadeRequests(
      '{"rubric":{}}',
      new AbortController().signal,
      new AbortController().signal,
      { LEARN_MODEL_SLOT_R5_MASTERY_SCORER: 'deepseek/deepseek-v3.2' },
    )
    expect(overridden.primary.model).toBe('deepseek/deepseek-v3.2')
    expect(overridden.guard.model).toBe('qwen/qwen3-32b')
    expect(overridden.primary.providerOrder).toBeUndefined()
    expect(overridden.guard.providerOrder).toEqual(['DeepInfra'])

    // Emergency rollback to non-reasoning allowlisted model omits reasoning on primary while keeping distinct reasoning guard (#821)
    const rollback = buildOpenWeightMasteryCascadeRequests(
      '{"rubric":{}}',
      new AbortController().signal,
      new AbortController().signal,
      { LEARN_MODEL_SLOT_R5_MASTERY_SCORER: 'openai/gpt-4o-mini' },
    )
    expect(rollback.primary.model).toBe('openai/gpt-4o-mini')
    expect(rollback.primary.reasoning).toBeUndefined()
    expect(rollback.guard.model).toBe('deepseek/deepseek-v3.2')
    expect(rollback.guard.reasoning).toEqual({ enabled: false })
  })

  test('fails closed when a low-weight essential criterion is missed and rejects malformed rubric/awarded inputs', () => {
    const criteria = [
      { key: 'k1', weightPercent: 79, essential: true },
      { key: 'k2', weightPercent: 1, essential: true },
      { key: 'k3', weightPercent: 20, essential: false },
    ]
    const result = evaluateEssentialMasteryPass(criteria, [
      { key: 'k1', awarded: true },
      { key: 'k2', awarded: false },
      { key: 'k3', awarded: true },
    ])

    expect(result.scorePercent).toBe(99)
    expect(result.weightThresholdMet).toBe(true)
    expect(result.allEssentialCriteriaMet).toBe(false)
    expect(result.missedEssentialKeys).toEqual(['k2'])
    expect(result.passed).toBe(false)

    // Non-boolean awarded must throw rather than inflating truthy score
    expect(() => evaluateEssentialMasteryPass(criteria, [
      { key: 'k1', awarded: true },
      { key: 'k2', awarded: true },
      { key: 'k3', awarded: 'false' as unknown as boolean },
    ])).toThrow(/boolean awarded/)

    // Invalid weights / passingScorePercent must fail closed
    expect(() => evaluateEssentialMasteryPass([
      { key: 'k1', weightPercent: 120, essential: true },
      { key: 'k2', weightPercent: -20, essential: false },
    ], [
      { key: 'k1', awarded: true },
      { key: 'k2', awarded: false },
    ])).toThrow(/weightPercent/)

    expect(() => evaluateEssentialMasteryPass(criteria, [
      { key: 'k1', awarded: true },
      { key: 'k2', awarded: true },
      { key: 'k3', awarded: true },
    ], 0)).toThrow(/passingScorePercent/)
  })

  test('commits when two-family cascade agrees, fails closed on invalid verdicts/tags, and escalates on disagreements', () => {
    const criteria = [
      { key: 'k1', weightPercent: 79, essential: true },
      { key: 'k2', weightPercent: 1, essential: true },
      { key: 'k3', weightPercent: 20, essential: false },
    ]
    const agreed = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: ['missing_required_step'] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: ['missing_required_step'] },
      criteria,
    )
    expect(agreed).toEqual({
      status: 'agreed',
      passed: true,
      scorePercent: 80,
      missedEssentialKeys: [],
      misconceptionTags: ['missing_required_step'],
    })

    // Unknown or duplicate misconception tags fail closed instead of silently filtering
    const invalidTag = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: [] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: ['missing_required_step', 'invented_tag'] },
      criteria,
    )
    expect(invalidTag).toEqual({
      status: 'invalid_verdict',
      reason: 'malformed_guard_verdict',
      invalidFields: ['misconceptionTags'],
    })

    // Malformed criterion results fail closed without crashing the caller
    const malformedCriterion = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }], misconceptionTags: [] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: [] },
      criteria,
    )
    expect(malformedCriterion).toEqual({
      status: 'invalid_verdict',
      reason: 'malformed_primary_verdict',
      invalidFields: ['criterionResults'],
    })

    // Misconception tag disagreement escalates instead of silently unioning
    const tagDisagree = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: [] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: ['missing_required_step'] },
      criteria,
    )
    expect(tagDisagree).toEqual({
      status: 'escalate_tie_break',
      reason: 'misconception_disagreement',
      primaryPassed: true,
      guardPassed: true,
      disagreeingKeys: [],
    })

    const passDisagree = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: false }, { key: 'k3', awarded: true }], misconceptionTags: ['missing_required_step'] },
      criteria,
    )
    expect(passDisagree).toEqual({
      status: 'escalate_tie_break',
      reason: 'pass_disagreement',
      primaryPassed: true,
      guardPassed: false,
      disagreeingKeys: ['k2'],
    })

    const criterionDisagree = evaluateOpenWeightMasteryCascade(
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] },
      { criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }], misconceptionTags: [] },
      criteria,
    )
    expect(criterionDisagree).toEqual({
      status: 'escalate_tie_break',
      reason: 'criterion_disagreement',
      primaryPassed: true,
      guardPassed: true,
      disagreeingKeys: ['k3'],
    })
  })

  test('executes default-off reviewed R5 open-weight cascade seam with dual-family certification guard and payload-free telemetry (#821)', async () => {
    const criteria = [
      { key: 'k1', weightPercent: 79, essential: true },
      { key: 'k2', weightPercent: 1, essential: true },
      { key: 'k3', weightPercent: 20, essential: false },
    ]
    const secretPayload = JSON.stringify({
      learnerResponse: 'PRIVATE_LEARNER_CANARY_TEXT',
      evidence: [{ excerpt: 'PRIVATE_EXCERPT_CANARY_TEXT' }],
    })
    const infer = vi.fn(async (params: GenerateParams) => ({
      id: `gen-${params.model}`,
      model: params.model,
      choices: [{
        index: 0,
        message: {
          role: 'assistant' as const,
          content: JSON.stringify({
            criterionResults: [
              { key: 'k1', awarded: true },
              { key: 'k2', awarded: false },
              { key: 'k3', awarded: true },
            ],
            misconceptionTags: ['missing_required_step'],
          }),
        },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 210, completion_tokens: 45, total_tokens: 255, cost: 0.0002 },
    }))

    // Default-off: disabled when routing flag OR dual-family certification guard is missing
    expect(isOpenWeightR5ScorerEnabled({})).toBe(false)
    expect(isOpenWeightR5ScorerEnabled({ LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true' })).toBe(false)
    const disabledResult = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true' },
      infer,
    })
    expect(disabledResult).toEqual({ status: 'disabled' })
    expect(infer).not.toHaveBeenCalled()

    // Enabled ONLY when BOTH LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true AND LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED=true
    const telemetryEvents: LearnModelCostTelemetry[] = []
    const agreed = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer,
      onTelemetry: event => telemetryEvents.push(event),
    })

    expect(infer).toHaveBeenCalledTimes(2)
    expect(infer.mock.calls[0]?.[0].model).toBe('qwen/qwen3-32b')
    expect(infer.mock.calls[1]?.[0].model).toBe('deepseek/deepseek-v3.2')
    expect(infer.mock.calls[0]?.[0].jsonSchema?.schema).toBe(OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2)
    expect(infer.mock.calls[0]?.[0].strictErrors).toBe(true)
    expect(agreed.status).toBe('agreed')
    if (agreed.status !== 'agreed') throw new Error('expected agreed cascade decision')
    expect(agreed.epoch).toBe(OPEN_WEIGHT_R5_SCORER_EPOCH)
    expect(agreed.scorerVersion).toBe(OPEN_WEIGHT_R5_SCORER_VERSION)
    expect(agreed.primaryResponseId).toBe('gen-qwen/qwen3-32b')
    expect(agreed.guardResponseId).toBe('gen-deepseek/deepseek-v3.2')
    // Essential-criterion gating catches missed 1%-weight essential criterion despite 99% score
    expect(agreed.evaluation).toEqual({
      scorePercent: 99,
      weightThresholdMet: true,
      allEssentialCriteriaMet: false,
      missedEssentialKeys: ['k2'],
      passed: false,
    })
    expect(agreed.misconceptionTags).toEqual(['missing_required_step'])
    expect(telemetryEvents).toHaveLength(2)
    expect(telemetryEvents.map(event => event.requestedModel)).toEqual([
      'qwen/qwen3-32b',
      'deepseek/deepseek-v3.2',
    ])
    const serializedTelemetry = JSON.stringify(telemetryEvents)
    expect(serializedTelemetry).not.toContain('PRIVATE_LEARNER_CANARY_TEXT')
    expect(serializedTelemetry).not.toContain('PRIVATE_EXCERPT_CANARY_TEXT')

    // Disagreement escalates fail-closed instead of committing
    const disagreeInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-p',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: JSON.stringify({ criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
      .mockResolvedValueOnce({
        id: 'gen-g',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: JSON.stringify({ criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: false }, { key: 'k3', awarded: true }], misconceptionTags: ['missing_required_step'] }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    const escalated = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer: disagreeInfer,
      onTelemetry: () => {},
    })
    expect(escalated.status).toBe('escalate_tie_break')

    // Truncated (finish_reason !== 'stop') or malformed JSON fails closed as invalid_verdict
    expect(parseOpenWeightMasteryScoringResponse('{bad json')).toBeNull()
    expect(parseOpenWeightMasteryScoringResponse(JSON.stringify({ criterionResults: [], misconceptionTags: [], extra: 1 }))).toBeNull()
    const truncatedInfer = vi.fn().mockResolvedValue({
      id: 'gen-trunc',
      model: 'qwen/qwen3-32b',
      choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant' as const, content: JSON.stringify({ criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
    const invalidRes = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer: truncatedInfer,
      onTelemetry: () => {},
    })
    expect(invalidRes.status).toBe('invalid_verdict')

    // Rejects response_healing provenance fail-closed (#821)
    const healedInfer = vi.fn().mockResolvedValue({
      id: 'gen-healed',
      model: 'qwen/qwen3-32b',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: JSON.stringify({ criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      scoringProvenance: {
        version: 'learn-v2.scoring-provenance.v1' as const,
        metadataValid: true,
        requestedModel: 'qwen/qwen3-32b',
        selectedModel: 'qwen/qwen3-32b',
        servingProvider: 'DeepInfra',
        upstreamRequestId: null,
        endpoint: null,
        revision: null,
        fingerprint: null,
        strategy: 'direct',
        attemptCount: 1,
        attempts: null,
        pipelineTypes: ['response_healing'],
        finishReason: 'stop',
        nativeFinishReason: null,
        refused: false,
        errored: false,
        usage: null,
      },
    })
    const healedRes = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer: healedInfer,
      onTelemetry: () => {},
    })
    expect(healedRes.status).toBe('invalid_verdict')

    // Partial failure: primary fails not_dispatched while guard fulfills -> aborts sibling signal, emits guard telemetry, escalates to outcome_unknown (#821)
    const partialTelemetry: LearnModelCostTelemetry[] = []
    let observedGuardSignal: AbortSignal | undefined
    const partialInfer = vi.fn()
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error('Primary exceeded wire cap'), { statusCode: 413, aiGatewayFailureKind: 'not_dispatched' })
      })
      .mockImplementationOnce(async (params: GenerateParams) => {
        observedGuardSignal = params.signal
        return {
          id: 'gen-guard-billed',
          model: 'deepseek/deepseek-v3.2',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: JSON.stringify({ criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }], misconceptionTags: [] }) } }],
          usage: { prompt_tokens: 150, completion_tokens: 30, total_tokens: 180, cost: 0.00015 },
        }
      })
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer: partialInfer,
      onTelemetry: event => partialTelemetry.push(event),
    })).rejects.toMatchObject({ aiGatewayFailureKind: 'outcome_unknown' })
    expect(observedGuardSignal?.aborted).toBe(true)
    expect(partialTelemetry).toHaveLength(1)
    expect(partialTelemetry[0]?.requestedModel).toBe('deepseek/deepseek-v3.2')

    // Real generateCompletion transport via mocked global fetch proves wire schema, headers, ZDR, and metadata opt-in (#821)
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    const wirePayload = JSON.stringify({
      criterionResults: [
        { key: 'k1', awarded: true },
        { key: 'k2', awarded: true },
        { key: 'k3', awarded: false },
      ],
      misconceptionTags: [],
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const reqBody = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `wire-${reqBody.model}`,
        model: reqBody.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: wirePayload } }],
        usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220, cost: 0.0002 },
        openrouter_metadata: {
          requested: reqBody.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: reqBody.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const wireResult = await executeOpenWeightMasteryScoringCascade({
        providerPayloadJson: secretPayload,
        criteria,
        env: {
          LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
          LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        },
        onTelemetry: () => {},
      })
      expect(wireResult.status).toBe('agreed')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      for (const [, init] of fetchSpy.mock.calls) {
        const headers = init?.headers as Record<string, string>
        const body = JSON.parse(String(init?.body)) as {
          reasoning?: { enabled: boolean }
          provider?: { zdr?: boolean, data_collection?: string, allow_fallbacks?: boolean }
          response_format?: { json_schema?: { schema?: unknown } }
        }
        expect(headers['cf-aig-collect-log-payload']).toBe('false')
        expect(headers['X-OpenRouter-Metadata']).toBe('enabled')
        expect(body.reasoning).toEqual({ enabled: false })
        expect(body.provider).toMatchObject({ zdr: true, data_collection: 'deny', allow_fallbacks: false })
        expect(body.response_format?.json_schema?.schema).toEqual(OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2)
      }

      // In-flight sibling abort via real generateCompletion: primary returns 429 definitive_failure while
      // guard is suspended on init.signal -> sibling rejects with AbortError -> escalated to outcome_unknown (#821)
      fetchSpy.mockReset()
      fetchSpy.mockImplementation(async (_url, init) => {
        const reqBody = JSON.parse(String(init?.body)) as { model: string }
        if (reqBody.model === 'qwen/qwen3-32b') {
          return new Response('rate limited', { status: 429 })
        }
        return await new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal
          if (sig?.aborted) {
            reject(sig.reason)
            return
          }
          sig?.addEventListener('abort', () => reject(sig.reason), { once: true })
        })
      })
      await expect(executeOpenWeightMasteryScoringCascade({
        providerPayloadJson: secretPayload,
        criteria,
        env: {
          LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
          LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        },
        onTelemetry: () => {},
      })).rejects.toMatchObject({ aiGatewayFailureKind: 'outcome_unknown' })

      // Rejects missing openrouter_metadata / scoringProvenance on real gateway transport (#821)
      fetchSpy.mockReset()
      fetchSpy.mockImplementation(async (_url, init) => {
        const reqBody = JSON.parse(String(init?.body)) as { model: string }
        return new Response(JSON.stringify({
          id: `wire-no-meta-${reqBody.model}`,
          model: reqBody.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: wirePayload } }],
          usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 },
        }), { status: 200 })
      })
      const noMetaRes = await executeOpenWeightMasteryScoringCascade({
        providerPayloadJson: secretPayload,
        criteria,
        env: {
          LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
          LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        },
        onTelemetry: () => {},
      })
      expect(noMetaRes.status).toBe('invalid_verdict')

      // Rejects partial openrouter_metadata missing requested/strategy/attempt on real gateway transport (#821)
      fetchSpy.mockReset()
      fetchSpy.mockImplementation(async (_url, init) => {
        const reqBody = JSON.parse(String(init?.body)) as { model: string }
        return new Response(JSON.stringify({
          id: `wire-partial-meta-${reqBody.model}`,
          model: reqBody.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: wirePayload } }],
          usage: { prompt_tokens: 180, completion_tokens: 40, total_tokens: 220 },
          openrouter_metadata: {
            endpoints: { available: [{ provider: 'DeepInfra', model: reqBody.model, selected: true }] },
          },
        }), { status: 200 })
      })
      const partialMetaRes = await executeOpenWeightMasteryScoringCascade({
        providerPayloadJson: secretPayload,
        criteria,
        env: {
          LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
          LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        },
        onTelemetry: () => {},
      })
      expect(partialMetaRes.status).toBe('invalid_verdict')
    }
    finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    }

    // Rejects duplicate generation IDs, mismatched observed model / same family, and non-empty pipelineTypes (#821)
    const agreedContent = JSON.stringify({
      criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: false }],
      misconceptionTags: [],
    })
    const duplicateIdInfer = vi.fn(async (params: GenerateParams) => ({
      id: 'gen-duplicate-id',
      model: params.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: agreedContent } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }))
    const duplicateIdRes = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: duplicateIdInfer,
      onTelemetry: () => {},
    })
    expect(duplicateIdRes.status).toBe('invalid_verdict')

    const sameObservedFamilyInfer = vi.fn(async () => ({
      id: `gen-same-${Math.random()}`,
      model: 'qwen/qwen3-32b',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: agreedContent } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }))
    const sameFamilyRes = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: sameObservedFamilyInfer,
      onTelemetry: () => {},
    })
    expect(sameFamilyRes.status).toBe('invalid_verdict')

    // Pre-dispatch byte-limit and criteria validation fail closed with ZERO infer calls (#821)
    const zeroCallInfer = vi.fn()
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: JSON.stringify({ learnerResponse: 'a'.repeat(50_000) }),
      criteria,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: zeroCallInfer,
      onTelemetry: () => {},
    })).rejects.toMatchObject({ statusCode: 413, aiGatewayFailureKind: 'not_dispatched' })
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria: [{ key: 'k1', weightPercent: 50, essential: true }],
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: zeroCallInfer,
      onTelemetry: () => {},
    })).rejects.toMatchObject({ statusCode: 400, aiGatewayFailureKind: 'not_dispatched' })
    expect(zeroCallInfer).not.toHaveBeenCalled()

    // Under strictErrors:true, an untagged non-gateway bug (including null rejection) propagates directly
    const guardBug = new TypeError('Internal non-gateway guard bug')
    const bugInfer = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 400'), { statusCode: 400, aiGatewayFailureKind: 'definitive_failure' }))
      .mockRejectedValueOnce(guardBug)
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      strictErrors: true,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: bugInfer,
      onTelemetry: () => {},
    })).rejects.toBe(guardBug)

    const nullRejectInfer = vi.fn()
      .mockRejectedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'gen-guard-ok',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: agreedContent } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      strictErrors: true,
      env: { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true', LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true' },
      infer: nullRejectInfer,
      onTelemetry: () => {},
    })).rejects.toBeNull()

    // Uncertified R5 slot override disables certified cascade cleanly
    const overrideDisabled = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: secretPayload,
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        LEARN_MODEL_SLOT_R5_MASTERY_SCORER: 'openai/gpt-4o-mini',
      },
      infer: zeroCallInfer,
      onTelemetry: () => {},
    })
    expect(overrideDisabled).toEqual({ status: 'disabled' })
    expect(zeroCallInfer).not.toHaveBeenCalled()
  })

  test('resolves certified R5 pair, enforces authorizedPair, and executes bounded 3rd-family tie-breaker consensus (#826)', async () => {
    const criteria = toEssentialCriteriaSpecs({
      criteria: [
        { key: 'k1', weightPercent: 79 },
        { key: 'k2', weightPercent: 1 },
        { key: 'k3', weightPercent: 20 },
      ],
      essentialCriterionKeys: ['k1', 'k2'],
    })
    expect(criteria).toEqual([
      { key: 'k1', weightPercent: 79, essential: true },
      { key: 'k2', weightPercent: 1, essential: true },
      { key: 'k3', weightPercent: 20 },
    ])

    // Default-off and invalid tie-breaker configs fail closed
    expect(resolveCertifiedOpenWeightR5Pair({})).toBeNull()
    expect(resolveCertifiedOpenWeightR5Pair({
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
    })).toEqual({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'deepseek/deepseek-v3.2',
      tieBreakerModel: null,
    })
    expect(resolveCertifiedOpenWeightR5Pair({
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'qwen/qwen3-235b-a22b-2507',
    })).toBeNull()
    expect(resolveCertifiedOpenWeightR5Pair({
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'openai/gpt-4o-mini',
    })).toEqual({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'deepseek/deepseek-v3.2',
      tieBreakerModel: 'openai/gpt-4o-mini',
    })

    // Mismatched authorizedPair fails closed before any provider call
    const mismatchInfer = vi.fn()
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: '{}',
      criteria,
      authorizedPair: { primaryModel: 'openai/gpt-4o-mini', guardModel: 'deepseek/deepseek-v3.2' },
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      },
      infer: mismatchInfer,
    })).rejects.toMatchObject({ statusCode: 503, aiGatewayFailureKind: 'not_dispatched' })
    expect(mismatchInfer).not.toHaveBeenCalled()

    // Bounded 3rd-family tie-breaker resolves 2-of-3 consensus when primary and guard disagree
    const primaryPassJson = JSON.stringify({
      criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: true }, { key: 'k3', awarded: true }],
      misconceptionTags: [],
    })
    const guardFailJson = JSON.stringify({
      criterionResults: [{ key: 'k1', awarded: true }, { key: 'k2', awarded: false }, { key: 'k3', awarded: true }],
      misconceptionTags: ['missing_required_step'],
    })
    const tieBreakAgreeInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-p-1',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
      })
      .mockResolvedValueOnce({
        id: 'gen-g-1',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
      })
      .mockResolvedValueOnce({
        id: 'gen-tb-1',
        model: 'openai/gpt-4o-mini',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0002 },
      })
    const tieBroken = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: '{}',
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'openai/gpt-4o-mini',
      },
      infer: tieBreakAgreeInfer,
      onTelemetry: () => {},
    })
    expect(tieBreakAgreeInfer).toHaveBeenCalledTimes(3)
    expect(tieBroken.status).toBe('agreed')
    if (tieBroken.status !== 'agreed') throw new Error('expected tie-breaker consensus')
    expect(tieBroken.resolvedByTieBreaker).toBe(true)
    expect(tieBroken.tieBreakReason).toBe('pass_disagreement')
    expect(tieBroken.tieBreakerModel).toBe('openai/gpt-4o-mini')
    expect(tieBroken.tieBreakerResponseId).toBe('gen-tb-1')
    expect(tieBroken.evaluation).toMatchObject({ scorePercent: 99, allEssentialCriteriaMet: false, passed: false })
    expect(tieBroken.telemetry).toHaveLength(3)

    // 3-way split returns escalate_tie_break with tieBreakerAttempted: true (never silently guesses)
    const thirdSplitJson = JSON.stringify({
      criterionResults: [{ key: 'k1', awarded: false }, { key: 'k2', awarded: false }, { key: 'k3', awarded: false }],
      misconceptionTags: ['response_incomplete'],
    })
    const splitInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-p-2',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
      .mockResolvedValueOnce({
        id: 'gen-g-2',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
      .mockResolvedValueOnce({
        id: 'gen-tb-2',
        model: 'openai/gpt-4o-mini',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: thirdSplitJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    const splitResult = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: '{}',
      criteria,
      env: {
        LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
        LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
        LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'openai/gpt-4o-mini',
      },
      infer: splitInfer,
      onTelemetry: () => {},
    })
    expect(splitResult.status).toBe('escalate_tie_break')
    if (splitResult.status !== 'escalate_tie_break') throw new Error('expected escalate_tie_break')
    expect(splitResult.tieBreakerAttempted).toBe(true)
    expect(splitResult.tieBreakerResponseId).toBe('gen-tb-2')
  })

  test('seals R5 dual-family scorer configuration and verifies consumable / retryable sealed receipts (#826)', async () => {
    expect(await sealOpenWeightR5ScorerConfiguration({})).toBeNull()
    const env = {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
    }
    const sealed = await sealOpenWeightR5ScorerConfiguration(env)
    expect(sealed).not.toBeNull()
    expect(sealed!.binding.scorerVersion).toBe(OPEN_WEIGHT_R5_SCORER_VERSION)
    expect(sealed!.binding.requestedModel).toBe('qwen/qwen3-32b')

    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    const digestHex = `sha256:${'a'.repeat(64)}`
    const baseContext = {
      assessmentOpportunityId: 'opp-1' as never,
      submissionId: 'sub-1' as never,
      jobId: 'job-1' as never,
      dispatchOrdinal: 1,
      leaseIdentityHash: digestHex,
      dispatchedAt: now,
      responseDigest: digestHex,
      assessmentPins: {
        kind: 'session_application' as const,
        caseId: 'case-1' as never,
        promptDigest: digestHex,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricDigest: digestHex,
        supportManifestDigest: digestHex,
      },
    }
    const scoringInput = {
      rubric: {
        version: 'learn-v2.assessment.v1',
        criteria: [
          { key: 'core', description: 'Core concept', weightPercent: 79, essential: true },
          { key: 'essential_step', description: 'Essential boundary', weightPercent: 1, essential: true },
          { key: 'extra', description: 'Optional depth', weightPercent: 20, essential: false },
        ],
      },
      challenge: 'Explain the mechanism.',
      evidence: [{ alias: 'source-001', claim: 'Claim A', excerpt: 'Excerpt A' }],
      learnerResponse: 'Learner explanation',
    }

    const missedEssentialJson = JSON.stringify({
      criterionResults: [
        { key: 'core', awarded: true },
        { key: 'essential_step', awarded: false },
        { key: 'extra', awarded: true },
      ],
      misconceptionTags: ['missing_required_step'],
    })
    const agreedService = createOpenWeightR5SealedScorerService(sealed!, {
      env,
      clock: () => now + 100,
      infer: async params => ({
        id: `sealed-${params.model}`,
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: missedEssentialJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125, cost: 0.0001 },
      }),
      onTelemetry: () => {},
    })
    const prepared = await agreedService.prepare({
      saved: sealed!,
      context: baseContext,
      leaseExpiresAt: now + 60_000,
      scoringInput,
      inputAdmission: 'sealed_response',
    })
    const result = await agreedService.dispatch(prepared)
    expect(result.receipt.outcome).toBe('validated')
    expect(result.receipt.verdict?.scorePercent).toBe(99)
    expect(result.r5Provenance).toMatchObject({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'deepseek/deepseek-v3.2',
      primaryResponseId: 'sealed-qwen/qwen3-32b',
      guardResponseId: 'sealed-deepseek/deepseek-v3.2',
      allEssentialCriteriaMet: false,
      passed: false,
    })
    expect(await agreedService.isConsumable(prepared, result)).toBe(true)
    // Tampering with r5Provenance fails isConsumable fail-closed
    expect(await agreedService.isConsumable(prepared, {
      ...result,
      r5Provenance: { ...result.r5Provenance, allEssentialCriteriaMet: true, passed: true },
    } as never)).toBe(false)

    // Disagreement maps to clean retryable error receipt (NOT reconciliation_required)
    const disagreeService = createOpenWeightR5SealedScorerService(sealed!, {
      env,
      clock: () => now + 100,
      infer: async params => ({
        id: `sealed-disagree-${params.model}`,
        model: params.model,
        choices: [{
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant' as const,
            content: JSON.stringify({
              criterionResults: [
                { key: 'core', awarded: true },
                { key: 'essential_step', awarded: params.model === 'qwen/qwen3-32b' },
                { key: 'extra', awarded: true },
              ],
              misconceptionTags: [],
            }),
          },
        }],
        usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
      }),
      onTelemetry: () => {},
    })
    const preparedDisagree = await disagreeService.prepare({
      saved: sealed!,
      context: baseContext,
      leaseExpiresAt: now + 60_000,
      scoringInput,
      inputAdmission: 'sealed_response',
    })
    const disagreeResult = await disagreeService.dispatch(preparedDisagree)
    expect(disagreeResult.receipt.outcome).toBe('error')
    expect(disagreeResult.receipt.integrityResult).toBe('r5_cascade_tie_break_required')
    expect(disagreeResult.terminal.failure).toBe('definitive_failure')
  })

  test('handles tie-breaker budget exhaustion, tie-breaker outcome_unknown, untagged DOMException timeout, and sealed isConsumable tampering (R1a Findings 3 & 8)', async () => {
    const criteria = toEssentialCriteriaSpecs({
      criteria: [
        { key: 'core', weightPercent: 79, essential: true },
        { key: 'essential_step', weightPercent: 1, essential: true },
        { key: 'extra', weightPercent: 20, essential: false },
      ],
    })
    const envWithTieBreaker = {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'openai/gpt-4o-mini',
    }
    const primaryPassJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'essential_step', awarded: true }, { key: 'extra', awarded: true }],
      misconceptionTags: [],
    })
    const guardFailJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'essential_step', awarded: false }, { key: 'extra', awarded: true }],
      misconceptionTags: ['missing_required_step'],
    })

    // 1. Finding 3a: remainingTimeoutMs <= 0 skips tie-breaker dispatch (2 calls, tieBreakerAttempted: false)
    const nowSpy = vi.spyOn(Date, 'now')
    nowSpy
      .mockReturnValueOnce(1_000) // startedAtMs
      .mockReturnValueOnce(1_250) // remainingTimeoutMs check -> 200 - 250 = -50 <= 0
    const zeroBudgetInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-zb-p',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
      .mockResolvedValueOnce({
        id: 'gen-zb-g',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
    try {
      const zeroBudgetRes = await executeOpenWeightMasteryScoringCascade({
        providerPayloadJson: '{}',
        criteria,
        timeoutMs: 200,
        env: envWithTieBreaker,
        infer: zeroBudgetInfer,
        onTelemetry: () => {},
      })
      expect(zeroBudgetInfer).toHaveBeenCalledTimes(2)
      expect(zeroBudgetRes).toMatchObject({
        status: 'escalate_tie_break',
        tieBreakerAttempted: false,
        tieBreakerModel: null,
        tieBreakerResponseId: null,
      })
    }
    finally {
      nowSpy.mockRestore()
    }

    // 2. Finding 3b: tie-breaker outcome_unknown (and untagged DOMException TimeoutError) propagates as tagged outcome_unknown (NOT retryable escalate_tie_break)
    const tbUnknownInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-tbu-p',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
      .mockResolvedValueOnce({
        id: 'gen-tbu-g',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
      .mockRejectedValueOnce(new DOMException('Tie-breaker request timed out', 'TimeoutError'))
    await expect(executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: '{}',
      criteria,
      strictErrors: true,
      env: envWithTieBreaker,
      infer: tbUnknownInfer,
      onTelemetry: () => {},
    })).rejects.toMatchObject({ aiGatewayFailureKind: 'outcome_unknown' })

    // 3. Finding 3c: tie-breaker definitive_failure still returns clean retryable escalate_tie_break
    const tbDefinitiveInfer = vi.fn()
      .mockResolvedValueOnce({
        id: 'gen-tbd-p',
        model: 'qwen/qwen3-32b',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
      .mockResolvedValueOnce({
        id: 'gen-tbd-g',
        model: 'deepseek/deepseek-v3.2',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      })
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 429'), { statusCode: 429, aiGatewayFailureKind: 'definitive_failure' }))
    const tbDefinitiveRes = await executeOpenWeightMasteryScoringCascade({
      providerPayloadJson: '{}',
      criteria,
      strictErrors: true,
      env: envWithTieBreaker,
      infer: tbDefinitiveInfer,
      onTelemetry: () => {},
    })
    expect(tbDefinitiveRes).toMatchObject({
      status: 'escalate_tie_break',
      tieBreakerAttempted: true,
      tieBreakerModel: 'openai/gpt-4o-mini',
      tieBreakerResponseId: null,
    })

    // 4. Finding 3d: untagged DOMException TimeoutError on primary/guard leg gets tagged so sealed dispatch returns reconciliation_required
    const sealed = await sealOpenWeightR5ScorerConfiguration(envWithTieBreaker)
    expect(sealed).not.toBeNull()
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    const digestHex = `sha256:${'a'.repeat(64)}`
    const baseContext = {
      assessmentOpportunityId: 'opp-r1a' as never,
      submissionId: 'sub-r1a' as never,
      jobId: 'job-r1a' as never,
      dispatchOrdinal: 1,
      leaseIdentityHash: digestHex,
      dispatchedAt: now,
      responseDigest: digestHex,
      assessmentPins: {
        kind: 'session_application' as const,
        caseId: 'case-r1a' as never,
        promptDigest: digestHex,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricDigest: digestHex,
        supportManifestDigest: digestHex,
      },
    }
    const scoringInput = {
      rubric: {
        version: 'learn-v2.assessment.v1',
        criteria: [
          { key: 'core', description: 'Core concept', weightPercent: 79, essential: true },
          { key: 'essential_step', description: 'Essential boundary', weightPercent: 1, essential: true },
          { key: 'extra', description: 'Optional depth', weightPercent: 20, essential: false },
        ],
      },
      challenge: 'Explain the mechanism.',
      evidence: [{ alias: 'source-001', claim: 'Claim A', excerpt: 'Excerpt A' }],
      learnerResponse: 'Learner explanation',
    }
    const timeoutService = createOpenWeightR5SealedScorerService(sealed!, {
      env: envWithTieBreaker,
      clock: () => now + 100,
      infer: async () => {
        throw new DOMException('Primary leg timed out', 'TimeoutError')
      },
      onTelemetry: () => {},
    })
    const preparedTimeout = await timeoutService.prepare({
      saved: sealed!,
      context: baseContext,
      leaseExpiresAt: now + 60_000,
      scoringInput,
      inputAdmission: 'sealed_response',
    })
    const timeoutResult = await timeoutService.dispatch(preparedTimeout)
    expect(timeoutResult.receipt.outcome).toBe('reconciliation_required')
    expect(timeoutResult.terminal.failure).toBe('outcome_unknown')

    // Also verify tie-breaker outcome_unknown through sealed dispatch maps to reconciliation_required
    const sealedTbUnknownService = createOpenWeightR5SealedScorerService(sealed!, {
      env: envWithTieBreaker,
      clock: () => now + 100,
      infer: vi.fn()
        .mockResolvedValueOnce({
          id: 'sealed-tbu-p',
          model: 'qwen/qwen3-32b',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
          usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
        })
        .mockResolvedValueOnce({
          id: 'sealed-tbu-g',
          model: 'deepseek/deepseek-v3.2',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: guardFailJson } }],
          usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
        })
        .mockRejectedValueOnce(Object.assign(new Error('Gateway timeout'), { aiGatewayFailureKind: 'outcome_unknown' })),
      onTelemetry: () => {},
    })
    const preparedTbUnknown = await sealedTbUnknownService.prepare({
      saved: sealed!,
      context: baseContext,
      leaseExpiresAt: now + 60_000,
      scoringInput,
      inputAdmission: 'sealed_response',
    })
    const sealedTbUnknownResult = await sealedTbUnknownService.dispatch(preparedTbUnknown)
    expect(sealedTbUnknownResult.receipt.outcome).toBe('reconciliation_required')
    expect(sealedTbUnknownResult.terminal.failure).toBe('outcome_unknown')

    // 5. Finding 8: isConsumable rejects unallowlisted misconception tags, terminal mismatches, and receipt request-pin drift
    const validService = createOpenWeightR5SealedScorerService(sealed!, {
      env: envWithTieBreaker,
      clock: () => now + 100,
      infer: async params => ({
        id: `sealed-ok-${params.model}`,
        model: params.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant' as const, content: primaryPassJson } }],
        usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
      }),
      onTelemetry: () => {},
    })
    const preparedValid = await validService.prepare({
      saved: sealed!,
      context: baseContext,
      leaseExpiresAt: now + 60_000,
      scoringInput,
      inputAdmission: 'sealed_response',
    })
    const validResult = await validService.dispatch(preparedValid)
    expect(await validService.isConsumable(preparedValid, validResult)).toBe(true)

    const { scorerCanonicalJson, scorerDigest } = await import('./learn-v2-mastery-scorer')

    // (a) Unallowlisted misconception tag (even with recomputed digests!)
    const badTagVerdictBody = {
      criterionResults: validResult.receipt.verdict!.criterionResults,
      misconceptionTags: ['invented_unallowlisted_tag'],
    }
    const badTagVerdictDigest = await scorerDigest(scorerCanonicalJson(badTagVerdictBody))
    const badTagTerminal = { ...validResult.terminal, verdict: badTagVerdictBody, outputDigest: badTagVerdictDigest }
    const badTagResult = {
      ...validResult,
      terminal: badTagTerminal,
      terminalDigest: await scorerDigest(scorerCanonicalJson({ execution: preparedValid.receipt, terminal: badTagTerminal, r5Provenance: validResult.r5Provenance })),
      receipt: {
        ...validResult.receipt,
        verdict: { ...validResult.receipt.verdict!, misconceptionTags: ['invented_unallowlisted_tag'], verdictDigest: badTagVerdictDigest },
      },
    }
    expect(await validService.isConsumable(preparedValid, badTagResult as never)).toBe(false)

    // (b) Terminal mismatch (failure !== null, wrong generationId, wrong returnedModel, wrong outputDigest)
    const badTerminal = { ...validResult.terminal, returnedModel: 'openai/gpt-4o-mini' }
    const badTerminalResult = {
      ...validResult,
      terminal: badTerminal,
      terminalDigest: await scorerDigest(scorerCanonicalJson({ execution: preparedValid.receipt, terminal: badTerminal, r5Provenance: validResult.r5Provenance })),
    }
    expect(await validService.isConsumable(preparedValid, badTerminalResult as never)).toBe(false)

    const badFailureTerminal = { ...validResult.terminal, failure: 'definitive_failure' as const }
    const badFailureResult = {
      ...validResult,
      terminal: badFailureTerminal,
      terminalDigest: await scorerDigest(scorerCanonicalJson({ execution: preparedValid.receipt, terminal: badFailureTerminal, r5Provenance: validResult.r5Provenance })),
    }
    expect(await validService.isConsumable(preparedValid, badFailureResult as never)).toBe(false)

    // (c) Request-pin drift between result.receipt and prepared.receipt
    const driftedReceiptResult = {
      ...validResult,
      receipt: {
        ...validResult.receipt,
        requestDigest: `sha256:${'f'.repeat(64)}`,
      },
    }
    expect(await validService.isConsumable(preparedValid, driftedReceiptResult as never)).toBe(false)
  })

  test('seals pinned R5 pairs independent of live feature flags and rejects private content in declaredStimulus (Stage B R2 Findings 1 & 4)', async () => {
    const enabledEnv = {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED: 'true',
      LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL: 'openai/gpt-4o-mini',
    }
    const sealedLive = await sealOpenWeightR5ScorerConfiguration(enabledEnv)
    expect(sealedLive).not.toBeNull()

    // (a) sealOpenWeightR5ScorerConfigurationForPair seals the pinned pair even with live flags OFF
    //     and produces the exact same binding + frozenConfiguration digest.
    const sealedPinned = await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'deepseek/deepseek-v3.2',
      tieBreakerModel: 'openai/gpt-4o-mini',
    })
    expect(sealedPinned).not.toBeNull()
    expect(sealedPinned!.binding).toEqual(sealedLive!.binding)
    expect(sealedPinned!.frozenConfiguration.digest).toBe(sealedLive!.frozenConfiguration.digest)

    // (b) Fails closed on same-family pair, uncertified models, unapproved tie-breaker, or colliding tie-breaker family.
    expect(await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'qwen/qwen3-235b-a22b-2507',
      tieBreakerModel: null,
    })).toBeNull()
    expect(await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'mistralai/mistral-small-2603',
      guardModel: 'deepseek/deepseek-v3.2',
      tieBreakerModel: null,
    })).toBeNull()
    expect(await sealOpenWeightR5ScorerConfigurationForPair({
      epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
      scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
      primaryModel: 'qwen/qwen3-32b',
      guardModel: 'deepseek/deepseek-v3.2',
      tieBreakerModel: 'meta-llama/llama-3.1-70b-instruct',
    })).toBeNull()

    // (c) Standalone r5Service.prepare rejects private content placed inside declaredStimulus (Finding #4).
    const now = 1_700_000_000_000
    const digestHex = `sha256:${'c'.repeat(64)}`
    const r5Service = createOpenWeightR5SealedScorerService(sealedPinned!, {
      clock: () => now + 100,
    })
    await expect(r5Service.prepare({
      saved: sealedPinned!,
      inputAdmission: 'sealed_response',
      leaseExpiresAt: now + 60_000,
      context: {
        assessmentOpportunityId: 'opp-r2-f4' as never,
        submissionId: 'sub-r2-f4' as never,
        jobId: 'job-r2-f4' as never,
        dispatchOrdinal: 1,
        leaseIdentityHash: digestHex,
        dispatchedAt: now,
        responseDigest: digestHex,
        assessmentPins: {
          kind: 'session_application',
          caseId: 'case-r2-f4' as never,
          promptDigest: digestHex,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: digestHex,
          supportManifestDigest: digestHex,
        },
      },
      scoringInput: {
        rubric: {
          version: 'learn-v2.assessment.v1',
          criteria: [
            { key: 'core', description: 'Core concept', weightPercent: 80, essential: true },
            { key: 'extra', description: 'Optional depth', weightPercent: 20, essential: false },
          ],
        },
        challenge: 'Explain the concept cleanly.',
        declaredStimulus: 'Contact learner@example.com for unpublished notes.',
        evidence: [{ alias: 'source-001', claim: 'Claim A', excerpt: 'Excerpt A' }],
        learnerResponse: 'Clean learner explanation.',
      },
    })).rejects.toThrow(/privacy policy/i)
  })
})
