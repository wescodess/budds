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
    expect(r1.gatewayOverrides.reasoning).toEqual({ enabled: false })

    expect(r2.model).toBe('mistralai/mistral-small-2603')
    expect(r3.model).toBe('qwen/qwen3-32b')
    expect(r4.model).toBe('mistralai/mistral-small-2603')
    expect(r4.gatewayOverrides.requireZeroDataRetention).toBe(true)
    expect(r5.model).toBe('qwen/qwen3-32b')
    expect(r5.guardModel).toBe('deepseek/deepseek-v3.2')
    expect(r5.gatewayOverrides.requireZeroDataRetention).toBe(true)
    expect(r6.model).toBe('qwen/qwen3-32b')
  })

  test('allows BYO model override on R1/R2/R3/R6 but strictly rejects BYO override on server-locked R4 and R5', () => {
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

  test('honors allowlisted per-slot env overrides and ignores disallowed models', () => {
    const validOverride = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R3_SOCRATIC_TUTOR: 'meta-llama/llama-4-maverick' },
    })
    expect(validOverride.model).toBe('meta-llama/llama-4-maverick')
    expect(validOverride.gatewayOverrides.providerOrder).toBeUndefined()

    const invalidOverride = resolveLearnModelRoute('R3_socratic_tutor', {
      legacyModel: 'openai/gpt-4o-mini',
      enabled: true,
      env: { LEARN_MODEL_SLOT_R3_SOCRATIC_TUTOR: 'untrusted/random-model' },
    })
    expect(invalidOverride.model).toBe('qwen/qwen3-32b')
  })

  test('emits strictly payload-free cost telemetry with zero learner or prompt text', () => {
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
  })
})
