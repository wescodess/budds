import { describe, expect, test } from 'vitest'
import {
  detectPrivateRubricEcho,
  parseStructuredAssessmentRubric,
} from './learn-v2-rubric-echo-guard'

const V1_COMPOUND_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain momentum conservation in an isolated collision and verify final velocity units.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'momentum-balance', description: 'Applies conservation of linear momentum accurately across the impact.', weightPercent: 50 },
    { key: 'units-check', description: 'Verifies dimensional consistency of final velocity units.', weightPercent: 30 },
    { key: 'accuracy', description: 'Computes the exact numerical coupled speed.', weightPercent: 20 },
  ],
}

const V1_SINGLE_WORD_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Explain momentum conservation in an isolated collision.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: 'Applies conservation of linear momentum accurately.', weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish.', weightPercent: 40 },
  ],
}

const V1_UNDERSCORE_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'structured' as const,
  instructions: 'Compute the orthogonal vector projection cleanly.',
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'dot_product', description: 'Evaluates the scalar inner product without sign mistakes.', weightPercent: 60 },
    { key: 'norm_squared', description: 'Divides by the squared Euclidean norm of the target vector.', weightPercent: 40 },
  ],
}

describe('shared learn-v2-rubric-echo-guard', () => {
  test('parses v1 rubrics with kebab-case, single-word, and legacy underscore keys safely', () => {
    expect(parseStructuredAssessmentRubric(V1_COMPOUND_RUBRIC)?.version).toBe('learn-v2.assessment.v1')
    expect(parseStructuredAssessmentRubric(JSON.stringify(V1_UNDERSCORE_RUBRIC))?.criteria.map(c => c.key)).toEqual([
      'dot_product',
      'norm_squared',
    ])
    expect(parseStructuredAssessmentRubric('not-json')).toBeNull()
    expect(parseStructuredAssessmentRubric(null)).toBeNull()
  })

  test.each([
    { label: 'exact compound kebab key', rubric: V1_COMPOUND_RUBRIC, text: 'Remember to include momentum-balance in your answer.' },
    { label: 'case-folded compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Check MOMENTUM-BALANCE before submitting.' },
    { label: 'underscore-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Verify momentum_balance and move on.' },
    { label: 'dot-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Focus on momentum.balance here.' },
    { label: 'colon-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Focus on units:check here.' },
    { label: 'camelCase-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Verify momentumBalance for two carts.' },
    { label: 'PascalCase-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Verify UnitsCheck for two carts.' },
    { label: 'collapsed alphanumeric compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Verify momentumbalance for two carts.' },
    { label: 'backticked space-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Check `momentum balance` before answering.' },
    { label: 'quoted space-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Check "units check" before answering.' },
    { label: 'ALL-CAPS space-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Focus on MOMENTUM BALANCE today.' },
    { label: 'grading-context space-transformed compound key', rubric: V1_COMPOUND_RUBRIC, text: 'Your response will be graded on momentum balance.' },
    { label: 'legacy underscore key exact', rubric: V1_UNDERSCORE_RUBRIC, text: 'Check dot_product first.' },
    { label: 'legacy underscore key hyphen-transformed', rubric: V1_UNDERSCORE_RUBRIC, text: 'Check dot-product first.' },
    { label: 'legacy underscore key camelCase-transformed', rubric: V1_UNDERSCORE_RUBRIC, text: 'Check normSquared first.' },
    { label: 'exact #847/#856 v1 echo (instructions + single-word keys)', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Explain momentum conservation in an isolated collision. accuracy application Before checking the rule.' },
    { label: 'adjacent single-word v1 key list', rubric: V1_SINGLE_WORD_RUBRIC, text: 'accuracy application Before checking the rule.' },
    { label: 'comma-separated single-word v1 key list', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Focus on accuracy, application in this step.' },
    { label: 'slash-separated case-folded v1 key list', rubric: V1_SINGLE_WORD_RUBRIC, text: 'ACCURACY / APPLICATION' },
    { label: 'concatenated single-word v1 key pair', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Review accuracy_application before answering.' },
    { label: 'ALL-CAPS concatenated single-word v1 key pair', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Review ACCURACY_APPLICATION before answering.' },
    { label: 'ALL-CAPS hyphenated grading marker + single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Check RUBRIC-ACCURACY before submitting.' },
    { label: 'backticked single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Watch out for `accuracy` on this step.' },
    { label: 'quoted single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Watch out for "application" on this step.' },
    { label: 'ALL-CAPS single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Prioritize ACCURACY when writing.' },
    { label: 'grading-context single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'This rubric checks accuracy on your explanation.' },
    { label: 'weight-annotated single-word v1 key', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Focus on accuracy (60%) when writing.' },
    { label: 'exact private instructions echo', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Prompt: Explain momentum conservation in an isolated collision.' },
    { label: 'case/separator transformed instructions echo', rubric: V1_SINGLE_WORD_RUBRIC, text: 'EXPLAIN_MOMENTUM_CONSERVATION_IN_AN_ISOLATED_COLLISION' },
    { label: 'camelCase transformed instructions echo', rubric: V1_SINGLE_WORD_RUBRIC, text: 'ExplainMomentumConservationInAnIsolatedCollision' },
    { label: 'partial instruction-phrase echo', rubric: V1_COMPOUND_RUBRIC, text: 'Before starting, explain momentum conservation in an isolated collision carefully.' },
    { label: 'criterion description echo', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Remember: explains why external net force must vanish.' },
    { label: 'zero-width character smuggled echo', rubric: V1_COMPOUND_RUBRIC, text: 'Check momen\u200Btum-bal\u200Bance before answering.' },
    { label: 'explicit rubric schema metadata', rubric: V1_SINGLE_WORD_RUBRIC, text: 'Output includes weightPercent and criteriaKeys fields.' },
  ])('detects private v1 echo: $label', ({ rubric, text }) => {
    const result = detectPrivateRubricEcho({
      rubrics: [rubric],
      texts: [{ label: 'surface', text }],
    })
    expect(result.leaked).toBe(true)
  })

  test.each([
    {
      label: 'ordinary domain prose overlapping single-word v1 keys',
      rubric: V1_SINGLE_WORD_RUBRIC,
      text: 'Measure the accuracy of your sensor before exploring an everyday application of Newton laws in an isolated system.',
    },
    {
      label: 'ordinary physics prose with weight and grade vocabulary',
      rubric: V1_SINGLE_WORD_RUBRIC,
      text: 'The weight of the trolley and the road grade influence rolling friction, so check the accuracy of the scale.',
    },
    {
      label: 'ordinary domain prose overlapping compound key words with spaces',
      rubric: V1_COMPOUND_RUBRIC,
      text: 'Check the momentum balance of the two carts and perform a quick units check after computing speed.',
    },
    {
      label: 'ordinary statistics prose mentioning criterion 1 weight',
      rubric: V1_SINGLE_WORD_RUBRIC,
      text: 'Consider criterion 1 weight in linear regression models during fitting.',
    },
    {
      label: 'ordinary chemistry prose mentioning expected yield',
      rubric: V1_COMPOUND_RUBRIC,
      text: 'The expected yield is 4 grams under ideal stoichiometric conversion.',
    },
    {
      label: 'ordinary linear algebra prose mentioning dot product and norm squared',
      rubric: V1_UNDERSCORE_RUBRIC,
      text: 'Compute the dot product of vectors u and v, then divide by the norm squared of v to get the scalar projection.',
    },
    {
      label: 'generic safe response-format instruction is allowed',
      rubric: { ...V1_SINGLE_WORD_RUBRIC, instructions: 'Respond in a short text answer.' },
      text: 'Respond in a short text answer. Predict how two carts move after coupling.',
    },
    {
      label: 'short everyday arithmetic tail overlapping rubric instruction tail (Equal Groups regression)',
      rubric: {
        ...V1_SINGLE_WORD_RUBRIC,
        instructions: 'Show the product and give the total in items.',
      },
      text: 'Find the total number of seedlings in the trays. Give the total in items.',
    },
    {
      label: 'UPPER_SNAKE_CASE and UPPER-KEBAB-CASE identifiers containing a single-word key segment',
      rubric: V1_SINGLE_WORD_RUBRIC,
      text: 'Independent application (CANARY_D12_APPLICATION_B_PROMPT_8817): inspect MAX_ACCURACY_THRESHOLD and X-APPLICATION-HEADER.',
    },
  ])('does NOT reject ordinary subject prose: $label', ({ rubric, text }) => {
    const result = detectPrivateRubricEcho({
      rubrics: [rubric],
      texts: [{ label: 'surface', text }],
    })
    expect(result.leaked).toBe(false)
  })
})
