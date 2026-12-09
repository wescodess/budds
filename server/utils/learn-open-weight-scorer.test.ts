import { describe, expect, test } from 'vitest'
import {
  OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_V2,
  OPEN_WEIGHT_SCORER_RESPONSE_SCHEMA_VERSION,
  buildOpenWeightMasteryCascadeRequests,
  buildOpenWeightMasteryScoringRequest,
  evaluateEssentialMasteryPass,
  evaluateOpenWeightMasteryCascade,
} from './learn-open-weight-scorer'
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
})
