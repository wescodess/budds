import { describe, expect, test } from 'vitest'
import {
  LEARN_MODEL_ROUTING_TABLE,
  LEARN_MODEL_ROUTING_VERSION,
  LEARN_MODEL_SLOTS,
  LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS,
  LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY,
  LEARN_OPEN_WEIGHT_ROUTING_DEFAULT_ENABLED,
  LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY,
  LEARN_REASONING_CAPABLE_MODELS,
  LEARN_SERVER_LOCKED_SLOTS,
  getLearnModelFamily,
  getLearnModelSlotPolicy,
  isLearnInferenceLane,
  isLearnModelSlot,
  isLearnOpenWeightRoutingEnabled,
  isOpenWeightR5ScorerCertified,
  isReasoningCapableLearnModel,
  isServerLockedLearnSlot,
  validateLearnModelRoutingTable,
} from './learn-model-routing'
import { isAllowedModel } from '../server/utils/models'
import { isAllowedLearnRouterModel } from '../server/utils/learn-model-router'

describe('shared/learn-model-routing', () => {
  test('ships default-off for #642 parity and activates only on explicit "true"', () => {
    expect(LEARN_OPEN_WEIGHT_ROUTING_DEFAULT_ENABLED).toBe(false)
    expect(isLearnOpenWeightRoutingEnabled({})).toBe(false)
    expect(isLearnOpenWeightRoutingEnabled({ [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'false' })).toBe(false)
    expect(isLearnOpenWeightRoutingEnabled({ [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: '1' })).toBe(false)
    expect(isLearnOpenWeightRoutingEnabled({ [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'true' })).toBe(true)
    expect(isLearnOpenWeightRoutingEnabled({ [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: ' true ' })).toBe(true)

    // R5 dual-family certification stays default-off unless BOTH flags are explicitly 'true'
    expect(isOpenWeightR5ScorerCertified({})).toBe(false)
    expect(isOpenWeightR5ScorerCertified({ [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'true' })).toBe(false)
    expect(isOpenWeightR5ScorerCertified({ [LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY]: 'true' })).toBe(false)
    expect(isOpenWeightR5ScorerCertified({
      [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'true',
      [LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY]: 'true',
    })).toBe(true)
    // Uncertified R5 slot override revokes certification (#821)
    expect(isOpenWeightR5ScorerCertified({
      [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'true',
      [LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY]: 'true',
      LEARN_MODEL_SLOT_R5_MASTERY_SCORER: 'openai/gpt-4o-mini',
    })).toBe(false)
    expect(isOpenWeightR5ScorerCertified({
      [LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]: 'true',
      [LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY]: 'true',
      LEARN_MODEL_SLOT_R5_MASTERY_SCORER: 'qwen/qwen3-32b',
    })).toBe(true)
  })

  test('passes static routing table invariants without expanding ordinary non-Learn MODEL_ALLOWLIST (#642 parity)', () => {
    expect(LEARN_MODEL_ROUTING_TABLE.version).toBe(LEARN_MODEL_ROUTING_VERSION)
    expect(() => validateLearnModelRoutingTable(LEARN_MODEL_ROUTING_TABLE)).not.toThrow()
    expect(LEARN_MODEL_SLOTS).toHaveLength(6)
    expect(Object.isFrozen(LEARN_MODEL_ROUTING_TABLE.slots)).toBe(true)
    expect(Object.isFrozen(LEARN_MODEL_ROUTING_TABLE.slots.R5_mastery_scorer.maxPricePer1M)).toBe(true)

    for (const model of LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS) {
      expect(isAllowedModel(model)).toBe(false)
      expect(isAllowedLearnRouterModel(model)).toBe(true)
    }

    for (const slot of LEARN_MODEL_SLOTS) {
      expect(isLearnModelSlot(slot)).toBe(true)
      const policy = getLearnModelSlotPolicy(slot)
      expect(isAllowedLearnRouterModel(policy.defaultModel)).toBe(true)
      expect(isAllowedLearnRouterModel(policy.fallbackModel)).toBe(true)
      if (policy.guardModel) {
        expect(isAllowedLearnRouterModel(policy.guardModel)).toBe(true)
        expect(getLearnModelFamily(policy.guardModel)).not.toBe(getLearnModelFamily(policy.defaultModel))
      }
      expect(policy.denyProviderDataCollection).toBe(true)
    }

    expect(() => getLearnModelSlotPolicy('toString' as never)).toThrow(/Unknown Learn model routing slot/)
    expect(() => getLearnModelSlotPolicy('constructor' as never)).toThrow(/Unknown Learn model routing slot/)
    expect(isLearnInferenceLane('lane1_open_default')).toBe(true)
    expect(isLearnInferenceLane('lane99_evil')).toBe(false)
  })

  test('locks authoritative verification slots R4 and R5 to server authority and ZDR', () => {
    expect([...LEARN_SERVER_LOCKED_SLOTS].sort()).toEqual([
      'R4_entailment_verifier',
      'R5_mastery_scorer',
    ])
    expect(isServerLockedLearnSlot('R4_entailment_verifier')).toBe(true)
    expect(isServerLockedLearnSlot('R5_mastery_scorer')).toBe(true)
    expect(isServerLockedLearnSlot('R1_blueprint')).toBe(false)
    expect(isServerLockedLearnSlot('R3_socratic_tutor')).toBe(false)

    const r4 = getLearnModelSlotPolicy('R4_entailment_verifier')
    const r5 = getLearnModelSlotPolicy('R5_mastery_scorer')
    expect(r4.authority).toBe('server_locked')
    expect(r4.requireZeroDataRetention).toBe(true)
    expect(r4.maxOutputTokens).toBe(16384)
    expect(r5.authority).toBe('server_locked')
    expect(r5.requireZeroDataRetention).toBe(true)
    expect(r5.guardModel).toBe('deepseek/deepseek-v3.2')
    expect(r5.guardProviderOrder).toEqual([])

    // Reasoning-capable set includes only reasoning models, excluding non-thinking Instruct and rollback models (#821)
    expect([...LEARN_REASONING_CAPABLE_MODELS].sort()).toEqual([
      'deepseek/deepseek-v3.2',
      'mistralai/mistral-small-2603',
      'qwen/qwen3-32b',
    ])
    expect(isReasoningCapableLearnModel('qwen/qwen3-32b')).toBe(true)
    expect(isReasoningCapableLearnModel('mistralai/mistral-small-2603')).toBe(true)
    expect(isReasoningCapableLearnModel('qwen/qwen3-235b-a22b-2507')).toBe(false)
    expect(isReasoningCapableLearnModel('openai/gpt-4o-mini')).toBe(false)
    expect(isReasoningCapableLearnModel('anthropic/claude-3.5-haiku')).toBe(false)
    expect(isReasoningCapableLearnModel('meta-llama/llama-4-maverick')).toBe(false)
  })

  test('validateLearnModelRoutingTable rejects tampered slots, non-finite prices, and same-family guards', () => {
    const tamperedAuthority = structuredClone(LEARN_MODEL_ROUTING_TABLE) as {
      slots: Record<string, { authority: string, requireZeroDataRetention: boolean }>
    }
    tamperedAuthority.slots.R5_mastery_scorer!.authority = 'byo_overridable'
    expect(() => validateLearnModelRoutingTable(tamperedAuthority as never)).toThrow(/server_locked/)

    const tamperedPrice = structuredClone(LEARN_MODEL_ROUTING_TABLE) as {
      slots: Record<string, { maxPricePer1M: { prompt: number, completion: number } }>
    }
    tamperedPrice.slots.R1_blueprint!.maxPricePer1M.prompt = Number.NaN
    expect(() => validateLearnModelRoutingTable(tamperedPrice as never)).toThrow(/finite positive/)

    const tamperedGuard = structuredClone(LEARN_MODEL_ROUTING_TABLE) as {
      slots: Record<string, { guardModel?: string }>
    }
    tamperedGuard.slots.R5_mastery_scorer!.guardModel = 'qwen/qwen3-235b-a22b-2507'
    expect(() => validateLearnModelRoutingTable(tamperedGuard as never)).toThrow(/distinct model family/)
  })
})
