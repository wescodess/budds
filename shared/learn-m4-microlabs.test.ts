import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { LearnInputValidationError } from './learn-v2-errors'
import { normalizeStarterTrackCanonicalUrl } from './learn-m3-starter-tracks'
import {
  ALGORITHM_STEPPER_LIMITS,
  CURVE_PLOTTER_LIMITS,
  DECLARATIVE_MICROLAB_TEMPLATES,
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  LEARN_M4_MICROLAB_ENGINES,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
  PROBABILITY_SIMULATOR_LIMITS,
  analyzeCurveExpressionAst,
  assertMicroLabStandard20Clean,
  detectMicroLabForbiddenDisclosureKeys,
  evaluateCurveSliderPlotter,
  evaluateProbabilityBayesSimulator,
  getDeclarativeMicroLabRegistry,
  getDeclarativeMicroLabTemplateById,
  isSafeMicroLabText,
  isValidMicroLabHttpsUrl,
  listPublicMicroLabTemplates,
  normalizeMicroLabCanonicalUrl,
  projectPublicMicroLabTemplate,
  stepAlgorithmStateMachine,
  validateAlgorithmStepperSpec,
  validateCurveSliderPlotterSpec,
  validateMicroLabTemplateCatalog,
  validateMicroLabTemplateEnvelope,
  validateProbabilityBayesSimulatorSpec,
  type CurveExpressionAst,
  type MicroLabTemplateEnvelope,
} from './learn-m4-microlabs'

const REPO_ROOT = resolve(import.meta.dirname, '..')

function cloneTemplate(labId: string): Record<string, unknown> {
  const found = getDeclarativeMicroLabTemplateById(labId)
  if (!found) throw new Error(`Missing reference micro-lab template: ${labId}`)
  return structuredClone(found) as unknown as Record<string, unknown>
}

function buildRightsDependentTemplate(
  tier: 'T0' | 'T1' | 'T2' = 'T1',
  labId = 'bfs-queue-traversal',
): MicroLabTemplateEnvelope {
  const base = cloneTemplate(labId)
  base.provenanceTier = tier
  base.provenanceLabel = tier === 'T0'
    ? MICROLAB_T0_PROVENANCE_LABEL
    : tier === 'T1'
      ? MICROLAB_T1_PROVENANCE_LABEL
      : MICROLAB_T2_PROVENANCE_LABEL
  base.rightsDependent = true
  base.sourceDependencies = [
    {
      canonicalUrl: 'https://open-algorithms.example.org/chapters/bfs-traversal/',
      license: 'CC-BY-4.0',
      attribution: 'Open Algorithms Collective, Graph Traversal Chapter, CC-BY-4.0.',
    },
    {
      canonicalUrl: 'https://open-algorithms.example.org/chapters/queues?v=2',
      license: 'CC0-1.0',
      attribution: 'Open Data Structures Reference, FIFO Queues, CC0-1.0.',
    },
  ]
  return validateMicroLabTemplateEnvelope(base)
}

function buildNestedNegAst(depth: number): CurveExpressionAst {
  let node: CurveExpressionAst = { op: 'var', name: 'x' }
  for (let d = 1; d < depth; d++) {
    node = { op: 'neg', arg: node }
  }
  return node
}

function buildBalancedAddAst(nodeCount: number): CurveExpressionAst {
  // Builds an AST of depth <= 8 with exact target nodeCount (odd numbers: 2k + 1).
  // For even target, wraps root in unary 'abs'.
  if (nodeCount === 1) return { op: 'var', name: 'x' }
  if (nodeCount % 2 === 0) {
    return { op: 'abs', arg: buildBalancedAddAst(nodeCount - 1) }
  }
  const remaining = nodeCount - 1
  let leftNodes = Math.floor(remaining / 2)
  if (leftNodes % 2 === 0) leftNodes -= 1
  if (leftNodes < 1) leftNodes = 1
  const rightNodes = remaining - leftNodes
  return {
    op: 'add',
    left: buildBalancedAddAst(leftNodes),
    right: buildBalancedAddAst(rightNodes),
  }
}

describe('M4-02 declarative micro-labs catalogue, registry & purity', () => {
  test('ships frozen validated reference templates covering all 3 engines and both probability modes', () => {
    expect(DECLARATIVE_MICROLAB_TEMPLATES).toHaveLength(4)
    expect(Object.isFrozen(DECLARATIVE_MICROLAB_TEMPLATES)).toBe(true)
    expect(Object.isFrozen(DECLARATIVE_MICROLAB_TEMPLATES[0]!.spec)).toBe(true)

    const registry = getDeclarativeMicroLabRegistry()
    expect(registry.contractVersion).toBe(LEARN_M4_MICROLAB_CONTRACT_VERSION)
    expect(registry.engines.map(e => e.engine)).toEqual([...LEARN_M4_MICROLAB_ENGINES])
    expect(registry.engines.every(e => e.awardsMastery === false)).toBe(true)

    const enginesCovered = new Set(DECLARATIVE_MICROLAB_TEMPLATES.map(t => t.spec.engine))
    expect(enginesCovered).toEqual(new Set(LEARN_M4_MICROLAB_ENGINES))

    for (const template of DECLARATIVE_MICROLAB_TEMPLATES) {
      expect(template.contractVersion).toBe(LEARN_M4_MICROLAB_CONTRACT_VERSION)
      expect(template.awardsMastery).toBe(false)
      expect(template.provenanceTier).toBe('T2')
      expect(template.provenanceLabel).toBe(MICROLAB_T2_PROVENANCE_LABEL)
      expect(detectMicroLabForbiddenDisclosureKeys(template)).toEqual([])
    }

    expect(getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')?.spec.engine).toBe('curve_slider_plotter')
    expect(getDeclarativeMicroLabTemplateById('missing-lab-id')).toBeNull()
    expect(validateMicroLabTemplateCatalog(DECLARATIVE_MICROLAB_TEMPLATES)).toHaveLength(4)

    const duplicateCatalog = [cloneTemplate('quadratic-vertex-explorer'), cloneTemplate('quadratic-vertex-explorer')]
    expect(() => validateMicroLabTemplateCatalog(duplicateCatalog)).toThrow(LearnInputValidationError)
  })

  test('module source is strictly pure (zero Math.random, eval, new Function, or Convex/Nitro/Vue imports)', () => {
    const rawSource = readFileSync(resolve(REPO_ROOT, 'shared/learn-m4-microlabs.ts'), 'utf8')
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
    expect(codeOnly).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
    expect(codeOnly).not.toMatch(/(?<![A-Za-z0-9_])eval\s*\(/u)
    expect(codeOnly).not.toMatch(/\bnew\s+Function\s*\(/u)
    expect(codeOnly).not.toMatch(/from\s+['"](?:convex|vue|nuxt|h3|nitropack)/u)
  })

  test('normalizeMicroLabCanonicalUrl matches normalizeStarterTrackCanonicalUrl exactly', () => {
    const samples = [
      'https://EXAMPLE.ORG/Path/To/Book/',
      'https://example.org/Path/To/Book///',
      'HTTPS://Open.Example.Edu:443/chapter?page=2&lang=en',
      '  https://example.org/  ',
      'not-a-valid-url/Path',
    ]
    for (const sample of samples) {
      expect(normalizeMicroLabCanonicalUrl(sample)).toBe(normalizeStarterTrackCanonicalUrl(sample))
    }
    expect(normalizeMicroLabCanonicalUrl('not-a-valid-url/Path')).toBe('not-a-valid-url/Path')
  })
})

describe('Engine 1: curve_slider_plotter', () => {
  test('evaluates quadratic vertex curve deterministically with defaults and clamped overrides', () => {
    const template = getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')!
    const defaultResult = evaluateCurveSliderPlotter(template.spec)

    expect(defaultResult.engine).toBe('curve_slider_plotter')
    expect(defaultResult.resolvedParameters).toEqual({ a: 1, h: 0, k: 0 })
    expect(defaultResult.clampedParameterIds).toEqual([])
    expect(defaultResult.curves).toHaveLength(1)

    const parabola = defaultResult.curves[0]!
    expect(parabola.points).toHaveLength(49)
    expect(parabola.finitePointCount).toBe(49)
    expect(parabola.discontinuityCount).toBe(0)
    // Domain [-6, 6] with 49 points has step 0.25, so x = 0 is index 24 -> y = 0.
    expect(parabola.points[0]).toEqual({ x: -6, y: 36 })
    expect(parabola.points[24]).toEqual({ x: 0, y: 0 })
    expect(parabola.points[48]).toEqual({ x: 6, y: 36 })
    expect(parabola.minPoint).toEqual({ x: 0, y: 0 })
    expect(parabola.maxPoint).toEqual({ x: -6, y: 36 })

    // Accessible fallback table is #20-clean and non-empty.
    expect(defaultResult.accessibleFallback.format).toBe('text_table')
    expect(defaultResult.accessibleFallback.columns).toEqual(['x', 'f(x) = a(x - h)^2 + k (f(x))'])
    expect(defaultResult.accessibleFallback.rows.length).toBeGreaterThanOrEqual(5)
    expect(detectMicroLabForbiddenDisclosureKeys(defaultResult.accessibleFallback)).toEqual([])

    // Parameter overrides clamp finite out-of-range values to [min, max].
    const shifted = evaluateCurveSliderPlotter(template.spec, { a: 2, h: 2, k: -99 })
    expect(shifted.resolvedParameters).toEqual({ a: 2, h: 2, k: -5 })
    expect(shifted.clampedParameterIds).toEqual(['k'])
    // At x = 2 (index 32), f(2) = 2*(2-2)^2 - 5 = -5.
    expect(shifted.curves[0]!.points[32]).toEqual({ x: 2, y: -5 })
    expect(shifted.curves[0]!.minPoint).toEqual({ x: 2, y: -5 })

    // Reject unknown parameter overrides and non-finite overrides.
    expect(() => evaluateCurveSliderPlotter(template.spec, { unknownParam: 1 })).toThrow(LearnInputValidationError)
    expect(() => evaluateCurveSliderPlotter(template.spec, { a: Number.NaN })).toThrow(LearnInputValidationError)
    expect(() => evaluateCurveSliderPlotter(template.spec, { a: Number.POSITIVE_INFINITY })).toThrow(LearnInputValidationError)
  })

  test('evaluates all unary/binary AST ops and marks mathematical discontinuities as null (never NaN/Infinity)', () => {
    const spec = {
      engine: 'curve_slider_plotter' as const,
      domain: { xMin: -2, xMax: 2 },
      xAxisLabel: 'x',
      yAxisLabel: 'y',
      sampleCount: 17, // step 0.25 -> hits x = -2, ..., 0 (index 8), ..., 2
      parameters: [
        { id: 'scale', label: 'Scale', min: 0.5, max: 2, step: 0.5, defaultValue: 1, unit: '' },
      ],
      curves: [
        {
          id: 'reciprocal',
          label: '1 / x',
          expression: {
            op: 'div' as const,
            left: { op: 'param' as const, id: 'scale' },
            right: { op: 'var' as const, name: 'x' as const },
          },
        },
        {
          id: 'log-curve',
          label: 'ln(x)',
          expression: {
            op: 'ln' as const,
            arg: { op: 'var' as const, name: 'x' as const },
          },
        },
        {
          id: 'sqrt-curve',
          label: 'sqrt(x)',
          expression: {
            op: 'sqrt' as const,
            arg: { op: 'var' as const, name: 'x' as const },
          },
        },
        {
          id: 'trig-exp-abs-neg',
          label: 'cos(sin(x)) + exp(-|x|)',
          expression: {
            op: 'add' as const,
            left: {
              op: 'cos' as const,
              arg: { op: 'sin' as const, arg: { op: 'var' as const, name: 'x' as const } },
            },
            right: {
              op: 'exp' as const,
              arg: {
                op: 'neg' as const,
                arg: { op: 'abs' as const, arg: { op: 'var' as const, name: 'x' as const } },
              },
            },
          },
        },
      ],
    }

    const result = evaluateCurveSliderPlotter(spec)
    expect(result.curves).toHaveLength(4)

    // Reciprocal: discontinuity strictly at x = 0 (index 8).
    const reciprocal = result.curves[0]!
    expect(reciprocal.points[8]).toEqual({ x: 0, y: null })
    expect(reciprocal.discontinuityCount).toBe(1)
    expect(reciprocal.finitePointCount).toBe(16)
    expect(reciprocal.points.every(pt => pt.y === null || Number.isFinite(pt.y))).toBe(true)

    // ln(x): undefined for x <= 0 (indices 0..8 -> 9 discontinuities), finite for x > 0 (8 points).
    const logCurve = result.curves[1]!
    expect(logCurve.discontinuityCount).toBe(9)
    expect(logCurve.finitePointCount).toBe(8)
    expect(logCurve.points[0]!.y).toBeNull()
    expect(logCurve.points[8]!.y).toBeNull()
    expect(logCurve.points[12]!.x).toBe(1)
    expect(logCurve.points[12]!.y).toBeCloseTo(0, 10)

    // sqrt(x): undefined for x < 0 (indices 0..7 -> 8 discontinuities), defined at x = 0 (0) and x > 0 (9 points).
    const sqrtCurve = result.curves[2]!
    expect(sqrtCurve.discontinuityCount).toBe(8)
    expect(sqrtCurve.finitePointCount).toBe(9)
    expect(sqrtCurve.points[7]!.y).toBeNull()
    expect(sqrtCurve.points[8]).toEqual({ x: 0, y: 0 })

    // trig-exp-abs-neg: at x = 0, cos(sin(0)) + exp(-|0|) = 1 + 1 = 2.
    const smoothCurve = result.curves[3]!
    expect(smoothCurve.discontinuityCount).toBe(0)
    expect(smoothCurve.points[8]!.y).toBeCloseTo(2, 10)

    // Accessible text table marks discontinuities explicitly without NaN/Infinity.
    expect(result.accessibleFallback.plainText).toContain('undefined (discontinuity)')
    expect(result.accessibleFallback.plainText).not.toMatch(/\bNaN\b|\bInfinity\b/u)

    // Overflow & fractional negative power edge cases also yield null, never NaN/Infinity.
    const allDiscontinuous = evaluateCurveSliderPlotter({
      engine: 'curve_slider_plotter',
      domain: { xMin: -2, xMax: -1 },
      xAxisLabel: 'x',
      yAxisLabel: 'y',
      sampleCount: 16,
      parameters: [],
      curves: [
        {
          id: 'neg-pow',
          label: 'x^0.5',
          expression: {
            op: 'pow',
            left: { op: 'var', name: 'x' },
            right: { op: 'const', value: 0.5 },
          },
        },
        {
          id: 'exp-overflow',
          label: 'exp(1000)',
          expression: {
            op: 'exp',
            arg: { op: 'const', value: 1000 },
          },
        },
      ],
    })
    expect(allDiscontinuous.curves[0]!.finitePointCount).toBe(0)
    expect(allDiscontinuous.curves[0]!.minPoint).toBeNull()
    expect(allDiscontinuous.curves[0]!.maxPoint).toBeNull()
    expect(allDiscontinuous.curves[1]!.finitePointCount).toBe(0)
  })

  test('enforces AST depth <= 8, AST nodes <= 48, undeclared parameter checks, and structural limits', () => {
    const makeSpecWithExpr = (expression: CurveExpressionAst) => ({
      engine: 'curve_slider_plotter' as const,
      domain: { xMin: -1, xMax: 1 },
      xAxisLabel: 'x',
      yAxisLabel: 'y',
      sampleCount: 16,
      parameters: [],
      curves: [{ id: 'c1', label: 'Curve 1', expression }],
    })

    // Depth 8 passes; depth 9 is rejected.
    const depth8 = buildNestedNegAst(CURVE_PLOTTER_LIMITS.maxAstDepth)
    expect(analyzeCurveExpressionAst(depth8).depth).toBe(8)
    expect(() => validateCurveSliderPlotterSpec(makeSpecWithExpr(depth8))).not.toThrow()

    const depth9 = buildNestedNegAst(CURVE_PLOTTER_LIMITS.maxAstDepth + 1)
    expect(analyzeCurveExpressionAst(depth9).depth).toBe(9)
    expect(() => validateCurveSliderPlotterSpec(makeSpecWithExpr(depth9))).toThrow(/depth/i)

    // 48 nodes (depth <= 8) passes; 49 nodes is rejected.
    const nodes48 = buildBalancedAddAst(CURVE_PLOTTER_LIMITS.maxAstNodes)
    expect(analyzeCurveExpressionAst(nodes48).nodes).toBe(48)
    expect(analyzeCurveExpressionAst(nodes48).depth).toBeLessThanOrEqual(8)
    expect(() => validateCurveSliderPlotterSpec(makeSpecWithExpr(nodes48))).not.toThrow()

    const nodes49 = buildBalancedAddAst(CURVE_PLOTTER_LIMITS.maxAstNodes + 1)
    expect(analyzeCurveExpressionAst(nodes49).nodes).toBe(49)
    expect(analyzeCurveExpressionAst(nodes49).depth).toBeLessThanOrEqual(8)
    expect(() => validateCurveSliderPlotterSpec(makeSpecWithExpr(nodes49))).toThrow(/node count/i)

    // Undeclared parameter reference rejected.
    expect(() => validateCurveSliderPlotterSpec(makeSpecWithExpr({ op: 'param', id: 'missing' }))).toThrow(/undeclared parameter/i)

    // Parameter id 'x' reserved for independent variable rejected.
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      parameters: [{ id: 'x', label: 'Bad', min: 0, max: 1, step: 0.1, defaultValue: 0.5, unit: '' }],
    })).toThrow(LearnInputValidationError)

    // Too many parameters (> 6), too many curves (> 4), out-of-bounds sampleCount, invalid domain.
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      sampleCount: 15,
    })).toThrow(LearnInputValidationError)
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      sampleCount: 257,
    })).toThrow(LearnInputValidationError)
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      domain: { xMin: 5, xMax: 5 },
    })).toThrow(LearnInputValidationError)
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      parameters: Array.from({ length: 7 }, (_, i) => ({
        id: `p${i}`,
        label: `Param ${i}`,
        min: 0,
        max: 10,
        step: 1,
        defaultValue: 5,
        unit: '',
      })),
    })).toThrow(LearnInputValidationError)
    expect(() => validateCurveSliderPlotterSpec({
      ...makeSpecWithExpr({ op: 'var', name: 'x' }),
      curves: Array.from({ length: 5 }, (_, i) => ({
        id: `c${i}`,
        label: `Curve ${i}`,
        expression: { op: 'var', name: 'x' },
      })),
    })).toThrow(LearnInputValidationError)
  })
})

describe('Engine 2: algorithm_stepper', () => {
  test('steps deterministically with exact diffs, navigation flags, clamping, and linear transcript fallback', () => {
    const template = getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!

    const step0 = stepAlgorithmStateMachine(template.spec, 0)
    expect(step0.currentStepIndex).toBe(0)
    expect(step0.previousStepIndex).toBeNull()
    expect(step0.wasClamped).toBe(false)
    expect(step0.canStepBack).toBe(false)
    expect(step0.canStepForward).toBe(true)
    expect(step0.diffFromPrevious.addedStateKeys).toHaveLength(3)
    expect(step0.diffFromPrevious.enteredNodeIds).toEqual(['nA'])
    expect(step0.accessibleFallback.format).toBe('linear_transcript')
    expect(step0.accessibleFallback.transcriptLines).toHaveLength(4)
    expect(detectMicroLabForbiddenDisclosureKeys(step0.accessibleFallback)).toEqual([])

    const step1 = stepAlgorithmStateMachine(template.spec, 1)
    expect(step1.currentStepIndex).toBe(1)
    expect(step1.previousStepIndex).toBe(0)
    expect(step1.canStepBack).toBe(true)
    expect(step1.canStepForward).toBe(true)
    expect(step1.diffFromPrevious.changedStateKeys.map(c => c.key)).toEqual(['queue', 'visited', 'depth'])
    expect(step1.diffFromPrevious.enteredNodeIds).toEqual(['nB', 'nC'])
    expect(step1.diffFromPrevious.exitedNodeIds).toEqual([])
    expect(step1.diffFromPrevious.activatedEdgeIds).toEqual(['eAB', 'eAC'])

    const step2 = stepAlgorithmStateMachine(template.spec, 2)
    expect(step2.diffFromPrevious.enteredNodeIds).toEqual(['nD'])
    expect(step2.diffFromPrevious.exitedNodeIds).toEqual(['nA', 'nC'])
    expect(step2.diffFromPrevious.activatedEdgeIds).toEqual(['eBD'])
    expect(step2.diffFromPrevious.deactivatedEdgeIds).toEqual(['eAB', 'eAC'])

    // Clamping out-of-range finite integer indices.
    const clampedLow = stepAlgorithmStateMachine(template.spec, -4)
    expect(clampedLow.currentStepIndex).toBe(0)
    expect(clampedLow.wasClamped).toBe(true)
    expect(clampedLow.canStepBack).toBe(false)

    const clampedHigh = stepAlgorithmStateMachine(template.spec, 99)
    expect(clampedHigh.currentStepIndex).toBe(3)
    expect(clampedHigh.wasClamped).toBe(true)
    expect(clampedHigh.canStepForward).toBe(false)

    // Non-integer / non-finite step indices are rejected fail-closed.
    expect(() => stepAlgorithmStateMachine(template.spec, 1.5)).toThrow(LearnInputValidationError)
    expect(() => stepAlgorithmStateMachine(template.spec, Number.NaN)).toThrow(LearnInputValidationError)
    expect(() => stepAlgorithmStateMachine(template.spec, Number.POSITIVE_INFINITY)).toThrow(LearnInputValidationError)
  })

  test('rejects unknown node/edge IDs, non-contiguous stepIndex, and oversized graph/state bounds', () => {
    const valid = structuredClone(getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!.spec) as any

    // Unknown activeNodeId
    const badNode = structuredClone(valid)
    badNode.steps[0].activeNodeIds.push('nUNKNOWN')
    expect(() => validateAlgorithmStepperSpec(badNode)).toThrow(/undeclared activeNodeId/i)

    // Unknown highlightedEdgeId
    const badEdge = structuredClone(valid)
    badEdge.steps[1].highlightedEdgeIds.push('eUNKNOWN')
    expect(() => validateAlgorithmStepperSpec(badEdge)).toThrow(/undeclared highlightedEdgeId/i)

    // Unknown edge endpoint
    const badEdgeTarget = structuredClone(valid)
    badEdgeTarget.edges.push({ id: 'eGhost', fromNodeId: 'nA', toNodeId: 'nGhost' })
    expect(() => validateAlgorithmStepperSpec(badEdgeTarget)).toThrow(/undeclared toNodeId/i)

    // Non-contiguous stepIndex
    const badIndex = structuredClone(valid)
    badIndex.steps[1].stepIndex = 5
    expect(() => validateAlgorithmStepperSpec(badIndex)).toThrow(/contiguous stepIndex/i)

    // Fewer than 2 steps or more than 32 steps
    const tooFewSteps = structuredClone(valid)
    tooFewSteps.steps = [tooFewSteps.steps[0]]
    expect(() => validateAlgorithmStepperSpec(tooFewSteps)).toThrow(LearnInputValidationError)

    const tooManyNodes = structuredClone(valid)
    tooManyNodes.nodes = Array.from({ length: ALGORITHM_STEPPER_LIMITS.maxNodes + 1 }, (_, i) => ({
      id: `node-${i}`,
      label: `Node ${i}`,
    }))
    tooManyNodes.edges = []
    tooManyNodes.steps = tooManyNodes.steps.map((s: any) => ({ ...s, activeNodeIds: [], highlightedEdgeIds: [] }))
    expect(() => validateAlgorithmStepperSpec(tooManyNodes)).toThrow(LearnInputValidationError)

    // Caption > 240 chars
    const longCaption = structuredClone(valid)
    longCaption.steps[0].caption = 'a'.repeat(ALGORITHM_STEPPER_LIMITS.maxCaptionLength + 1)
    expect(() => validateAlgorithmStepperSpec(longCaption)).toThrow(LearnInputValidationError)

    // State snapshot array > 16 items
    const longArray = structuredClone(valid)
    longArray.steps[0].stateSnapshot = [{ key: 'items', value: Array.from({ length: 17 }, (_, i) => i) }]
    expect(() => validateAlgorithmStepperSpec(longArray)).toThrow(LearnInputValidationError)
  })
})

describe('Engine 3: probability_bayes_simulator', () => {
  test('computes exact discrete Bayes posteriors, validates prior sum 1 ± 1e-4, and handles P(E)=0 cleanly', () => {
    const template = getDeclarativeMicroLabTemplateById('diagnostic-bayes-updater')!
    const result = evaluateProbabilityBayesSimulator(template.spec)

    expect(result.mode).toBe('discrete_bayes')
    if (result.mode !== 'discrete_bayes') throw new Error('Expected discrete_bayes')

    // P(E) = 0.02 * 0.95 + 0.98 * 0.05 = 0.019 + 0.049 = 0.068
    expect(result.evidenceImpossible).toBe(false)
    expect(result.evidenceProbability).toBeCloseTo(0.068, 12)
    expect(result.hypotheses[0]!.posterior).toBeCloseTo(0.019 / 0.068, 12)
    expect(result.hypotheses[1]!.posterior).toBeCloseTo(0.049 / 0.068, 12)
    const posteriorSum = result.hypotheses.reduce((acc, h) => acc + (h.posterior ?? 0), 0)
    expect(posteriorSum).toBeCloseTo(1, 12)
    expect(result.accessibleFallback.format).toBe('summary_table')
    expect(detectMicroLabForbiddenDisclosureKeys(result.accessibleFallback)).toEqual([])

    // Overrides update posteriors accurately.
    const updated = evaluateProbabilityBayesSimulator(template.spec, {
      priors: { 'condition-present': 0.5, 'condition-absent': 0.5 },
    })
    if (updated.mode !== 'discrete_bayes') throw new Error('Expected discrete_bayes')
    expect(updated.hypotheses[0]!.posterior).toBeCloseTo(0.95, 12)

    // Boundary check on prior sum tolerance (1 ± 1e-4).
    expect(() => evaluateProbabilityBayesSimulator(template.spec, {
      priors: { 'condition-present': 0.50005, 'condition-absent': 0.5 },
    })).not.toThrow()
    expect(() => evaluateProbabilityBayesSimulator(template.spec, {
      priors: { 'condition-present': 0.5002, 'condition-absent': 0.5 },
    })).toThrow(/sum to 1/i)

    // P(E) = 0 edge case yields posterior: null (never NaN).
    const impossible = evaluateProbabilityBayesSimulator(template.spec, {
      likelihoods: { 'condition-present': 0, 'condition-absent': 0 },
    })
    if (impossible.mode !== 'discrete_bayes') throw new Error('Expected discrete_bayes')
    expect(impossible.evidenceImpossible).toBe(true)
    expect(impossible.evidenceProbability).toBe(0)
    expect(impossible.hypotheses.every(h => h.posterior === null)).toBe(true)
    expect(impossible.accessibleFallback.plainText).toContain('undefined (P(E)=0)')
    expect(impossible.accessibleFallback.plainText).not.toContain('NaN')
  })

  test('runs 100% deterministic seeded Monte Carlo across all 4 distributions and handles degenerate cases', () => {
    const template = getDeclarativeMicroLabTemplateById('binomial-sampling-simulator')!
    const runA = evaluateProbabilityBayesSimulator(template.spec)
    const runB = evaluateProbabilityBayesSimulator(template.spec)
    const runDifferentSeed = evaluateProbabilityBayesSimulator(template.spec, { seed: 9999 })

    expect(runA).toEqual(runB)
    expect(runA).not.toEqual(runDifferentSeed)

    if (runA.mode !== 'monte_carlo_distribution') throw new Error('Expected monte_carlo_distribution')
    expect(runA.seedUsed).toBe(20261215)
    expect(runA.histogram).toHaveLength(10)
    expect(runA.histogram.reduce((acc, bin) => acc + bin.count, 0)).toBe(1000)
    // Binomial(20, 0.35) expected mean = 7.0
    expect(runA.empirical.mean).toBeGreaterThan(6.3)
    expect(runA.empirical.mean).toBeLessThan(7.7)
    const q = runA.empirical.quantiles
    expect(runA.empirical.min).toBeLessThanOrEqual(q.p05)
    expect(q.p05).toBeLessThanOrEqual(q.p25)
    expect(q.p25).toBeLessThanOrEqual(q.p50)
    expect(q.p50).toBeLessThanOrEqual(q.p75)
    expect(q.p75).toBeLessThanOrEqual(q.p95)
    expect(q.p95).toBeLessThanOrEqual(runA.empirical.max)
    expect(detectMicroLabForbiddenDisclosureKeys(runA.accessibleFallback)).toEqual([])

    // Test bernoulli, normal_clamped, and uniform distributions deterministically.
    const normalSpec = {
      engine: 'probability_bayes_simulator' as const,
      mode: 'monte_carlo_distribution' as const,
      variableLabel: 'Clamped Gaussian measurement',
      distribution: { kind: 'normal_clamped' as const, mean: 10, stdDev: 5, clampMin: 0, clampMax: 20 },
      trials: 500,
      bins: 8,
      seed: 42,
    }
    const normalRun1 = evaluateProbabilityBayesSimulator(normalSpec)
    const normalRun2 = evaluateProbabilityBayesSimulator(normalSpec)
    expect(normalRun1).toEqual(normalRun2)
    if (normalRun1.mode !== 'monte_carlo_distribution') throw new Error('Expected monte_carlo_distribution')
    expect(normalRun1.empirical.min).toBeGreaterThanOrEqual(0)
    expect(normalRun1.empirical.max).toBeLessThanOrEqual(20)
    expect(normalRun1.histogram.reduce((acc, b) => acc + b.count, 0)).toBe(500)

    const uniformRun = evaluateProbabilityBayesSimulator({
      engine: 'probability_bayes_simulator',
      mode: 'monte_carlo_distribution',
      variableLabel: 'Uniform draw',
      distribution: { kind: 'uniform', min: -5, max: 5 },
      trials: 250,
      bins: 5,
      seed: 7,
    })
    if (uniformRun.mode !== 'monte_carlo_distribution') throw new Error('Expected monte_carlo_distribution')
    expect(uniformRun.empirical.min).toBeGreaterThanOrEqual(-5)
    expect(uniformRun.empirical.max).toBeLessThanOrEqual(5)

    // Degenerate constant draws (p = 0, trials = 1) produce finite bins and zero NaNs.
    const constantBernoulli = evaluateProbabilityBayesSimulator({
      engine: 'probability_bayes_simulator',
      mode: 'monte_carlo_distribution',
      variableLabel: 'Impossible Bernoulli event',
      distribution: { kind: 'bernoulli', p: 0 },
      trials: 1,
      bins: 4,
      seed: 0,
    })
    if (constantBernoulli.mode !== 'monte_carlo_distribution') throw new Error('Expected monte_carlo_distribution')
    expect(constantBernoulli.empirical.mean).toBe(0)
    expect(constantBernoulli.empirical.variance).toBe(0)
    expect(constantBernoulli.histogram.reduce((acc, b) => acc + b.count, 0)).toBe(1)
    expect(constantBernoulli.accessibleFallback.plainText).not.toContain('NaN')

    // Reject oversized trials/bins and invalid seeds.
    expect(() => validateProbabilityBayesSimulatorSpec({
      ...normalSpec,
      trials: PROBABILITY_SIMULATOR_LIMITS.maxTrials + 1,
    })).toThrow(LearnInputValidationError)
    expect(() => validateProbabilityBayesSimulatorSpec({
      ...normalSpec,
      bins: PROBABILITY_SIMULATOR_LIMITS.maxBins + 1,
    })).toThrow(LearnInputValidationError)
    expect(() => validateProbabilityBayesSimulatorSpec({
      ...normalSpec,
      seed: -1,
    })).toThrow(LearnInputValidationError)
  })
})

describe('Strict security schemas, Learn Standard #20 isolation & ADR-0009 provenance', () => {
  test('rejects unknown fields, model-defined actions, executable strings, HTML/script, and non-finite numbers', () => {
    const withUnknownRoot = cloneTemplate('quadratic-vertex-explorer')
    withUnknownRoot.actions = ['execute_shell']
    expect(() => validateMicroLabTemplateEnvelope(withUnknownRoot)).toThrow(LearnInputValidationError)

    const withUnknownSpecField = cloneTemplate('quadratic-vertex-explorer')
    ;(withUnknownSpecField.spec as Record<string, unknown>).onClick = 'alert(1)'
    expect(() => validateMicroLabTemplateEnvelope(withUnknownSpecField)).toThrow(LearnInputValidationError)

    const unsafePayloads = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'eval("2+2")',
      'new Function("return 1")',
      'Function("return 1")',
      'window.location.href',
      'bad ${template}',
      'hidden\u202Ebidi',
      'ctrl\u0007char',
    ]
    for (const bad of unsafePayloads) {
      expect(isSafeMicroLabText(bad)).toBe(false)
      const mutated = cloneTemplate('quadratic-vertex-explorer')
      mutated.summary = `Safe prefix ${bad} suffix`
      expect(() => validateMicroLabTemplateEnvelope(mutated)).toThrow(LearnInputValidationError)
    }

    // Non-finite numbers rejected.
    const nanDomain = cloneTemplate('quadratic-vertex-explorer')
    ;((nanDomain.spec as Record<string, unknown>).domain as Record<string, unknown>).xMin = Number.NaN
    expect(() => validateMicroLabTemplateEnvelope(nanDomain)).toThrow(LearnInputValidationError)

    const infParam = cloneTemplate('quadratic-vertex-explorer')
    ;(((infParam.spec as Record<string, unknown>).parameters as Array<Record<string, unknown>>)[0]!).max = Number.POSITIVE_INFINITY
    expect(() => validateMicroLabTemplateEnvelope(infParam)).toThrow(LearnInputValidationError)

    // URL validation rejects HTTP, localhost, credentials, fragments, and IPv4.
    expect(isValidMicroLabHttpsUrl('https://open.example.org/book')).toBe(true)
    expect(isValidMicroLabHttpsUrl('http://open.example.org/book')).toBe(false)
    expect(isValidMicroLabHttpsUrl('https://user:pass@open.example.org/book')).toBe(false)
    expect(isValidMicroLabHttpsUrl('https://open.example.org/book#frag')).toBe(false)
    expect(isValidMicroLabHttpsUrl('https://localhost/book')).toBe(false)
    expect(isValidMicroLabHttpsUrl('https://127.0.0.1/book')).toBe(false)
  })

  test('detectMicroLabForbiddenDisclosureKeys and validators reject all Learn #20 forbidden keys, embedded JSON, obfuscated keys, and cycles', () => {
    const requiredForbiddenKeys = [
      'answerKey',
      'expectedAnswer',
      'rubric',
      'rubricCriteria',
      'scoringWeights',
      'tolerance',
      'passingScorePercent',
      'masteryFormula',
    ] as const

    for (const forbiddenKey of requiredForbiddenKeys) {
      // 1. Direct nested object key detection
      const nestedPayload = { spec: { nested: { [forbiddenKey]: 'secret' } } }
      const violations = detectMicroLabForbiddenDisclosureKeys(nestedPayload)
      expect(violations.length).toBeGreaterThan(0)
      expect(violations[0]!.kind).toBe('forbidden_key')

      // 2. Envelope validator rejects it fail-closed
      const badEnvelope = cloneTemplate('quadratic-vertex-explorer')
      badEnvelope[forbiddenKey] = 'secret'
      expect(() => validateMicroLabTemplateEnvelope(badEnvelope)).toThrow(LearnInputValidationError)

      // 3. Embedded in algorithm_stepper stateSnapshot { key: forbiddenKey, value: ... }
      const badStateSnapshot = cloneTemplate('bfs-queue-traversal')
      ;((badStateSnapshot.spec as any).steps[0].stateSnapshot as Array<Record<string, unknown>>).push({
        key: forbiddenKey,
        value: 42,
      })
      expect(detectMicroLabForbiddenDisclosureKeys(badStateSnapshot).length).toBeGreaterThan(0)
      expect(() => validateMicroLabTemplateEnvelope(badStateSnapshot)).toThrow(LearnInputValidationError)

      // 4. Embedded in serialized string token
      expect(detectMicroLabForbiddenDisclosureKeys({ caption: `Check ${forbiddenKey}: 95` }).length).toBeGreaterThan(0)
    }

    // Zero-width format obfuscation cannot bypass detection.
    expect(detectMicroLabForbiddenDisclosureKeys({ ['rubric\u200BCriteria']: ['x'] }).length).toBeGreaterThan(0)

    // Embedded JSON string inside fallback/caption is recursively scanned.
    expect(detectMicroLabForbiddenDisclosureKeys({
      caption: 'Note {"scoringWeights":{"clarity":0.6}}',
    }).length).toBeGreaterThan(0)

    // Circular reference & deep nesting fail closed.
    const cyclic: Record<string, unknown> = { label: 'loop' }
    cyclic.self = cyclic
    const cycleViolations = detectMicroLabForbiddenDisclosureKeys(cyclic)
    expect(cycleViolations.some(v => v.kind === 'circular_reference')).toBe(true)
    expect(() => assertMicroLabStandard20Clean(cyclic)).toThrow(LearnInputValidationError)

    let deep: Record<string, unknown> = { leaf: 'ok' }
    for (let i = 0; i < 30; i++) {
      deep = { child: deep }
    }
    const depthViolations = detectMicroLabForbiddenDisclosureKeys(deep)
    expect(depthViolations.some(v => v.kind === 'max_depth_exceeded')).toBe(true)
  })

  test('enforces ADR-0009 provenance invariants (awardsMastery: false, T0/T1 rightsDependent, T2 label)', () => {
    // awardsMastery: true is strictly rejected.
    const awarding = cloneTemplate('quadratic-vertex-explorer')
    awarding.awardsMastery = true
    expect(() => validateMicroLabTemplateEnvelope(awarding)).toThrow(LearnInputValidationError)

    // T0 or T1 without rightsDependent: true or without sourceDependencies is rejected.
    const t0NoRights = cloneTemplate('quadratic-vertex-explorer')
    t0NoRights.provenanceTier = 'T0'
    t0NoRights.provenanceLabel = MICROLAB_T0_PROVENANCE_LABEL
    expect(() => validateMicroLabTemplateEnvelope(t0NoRights)).toThrow(LearnInputValidationError)

    const t1EmptyDeps = cloneTemplate('quadratic-vertex-explorer')
    t1EmptyDeps.provenanceTier = 'T1'
    t1EmptyDeps.provenanceLabel = MICROLAB_T1_PROVENANCE_LABEL
    t1EmptyDeps.rightsDependent = true
    t1EmptyDeps.sourceDependencies = []
    expect(() => validateMicroLabTemplateEnvelope(t1EmptyDeps)).toThrow(LearnInputValidationError)

    // T2 with wrong provenanceLabel is rejected.
    const wrongT2Label = cloneTemplate('quadratic-vertex-explorer')
    wrongT2Label.provenanceLabel = 'verified textbook'
    expect(() => validateMicroLabTemplateEnvelope(wrongT2Label)).toThrow(LearnInputValidationError)

    // Valid T0 and T1 rights-dependent envelopes pass.
    expect(() => buildRightsDependentTemplate('T0')).not.toThrow()
    expect(() => buildRightsDependentTemplate('T1')).not.toThrow()
  })
})

describe('G-01 Canonical rights-withdrawal fail-closed projection (projectPublicMicroLabTemplate)', () => {
  test('projects available templates cleanly with allowlisted fields and initial accessibleFallback', () => {
    const t1Template = buildRightsDependentTemplate('T1', 'bfs-queue-traversal')
    const projected = projectPublicMicroLabTemplate(t1Template, [
      'https://unrelated-withdrawn.example.org/book',
    ])

    expect(projected.availability).toBe('available')
    expect(projected.awardsMastery).toBe(false)
    expect(projected.provenanceTier).toBe('T1')
    expect(projected.provenanceLabel).toBe(MICROLAB_T1_PROVENANCE_LABEL)
    expect(projected.withdrawnSourceCount).toBe(0)
    expect(projected.suppressionNotice).toBeNull()
    expect(projected.summary).toBe(t1Template.summary)
    expect(projected.sourceDependencies).toHaveLength(2)
    expect(projected.spec).not.toBeNull()
    expect(projected.accessibleFallback).not.toBeNull()
    expect(projected.accessibleFallback?.format).toBe('linear_transcript')
    expect(detectMicroLabForbiddenDisclosureKeys(projected)).toEqual([])

    const allPublic = listPublicMicroLabTemplates()
    expect(allPublic).toHaveLength(4)
    expect(allPublic.every(item => item.availability === 'available' && item.spec !== null && item.accessibleFallback !== null)).toBe(true)
  })

  test('fails closed on normalized canonical URL withdrawal — nulls spec, accessibleFallback, summary, and sourceDependencies', () => {
    const t0Template = buildRightsDependentTemplate('T0', 'bfs-queue-traversal')
    // Withdraw via normalized variant (uppercase scheme/host, stripped trailing slash).
    const withdrawnSet = new Set([
      'HTTPS://OPEN-ALGORITHMS.EXAMPLE.ORG/chapters/bfs-traversal',
    ])

    const suppressed = projectPublicMicroLabTemplate(t0Template, withdrawnSet)

    expect(suppressed.availability).toBe('source_withdrawn_suppressed')
    expect(suppressed.awardsMastery).toBe(false)
    expect(suppressed.withdrawnSourceCount).toBe(1)
    expect(suppressed.suppressionNotice).toBe(MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(suppressed.spec).toBeNull()
    expect(suppressed.accessibleFallback).toBeNull()
    expect(suppressed.summary).toBeNull()
    expect(suppressed.sourceDependencies).toEqual([])

    // Serialized output must leak ZERO withdrawn URLs, attributions, or fallback transcripts.
    const serialized = JSON.stringify(suppressed)
    expect(serialized).not.toContain('open-algorithms.example.org')
    expect(serialized).not.toContain('Open Algorithms Collective')
    expect(serialized).not.toContain('Initialize the FIFO queue')
    expect(serialized).not.toContain('Step 1/4')
    expect(detectMicroLabForbiddenDisclosureKeys(suppressed)).toEqual([])

    // Also suppresses T2 templates that declare a rights-dependent source dependency.
    const t2RightsDependent = buildRightsDependentTemplate('T2', 'diagnostic-bayes-updater')
    const suppressedT2 = projectPublicMicroLabTemplate(t2RightsDependent, [
      'https://open-algorithms.example.org/chapters/queues?v=2',
    ])
    expect(suppressedT2.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedT2.spec).toBeNull()
    expect(suppressedT2.accessibleFallback).toBeNull()
    expect(suppressedT2.provenanceLabel).toBe(MICROLAB_T2_PROVENANCE_LABEL)
  })

  test('Stage 0 regressions: queryless tombstones suppress query-bearing deps, sorted query params match, and fragments/default ports match', () => {
    const t0Template = buildRightsDependentTemplate('T0', 'bfs-queue-traversal')

    // 1. Query-stripped canonical tombstone must suppress query-bearing dependency `?v=2`.
    const suppressedByQueryless = projectPublicMicroLabTemplate(t0Template, [
      'https://open-algorithms.example.org/chapters/queues',
    ])
    expect(suppressedByQueryless.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedByQueryless.withdrawnSourceCount).toBe(1)
    expect(suppressedByQueryless.spec).toBeNull()
    expect(suppressedByQueryless.accessibleFallback).toBeNull()

    // 2. Fragment and explicit default port `:443` on withdrawn URL suppress cleanly.
    const suppressedByPortFragment = projectPublicMicroLabTemplate(t0Template, [
      'https://open-algorithms.example.org:443/chapters/queues#section-2',
    ])
    expect(suppressedByPortFragment.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedByPortFragment.spec).toBeNull()

    // 3. Reordered query parameters (`?b=2&a=1` vs `?a=1&b=2`) match cleanly.
    const multiQueryTemplate = {
      ...t0Template,
      sourceDependencies: [
        {
          canonicalUrl: 'https://open-algorithms.example.org/chapters/queues?a=1&b=2',
          license: 'CC-BY-4.0',
          attribution: 'Open Algorithms Collective',
        },
      ],
    }
    const suppressedByReorderedQuery = projectPublicMicroLabTemplate(multiQueryTemplate, [
      'https://open-algorithms.example.org/chapters/queues?b=2&a=1',
    ])
    expect(suppressedByReorderedQuery.availability).toBe('source_withdrawn_suppressed')
    expect(suppressedByReorderedQuery.spec).toBeNull()
  })

  test('Stage 0 regressions: subnormal Monte Carlo bounds, subnormal Bayes prior overflow, null Monte Carlo overrides, and pow 0^0/0^-1/10^1000', () => {
    // 1. Subnormal uniform span must never yield NaN bin indices or drop trials.
    const subnormalMc = evaluateProbabilityBayesSimulator({
      engine: 'probability_bayes_simulator',
      mode: 'monte_carlo_distribution',
      variableLabel: 'Subnormal uniform span',
      distribution: { kind: 'uniform', min: 0, max: Number.MIN_VALUE },
      trials: 128,
      bins: 32,
      seed: 42,
    })
    expect(subnormalMc.mode).toBe('monte_carlo_distribution')
    if (subnormalMc.mode === 'monte_carlo_distribution') {
      const totalCount = subnormalMc.histogram.reduce((sum, bin) => sum + bin.count, 0)
      expect(totalCount).toBe(128)
      expect(subnormalMc.histogram.every(bin => Number.isFinite(bin.count) && Number.isFinite(bin.relativeFrequency))).toBe(true)
    }

    // 2. Explicit null Monte Carlo override must fail validation instead of silently falling back.
    expect(() => evaluateProbabilityBayesSimulator({
      engine: 'probability_bayes_simulator',
      mode: 'monte_carlo_distribution',
      variableLabel: 'Null override guard',
      distribution: { kind: 'bernoulli', p: 0.5 },
      trials: 64,
      bins: 8,
      seed: 7,
    }, { trials: null as unknown as number })).toThrow()

    // 3. Subnormal discrete Bayes prior must emit null (never Infinity) for bayesFactorVsPrior.
    const subnormalBayes = evaluateProbabilityBayesSimulator({
      engine: 'probability_bayes_simulator',
      mode: 'discrete_bayes',
      evidenceLabel: 'Rare signal',
      hypotheses: [
        { id: 'h1', label: 'Baseline', prior: 1, likelihood: 0 },
        { id: 'h2', label: 'Rare', prior: 1e-320, likelihood: 1 },
      ],
    })
    expect(subnormalBayes.mode).toBe('discrete_bayes')
    if (subnormalBayes.mode === 'discrete_bayes') {
      const rare = subnormalBayes.hypotheses.find(h => h.id === 'h2')
      expect(rare?.posterior).toBe(1)
      expect(rare?.bayesFactorVsPrior).toBeNull()
    }

    // 4. Curve plotter pow edge cases: 0^0, 0^(-1), (-1)^0.5, and 10^1000 must all return null.
    const powResult = evaluateCurveSliderPlotter({
      engine: 'curve_slider_plotter',
      domain: { xMin: 0, xMax: 1 },
      xAxisLabel: 'x',
      yAxisLabel: 'y',
      sampleCount: 16,
      parameters: [],
      curves: [
        {
          id: 'zero-pow-zero',
          label: '0^0',
          expression: { op: 'pow', left: { op: 'const', value: 0 }, right: { op: 'const', value: 0 } },
        },
        {
          id: 'zero-pow-neg',
          label: '0^-1',
          expression: { op: 'pow', left: { op: 'const', value: 0 }, right: { op: 'const', value: -1 } },
        },
        {
          id: 'neg-pow-half',
          label: '(-1)^0.5',
          expression: { op: 'pow', left: { op: 'const', value: -1 }, right: { op: 'const', value: 0.5 } },
        },
        {
          id: 'overflow-pow',
          label: '10^1000',
          expression: { op: 'pow', left: { op: 'const', value: 10 }, right: { op: 'const', value: 1000 } },
        },
      ],
    })
    for (const curve of powResult.curves) {
      expect(curve.points.every(pt => pt.y === null)).toBe(true)
    }
  })

  test('Astra P1 #20 regressions: rejects criteria/weights/tolerances and colon-delimited correct-answer leaks in public projections while allowing benign educational prose', () => {
    const baseTemplate = getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!
    if (baseTemplate.spec.engine !== 'algorithm_stepper') throw new Error('Expected algorithm_stepper')
    const stepperSpec = baseTemplate.spec

    const withCaption = (caption: string) => ({
      ...baseTemplate,
      spec: {
        ...stepperSpec,
        steps: stepperSpec.steps.map((step, idx) =>
          idx === 0 ? { ...step, caption } : step,
        ),
      },
    })

    // 1. Colon/equals-delimited correct-answer disclosures must fail closed in public projection.
    expect(() => projectPublicMicroLabTemplate(withCaption('Correct answer: B'))).toThrow()
    expect(() => projectPublicMicroLabTemplate(withCaption('The correct choice = Option 2'))).toThrow()

    // 2. Serialized JSON / escaped JSON / key=value criteria, weights, and tolerances must fail closed.
    expect(() => projectPublicMicroLabTemplate(
      withCaption('{"criteria":["must cite natural frequencies"],"weights":[100]}'),
    )).toThrow()
    expect(() => projectPublicMicroLabTemplate(
      withCaption('debug \\"criteria\\": [\\"secret\\"]'),
    )).toThrow()
    expect(() => projectPublicMicroLabTemplate(
      withCaption('{"tolerances":{"abs":0.05}}'),
    )).toThrow()
    expect(() => projectPublicMicroLabTemplate(
      withCaption('criteria=hidden_rubric_weight'),
    )).toThrow()
    expect(() => projectPublicMicroLabTemplate(
      withCaption('weights=100'),
    )).toThrow()
    expect(() => projectPublicMicroLabTemplate(
      withCaption('tolerances=0.01'),
    )).toThrow()

    // 3. Structural object keys `criteria`, `weights`, and `tolerances` must be flagged by the guard.
    expect(detectMicroLabForbiddenDisclosureKeys({ criteria: ['secret'] })).not.toEqual([])
    expect(detectMicroLabForbiddenDisclosureKeys({ weights: [100] })).not.toEqual([])
    expect(detectMicroLabForbiddenDisclosureKeys({ tolerances: { abs: 0.05 } })).not.toEqual([])

    // 4. Benign educational prose using ordinary filtering criteria or graph weights remains allowed.
    const benignProjection = projectPublicMicroLabTemplate(
      withCaption('Filter nodes by these criteria: unvisited neighbors ordered by edge weights: u to v.'),
    )
    expect(benignProjection.availability).toBe('available')
    expect(benignProjection.accessibleFallback?.plainText).toContain('Filter nodes by these criteria')
    expect(detectMicroLabForbiddenDisclosureKeys(benignProjection)).toEqual([])
  })
})
