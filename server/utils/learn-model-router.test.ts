import { describe, expect, test, vi } from 'vitest'
import {
  applyLearnModelRouteToGenerateParams,
  buildLearnModelCostTelemetry,
  emitLearnModelCostTelemetry,
  isObservedLearnModelCompatibleWithRequested,
  reconstructHistoricalLearnModelRoute,
  reconstructLearnModelRouteFromDispatchSnapshot,
  resolveLearnBaselineMasteryScorerModel,
  resolveLearnJobProviderModel,
  resolveLearnModelRoute,
  resolveLearnRollbackSafeLegacyModel,
  snapshotLearnModelRouteForDispatch,
} from './learn-model-router'
import { serializeCompletionRequest, type GenerateParams } from './ai-gateway'

describe('server/utils/learn-model-router', () => {
  test('preserves exact legacy passthrough when LEARN_OPEN_WEIGHT_ROUTING_ENABLED is off (#642 parity)', () => {
    const route = resolveLearnModelRoute('R1_blueprint', {
      legacyModel: 'openai/gpt-4o-mini',
      env: {},
    })
    expect(route.mode).toBe('legacy_passthrough')
    expect(route.model).toBe('openai/gpt-4o-mini')
    expect(route.gatewayOverrides).toEqual({})

    const baseParams: GenerateParams = {
      model: 'openai/gpt-4o-mini',
      temperature: 0,
      max_tokens: 8_000,
      messages: [{ role: 'user', content: 'draft blueprint' }],
    }
    const merged = applyLearnModelRouteToGenerateParams(baseParams, route)
    expect(merged).toBe(baseParams)
  })

  test('routes all 6 Learn Harness slots to M0.2 benchmarked open-weight models when enabled', () => {
    const r1 = resolveLearnModelRoute('R1_blueprint', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })
    const r2 = resolveLearnModelRoute('R2_session_content', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })
    const r3 = resolveLearnModelRoute('R3_socratic_tutor', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })
    const r4 = resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })
    const r5 = resolveLearnModelRoute('R5_mastery_scorer', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })
    const r6 = resolveLearnModelRoute('R6_interactive_lab', { legacyModel: 'openai/gpt-4o-mini', enabled: true, env: {} })

    expect(r1.model).toBe('mistralai/mistral-small-2603')
    expect(r1.maxOutputTokens).toBe(6144)
    expect(r1.gatewayOverrides.denyProviderDataCollection).toBe(true)
    expect(r1.gatewayOverrides.collectLogPayload).toBe(false)
    expect(r1.gatewayOverrides.reasoning).toEqual({ enabled: false })

    expect(r2.model).toBe('mistralai/mistral-small-2603')
    expect(r3.model).toBe('qwen/qwen3-32b')
    expect(r4.model).toBe('mistralai/mistral-small-2603')
    expect(r4.gatewayOverrides.requireZeroDataRetention).toBe(true)
    expect(r4.gatewayOverrides.collectLogPayload).toBe(false)
    expect(r5.model).toBe('qwen/qwen3-32b')
    expect(r5.guardModel).toBe('deepseek/deepseek-v3.2')
    expect(r5.gatewayOverrides.requireZeroDataRetention).toBe(true)
    expect(r6.model).toBe('qwen/qwen3-32b')
  })

  test('allows strict BYO override on R1/R2/R3/R6, rejects modifier/control injection, blocks server-billed dispatch, and locks R4/R5', () => {
    const r3Byo = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane4_byok',
      byoModel: 'anthropic/claude-sonnet-4-5',
      enabled: true,
      env: {},
    })
    expect(r3Byo.mode).toBe('byo_override')
    expect(r3Byo.model).toBe('anthropic/claude-sonnet-4-5')
    expect(r3Byo.byoOverrideRejected).toBe(false)
    expect(r3Byo.gatewayOverrides.allowProviderFallbacks).toBe(false)
    expect(r3Byo.gatewayOverrides.collectLogPayload).toBe(false)

    // BYO routes must never dispatch onto Budds' server-billed AI Gateway
    const baseParams: GenerateParams = {
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'tutor' }],
    }
    expect(() => applyLearnModelRouteToGenerateParams(baseParams, r3Byo)).toThrow(/cannot dispatch through Budds server-billed gateway/)

    // Reject OpenRouter modifier injection (:online) and control characters
    const r3Injected = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane4_byok',
      byoModel: 'openai/gpt-4o-mini:online',
      enabled: true,
      env: {},
    })
    expect(r3Injected.mode).toBe('open_weight_default')
    expect(r3Injected.model).toBe('qwen/qwen3-32b')
    expect(r3Injected.byoOverrideRejected).toBe(true)

    const r3ControlChars = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane4_byok',
      byoModel: 'anthropic/claude-sonnet-4-5\u001B[31m',
      enabled: true,
      env: {},
    })
    expect(r3ControlChars.mode).toBe('open_weight_default')
    expect(r3ControlChars.byoOverrideRejected).toBe(true)

    // Reject unknown runtime lane fail-closed
    expect(() => resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane_untrusted' as never,
      byoModel: 'anthropic/claude-sonnet-4-5',
      enabled: true,
      env: {},
    })).toThrow(/Unknown Learn inference lane/)

    const r4Byo = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane4_byok',
      byoModel: 'anthropic/claude-sonnet-4-5',
      enabled: true,
      env: {},
    })
    expect(r4Byo.mode).toBe('open_weight_default')
    expect(r4Byo.model).toBe('mistralai/mistral-small-2603')
    expect(r4Byo.byoOverrideRejected).toBe(true)

    const r5Byo = resolveLearnModelRoute('R5_mastery_scorer', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane2_local_bridge',
      byoModel: 'ollama/qwen3:32b',
      enabled: true,
      env: {},
    })
    expect(r5Byo.mode).toBe('open_weight_default')
    expect(r5Byo.model).toBe('qwen/qwen3-32b')
    expect(r5Byo.byoOverrideRejected).toBe(true)
  })

  test('honors allowlisted per-slot env overrides without stale maxPrice or weakened privacy/fallback locks', () => {
    const validOverride = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R3_SOCRATIC_TUTOR: 'meta-llama/llama-4-maverick' },
    })
    expect(validOverride.model).toBe('meta-llama/llama-4-maverick')
    expect(validOverride.gatewayOverrides.providerOrder).toBeUndefined()
    expect(validOverride.gatewayOverrides.maxPrice).toBeUndefined()
    expect(validOverride.gatewayOverrides.allowProviderFallbacks).toBe(false)
    // Non-reasoning override models must NOT send reasoning:{enabled:false} under require_parameters:true (#821)
    expect(validOverride.gatewayOverrides.reasoning).toBeUndefined()

    // Emergency rollback & non-thinking Instruct models must omit reasoning and open-weight maxPrice (#821)
    for (const rollbackModel of ['openai/gpt-4o-mini', 'anthropic/claude-3.5-haiku', 'meta-llama/llama-4-maverick', 'qwen/qwen3-235b-a22b-2507']) {
      const rollback = resolveLearnModelRoute('R4_entailment_verifier', {
        legacyModel: 'openai/gpt-4o-mini',
        enabled: true,
        env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: rollbackModel },
      })
      expect(rollback.model).toBe(rollbackModel)
      expect(rollback.gatewayOverrides.reasoning).toBeUndefined()
      expect(rollback.gatewayOverrides.providerOrder).toBeUndefined()
      expect(rollback.gatewayOverrides.maxPrice).toBeUndefined()
      expect(rollback.gatewayOverrides.allowProviderFallbacks).toBe(false)
      expect(rollback.gatewayOverrides.requireZeroDataRetention).toBe(true)
    }

    // Reasoning-capable override model keeps reasoning:{enabled:false}
    const reasoningOverride = resolveLearnModelRoute('R2_session_content', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R2_SESSION_CONTENT: 'deepseek/deepseek-v3.2' },
    })
    expect(reasoningOverride.model).toBe('deepseek/deepseek-v3.2')
    expect(reasoningOverride.gatewayOverrides.reasoning).toEqual({ enabled: false })
    expect(reasoningOverride.gatewayOverrides.providerOrder).toBeUndefined()
    expect(reasoningOverride.gatewayOverrides.maxPrice).toBeUndefined()

    // Applying an env-override route clears stale baseParams.providerOrder, maxPrice, and reasoning (#821)
    const strippedMerged = applyLearnModelRouteToGenerateParams({
      model: 'mistralai/mistral-small-2603',
      providerOrder: ['Mistral'],
      maxPrice: { prompt: 0.30, completion: 1.00 },
      reasoning: { enabled: false },
      requireZeroDataRetention: true,
      messages: [{ role: 'user', content: 'verify claims' }],
    }, validOverride)
    expect(strippedMerged.model).toBe('meta-llama/llama-4-maverick')
    expect(strippedMerged.providerOrder).toBeUndefined()
    expect(strippedMerged.maxPrice).toBeUndefined()
    expect(strippedMerged.reasoning).toBeUndefined()
    expect(strippedMerged.requireZeroDataRetention).toBe(true)

    // Emergency rollback to closed allowlisted model must omit open-weight maxPrice and keep fallback lock
    const rollbackOverride = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: 'anthropic/claude-sonnet-4-5' },
    })
    expect(rollbackOverride.model).toBe('anthropic/claude-sonnet-4-5')
    expect(rollbackOverride.gatewayOverrides.maxPrice).toBeUndefined()
    expect(rollbackOverride.gatewayOverrides.reasoning).toBeUndefined()
    expect(rollbackOverride.gatewayOverrides.allowProviderFallbacks).toBe(false)
    expect(rollbackOverride.gatewayOverrides.requireZeroDataRetention).toBe(true)

    // Env value equal to policy default keeps default provider pin and maxPrice
    const sameAsDefault = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: 'mistralai/mistral-small-2603' },
    })
    expect(sameAsDefault.gatewayOverrides.providerOrder).toEqual(['Mistral'])
    expect(sameAsDefault.gatewayOverrides.maxPrice).toEqual({ prompt: 0.30, completion: 1.00 })

    // Monotonic merge never downgrades caller ZDR or allowProviderFallbacks=false
    const r2Route = resolveLearnModelRoute('R2_session_content', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: {},
    })
    const merged = applyLearnModelRouteToGenerateParams({
      model: 'openai/gpt-4o-mini',
      requireZeroDataRetention: true,
      allowProviderFallbacks: false,
      collectLogPayload: false,
      messages: [{ role: 'user', content: 'generate session' }],
    }, r2Route)
    expect(merged.requireZeroDataRetention).toBe(true)
    expect(merged.allowProviderFallbacks).toBe(false)
    expect(merged.collectLogPayload).toBe(false)
    expect(merged.redactUpstreamErrorBody).toBe(true)

    const invalidOverride = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R3_SOCRATIC_TUTOR: 'untrusted/random-model' },
    })
    expect(invalidOverride.model).toBe('qwen/qwen3-32b')
  })

  test('emits strictly payload-free, sanitized cost telemetry with bounded model labels and safe token integers', () => {
    const route = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: {},
    })
    const telemetry = buildLearnModelCostTelemetry(route, {
      model: 'mistralai/mistral-small-2603',
      usage: {
        prompt_tokens: 920,
        completion_tokens: 180,
        total_tokens: 1100,
        cost: 0.000549,
      },
    })
    expect(telemetry).toEqual({
      routingVersion: 'learn-model-routing.v1',
      slot: 'R4_entailment_verifier',
      lane: 'lane1_open_default',
      mode: 'open_weight_default',
      requestedModel: 'mistralai/mistral-small-2603',
      returnedModel: 'mistralai/mistral-small-2603',
      promptTokens: 920,
      completionTokens: 180,
      totalTokens: 1100,
      costUsd: 0.000549,
    })
    expect(Object.keys(telemetry)).not.toContain('messages')
    expect(Object.keys(telemetry)).not.toContain('learnerResponse')

    const malformedTelemetry = buildLearnModelCostTelemetry(route, {
      model: `PRIVATE_LEARNER_CANARY_${'x'.repeat(250)}\n\u0000`,
      usage: {
        prompt_tokens: -5,
        completion_tokens: 12.5,
        total_tokens: -10,
        cost: -1,
      },
    })
    expect(malformedTelemetry.returnedModel).toBe('unknown')
    expect(JSON.stringify(malformedTelemetry)).not.toContain('PRIVATE_LEARNER_CANARY')
    expect(malformedTelemetry.promptTokens).toBe(0)
    expect(malformedTelemetry.completionTokens).toBe(0)
    expect(malformedTelemetry.totalTokens).toBe(0)
    expect(malformedTelemetry.costUsd).toBeNull()

    // Control characters are stripped BEFORE trim so inner whitespace is also trimmed cleanly (#821)
    const wrappedControlTelemetry = buildLearnModelCostTelemetry(route, {
      model: '\u0000   mistralai/mistral-small-2603   \u0007',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })
    expect(wrappedControlTelemetry.returnedModel).toBe('mistralai/mistral-small-2603')

    const onlyControlAndSpaceTelemetry = buildLearnModelCostTelemetry(route, {
      model: '\u0000   \t\n\u0007',
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })
    expect(onlyControlAndSpaceTelemetry.returnedModel).toBeNull()
  })

  test('resolves learnJobs providerModel cleanly across off/on modes and emits payload-free telemetry only when active (#820/#821)', () => {
    expect(resolveLearnJobProviderModel('R1_blueprint', undefined, {})).toBeUndefined()
    expect(resolveLearnJobProviderModel('R1_blueprint', 'openai/gpt-4o-mini', {})).toBe('openai/gpt-4o-mini')
    expect(resolveLearnJobProviderModel('R1_blueprint', undefined, { LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true' }))
      .toBe('mistralai/mistral-small-2603')
    expect(resolveLearnJobProviderModel('R2_session_content', 'openai/gpt-4o-mini', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_MODEL_SLOT_R2_SESSION_CONTENT: 'deepseek/deepseek-v3.2',
    })).toBe('deepseek/deepseek-v3.2')

    // Rollback safety & #642 off-parity: unset stored model stays empty (never backfilled from live env),
    // ordinary unmarked legacy jobs preserve their stored model verbatim even if legacy env is cleared,
    // while rolled-back routed jobs (carrying modelRoutingVersion) never dispatch unguarded in legacy_passthrough.
    expect(resolveLearnRollbackSafeLegacyModel(undefined, 'openai/gpt-4o-mini', {})).toBe('')
    expect(resolveLearnRollbackSafeLegacyModel('', 'openai/gpt-4o-mini', {})).toBe('')
    expect(resolveLearnRollbackSafeLegacyModel('meta-llama/llama-3.1-70b-instruct', undefined, {})).toBe('meta-llama/llama-3.1-70b-instruct')
    expect(resolveLearnRollbackSafeLegacyModel('meta-llama/llama-3.1-70b-instruct', 'openai/gpt-4o-mini', {})).toBe('meta-llama/llama-3.1-70b-instruct')
    expect(resolveLearnRollbackSafeLegacyModel('openai/gpt-4o-mini', undefined, {})).toBe('openai/gpt-4o-mini')
    expect(resolveLearnRollbackSafeLegacyModel('mistralai/mistral-small-2603', undefined, {}, 'learn-model-routing.v1')).toBe('')
    expect(resolveLearnRollbackSafeLegacyModel('mistralai/mistral-small-2603', 'openai/gpt-4o-mini', {}, 'learn-model-routing.v1')).toBe('openai/gpt-4o-mini')
    expect(resolveLearnRollbackSafeLegacyModel('mistralai/mistral-small-2603:nitro', 'openai/gpt-4o-mini', {}, 'learn-model-routing.v1')).toBe('openai/gpt-4o-mini')
    expect(resolveLearnRollbackSafeLegacyModel('meta-llama/llama-3.1-70b-instruct', undefined, {}, 'learn-model-routing.v1')).toBe('')
    expect(resolveLearnRollbackSafeLegacyModel('meta-llama/llama-3.1-70b-instruct', 'openai/gpt-4o-mini', {}, 'learn-model-routing.v1')).toBe('openai/gpt-4o-mini')
    expect(resolveLearnJobProviderModel('R2_session_content', undefined, {}, 'openai/gpt-4o-mini')).toBeUndefined()
    expect(resolveLearnJobProviderModel('R2_session_content', 'meta-llama/llama-3.1-70b-instruct', {}, undefined)).toBe('meta-llama/llama-3.1-70b-instruct')
    expect(resolveLearnJobProviderModel('R2_session_content', 'mistralai/mistral-small-2603', {}, 'openai/gpt-4o-mini', 'learn-model-routing.v1')).toBe('openai/gpt-4o-mini')
    expect(resolveLearnJobProviderModel('R2_session_content', 'mistralai/mistral-small-2603', {}, undefined, 'learn-model-routing.v1')).toBeUndefined()

    // Baseline R5 mastery scorer isolation: verbatim passthrough when off for unmarked legacy content
    // (even for open-weight models after clearing legacy env vars), fail-closed across routing-on
    // AND post-rollback routed content (stamped with modelRoutingVersion), and strict proprietary allowlist.
    expect(resolveLearnBaselineMasteryScorerModel('openai/gpt-4o-mini', {})).toBe('openai/gpt-4o-mini')
    expect(resolveLearnBaselineMasteryScorerModel(' openai/gpt-4o-mini ', {})).toBe(' openai/gpt-4o-mini ')
    expect(resolveLearnBaselineMasteryScorerModel('meta-llama/llama-3.1-70b-instruct', {})).toBe('meta-llama/llama-3.1-70b-instruct')
    expect(resolveLearnBaselineMasteryScorerModel('meta-llama/llama-3.1-70b-instruct', {}, 'learn-model-routing.v1')).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603', {}, 'learn-model-routing.v1')).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603:nitro', {}, 'learn-model-routing.v1')).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603-20260317', {
      LEARN_V2_MASTERY_MODEL: 'openai/gpt-4o-mini',
    }, 'learn-model-routing.v1')).toBe('openai/gpt-4o-mini')
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
    })).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('meta-llama/llama-3.1-70b-instruct', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
    })).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_V2_MASTERY_MODEL: 'meta-llama/llama-3.1-70b-instruct',
    })).toBeUndefined()
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_V2_MASTERY_MODEL: 'openai/gpt-4o-mini',
    })).toBe('openai/gpt-4o-mini')
    expect(resolveLearnBaselineMasteryScorerModel('mistralai/mistral-small-2603', {
      LEARN_OPEN_WEIGHT_ROUTING_ENABLED: 'true',
      LEARN_V2_SESSION_CONTENT_MODEL: 'mistralai/mistral-small-2603',
    })).toBeUndefined()

    const sink = vi.fn()
    const offRoute = resolveLearnModelRoute('R2_session_content', { legacyModel: 'openai/gpt-4o-mini', env: {} })
    expect(emitLearnModelCostTelemetry(offRoute, {
      model: 'openai/gpt-4o-mini',
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    }, sink)).toBeNull()
    expect(sink).not.toHaveBeenCalled()

    const onRoute = resolveLearnModelRoute('R2_session_content', {
      legacyModel: '',
      enabled: true,
      env: {},
    })
    const emitted = emitLearnModelCostTelemetry(onRoute, {
      model: 'mistralai/mistral-small-2603',
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.0001 },
    }, sink)
    expect(sink).toHaveBeenCalledOnce()
    expect(emitted).toMatchObject({
      slot: 'R2_session_content',
      requestedModel: 'mistralai/mistral-small-2603',
      returnedModel: 'mistralai/mistral-small-2603',
      totalTokens: 150,
      costUsd: 0.0001,
    })
  })

  test('snapshots and reconstructs wire-affecting R2/R4 dispatch routes deterministically independent of live env overrides (#829)', () => {
    const baseParams: GenerateParams = {
      model: 'openai/gpt-4o-mini',
      temperature: 0,
      maxAttempts: 1,
      allowProviderFallbacks: false,
      requireZeroDataRetention: true,
      denyProviderDataCollection: true,
      collectLogPayload: false,
      skipGatewayCache: true,
      jsonMode: true,
      messages: [
        { role: 'system', content: 'Return JSON only.' },
        { role: 'user', content: '{"claim":"momentum"}' },
      ],
    }

    const scenarios = [
      resolveLearnModelRoute('R2_session_content', { legacyModel: 'openai/gpt-4o-mini', env: {} }),
      resolveLearnModelRoute('R2_session_content', { legacyModel: '', enabled: true, env: {} }),
      resolveLearnModelRoute('R2_session_content', {
        legacyModel: '',
        enabled: true,
        env: { LEARN_MODEL_SLOT_R2_SESSION_CONTENT: 'deepseek/deepseek-v3.2' },
      }),
      resolveLearnModelRoute('R2_session_content', {
        legacyModel: '',
        enabled: true,
        env: { LEARN_MODEL_SLOT_R2_SESSION_CONTENT: 'openai/gpt-4o-mini' },
      }),
      resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: 'openai/gpt-4o-mini', env: {} }),
      resolveLearnModelRoute('R4_entailment_verifier', { legacyModel: '', enabled: true, env: {} }),
      resolveLearnModelRoute('R4_entailment_verifier', {
        legacyModel: '',
        enabled: true,
        env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: 'qwen/qwen3-32b' },
      }),
      resolveLearnModelRoute('R4_entailment_verifier', {
        legacyModel: '',
        enabled: true,
        env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: 'openai/gpt-4o-mini' },
      }),
    ]

    for (const route of scenarios) {
      const snapshot = snapshotLearnModelRouteForDispatch(route)
      const reconstructed = reconstructLearnModelRouteFromDispatchSnapshot(snapshot)
      const originalWire = serializeCompletionRequest(applyLearnModelRouteToGenerateParams(baseParams, route))
      const reconstructedWire = serializeCompletionRequest(applyLearnModelRouteToGenerateParams(baseParams, reconstructed))
      expect(reconstructedWire).toBe(originalWire)
      expect(reconstructed.mode).toBe(route.mode)
      expect(reconstructed.model).toBe(route.model)
      expect(reconstructed.maxOutputTokens).toBe(route.maxOutputTokens)
      expect(reconstructed.gatewayOverrides).toEqual(route.gatewayOverrides)
    }

    const byoRoute = resolveLearnModelRoute('R2_session_content', {
      legacyModel: 'openai/gpt-4o-mini',
      lane: 'lane4_byok',
      byoModel: 'anthropic/claude-sonnet-4-5',
      enabled: true,
      env: {},
    })
    expect(() => snapshotLearnModelRouteForDispatch(byoRoute)).toThrow(/cannot be snapshotted/i)

    const r1Route = resolveLearnModelRoute('R1_blueprint', { legacyModel: '', enabled: true, env: {} })
    expect(() => snapshotLearnModelRouteForDispatch(r1Route)).toThrow(/only supports R2\/R4/i)
  })

  test('validates observed R4 verifier model identity with approved aliases/date snapshots and fails closed on substitution (#829)', () => {
    // Exact, case-insensitive, gateway-prefixed, vendor-stripped, dated snapshot, and approved aliases
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'MistralAI/Mistral-Small-2603')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'openrouter/mistralai/mistral-small-2603')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistral-small-2603')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-20260317')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-03-17')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('openai/gpt-4o-mini', 'gpt-4o-mini-2024-07-18')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('anthropic/claude-3.5-haiku', 'anthropic/claude-3-5-haiku-20241022')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('anthropic/claude-3.5-haiku', 'claude-3-5-haiku-20241022')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('qwen/qwen3-235b-a22b-2507', 'qwen/qwen3-235b-a22b-instruct-2507')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('deepseek/deepseek-v3.2', 'deepseek/deepseek-v3-2')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('google/gemini-2.5-flash-preview', 'google/gemini-2.5-flash-preview-05-20')).toBe(true)

    // Fail-closed on substitution, downgrade collision, unapproved suffix/modifier, vendor mismatch, or malformed input
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'openai/gpt-4o-mini')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'qwen/qwen3-32b')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-large-latest')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-mini')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603:free')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'spoofed/mistral-small-2603')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('openai/gpt-4o', 'openai/gpt-4o-mini')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('openai/gpt-4o', 'gpt-4o-mini')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', '')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603\n')).toBe(false)

    // Real calendar date validation & cross-generation floating alias rejection (#836 R1)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2024-02-29')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-03')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2603')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-02-30')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-02-29')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-99-00')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-20260230')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-20269900')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2026-13-01')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-02-30')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-99-00')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-2613')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-small-2603', 'mistralai/mistral-small-2603-1999-01-01')).toBe(false)

    // Floating mistral-large-latest must NOT cross-match distinct generations (2411 vs 2512)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-large-latest', 'mistralai/mistral-large-latest')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-large-latest', 'mistralai/mistral-large-latest-2026-03-17')).toBe(true)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-large-latest', 'mistralai/mistral-large-2411')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-large-latest', 'mistralai/mistral-large-2512')).toBe(false)
    expect(isObservedLearnModelCompatibleWithRequested('mistralai/mistral-large-latest', 'mistralai/mistral-large')).toBe(false)

    // Deterministic historical route reconstruction without consulting mutable process.env (#836 R1)
    const histDefault = reconstructHistoricalLearnModelRoute('R4_entailment_verifier', 'mistralai/mistral-small-2603', 'open_weight_default')
    expect(histDefault?.model).toBe('mistralai/mistral-small-2603')
    expect(histDefault?.gatewayOverrides.providerOrder).toEqual(['Mistral'])
    const histOverride = reconstructHistoricalLearnModelRoute('R4_entailment_verifier', 'qwen/qwen3-32b', 'open_weight_default')
    expect(histOverride?.model).toBe('qwen/qwen3-32b')
    expect(histOverride?.gatewayOverrides.providerOrder).toBeUndefined()
    expect(histOverride?.gatewayOverrides.requireZeroDataRetention).toBe(true)
    const histLegacy = reconstructHistoricalLearnModelRoute('R4_entailment_verifier', 'openai/gpt-4o', 'legacy_passthrough')
    expect(histLegacy?.mode).toBe('legacy_passthrough')
    expect(histLegacy?.model).toBe('openai/gpt-4o')
    expect(reconstructHistoricalLearnModelRoute('R4_entailment_verifier', 'unallowlisted/custom-model', 'open_weight_default')).toBeNull()
  })
})
