import { describe, expect, test } from 'vitest'
import {
  applyLearnModelRouteToGenerateParams,
  buildLearnModelCostTelemetry,
  resolveLearnModelRoute,
} from './learn-model-router'
import type { GenerateParams } from './ai-gateway'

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
    expect(validOverride.gatewayOverrides.reasoning).toEqual({ enabled: false })

    // Emergency rollback to closed allowlisted model must omit open-weight maxPrice and keep fallback lock
    const rollbackOverride = resolveLearnModelRoute('R4_entailment_verifier', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER: 'anthropic/claude-sonnet-4-5' },
    })
    expect(rollbackOverride.model).toBe('anthropic/claude-sonnet-4-5')
    expect(rollbackOverride.gatewayOverrides.maxPrice).toBeUndefined()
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
      model: `${'x'.repeat(250)}\n\u0000`,
      usage: {
        prompt_tokens: -5,
        completion_tokens: 12.5,
        total_tokens: -10,
        cost: -1,
      },
    })
    expect(malformedTelemetry.returnedModel).toHaveLength(200)
    expect(malformedTelemetry.promptTokens).toBe(0)
    expect(malformedTelemetry.completionTokens).toBe(0)
    expect(malformedTelemetry.totalTokens).toBe(0)
    expect(malformedTelemetry.costUsd).toBeNull()
  })
})
