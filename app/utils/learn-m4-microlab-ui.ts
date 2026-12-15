import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  MICROLAB_PROVENANCE_LABELS,
  MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
  PROBABILITY_SIMULATOR_LIMITS,
  assertMicroLabStandard20Clean,
  detectMicroLabForbiddenDisclosureKeys,
  evaluateCurveSliderPlotter,
  evaluateProbabilityBayesSimulator,
  isSafeMicroLabText,
  normalizeMicroLabCanonicalUrl,
  projectPublicMicroLabTemplate,
  stepAlgorithmStateMachine,
  type AlgorithmStepperEvaluation,
  type AlgorithmStepperSpec,
  type CurveSliderPlotterEvaluation,
  type CurveSliderPlotterSpec,
  type DiscreteBayesEvaluation,
  type MicroLabEngineKind,
  type MicroLabProvenanceTier,
  type MonteCarloEvaluation,
  type ProbabilityBayesSimulatorEvaluation,
  type ProbabilityBayesSimulatorOverrides,
  type ProbabilityBayesSimulatorSpec,
  type PublicMicroLabTemplate,
} from '#shared/learn-m4-microlabs'
import { LearnInputValidationError } from '#shared/learn-v2-errors'

export const MICROLAB_UNGRADED_LABEL = 'Ungraded interactive lab' as const
export const MICROLAB_FOOTER_EXPLORATION_NOTE = 'For exploration only — interactive practice does not affect your study checks.' as const
export const MICROLAB_DEFAULT_SUBJECT_TITLE = 'Interactive lab' as const

export type MicroLabUiLifecycle =
  | 'disabled'
  | 'suppressed'
  | 'empty'
  | 'unavailable'
  | 'pending_access'
  | 'ready'

export type MicroLabUnavailableReason =
  | 'disclosure_rejected'
  | 'invalid_envelope'
  | 'evaluation_error'

export interface SafeMicroLabProjectionResult {
  readonly status: 'empty' | 'suppressed' | 'ready' | 'rejected'
  readonly template: PublicMicroLabTemplate | null
  readonly unavailableReason: MicroLabUnavailableReason | null
  readonly message: string | null
}

const PUBLIC_PROJECTION_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'labId',
  'objectiveKey',
  'engine',
  'title',
  'summary',
  'provenanceTier',
  'provenanceLabel',
  'awardsMastery',
  'rightsDependent',
  'availability',
  'withdrawnSourceCount',
  'suppressionNotice',
  'sourceDependencies',
  'spec',
  'accessibleFallback',
])

const SUPPRESSED_SAFE_ENGINE_SET: ReadonlySet<string> = new Set<MicroLabEngineKind>([
  'curve_slider_plotter',
  'algorithm_stepper',
  'probability_bayes_simulator',
])

const PROVENANCE_TIER_SET: ReadonlySet<string> = new Set<MicroLabProvenanceTier>(['T0', 'T1', 'T2'])

export const MICROLAB_PROVENANCE_BADGE_META = Object.freeze({
  T0: {
    tier: 'T0' as const,
    shortLabel: `T0 · ${MICROLAB_PROVENANCE_LABELS.T0}`,
    dotClass: 'bg-green-700 dark:bg-green-400',
    note: 'Verified against pinned T0 study material in your folder.',
  },
  T1: {
    tier: 'T1' as const,
    shortLabel: 'T1 · Attributed web source',
    dotClass: 'bg-[var(--learn-attention)]',
    note: `Attributed external reference (${MICROLAB_PROVENANCE_LABELS.T1}).`,
  },
  T2: {
    tier: 'T2' as const,
    shortLabel: `T2 · ${MICROLAB_PROVENANCE_LABELS.T2}`,
    dotClass: 'bg-muted-foreground',
    note: `Built-in interactive practice model (T2 · ${MICROLAB_PROVENANCE_LABELS.T2}). Intended for ungraded conceptual exploration.`,
  },
})

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

export function formatMicroLabNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return 'undefined'
  const clean = normalizeZero(value)
  if (Math.abs(clean) >= 1e5 || (clean !== 0 && Math.abs(clean) < 1e-3)) {
    return clean.toExponential(2)
  }
  return Number(clean.toFixed(maxDecimals)).toString()
}

export function formatAlgorithmStateValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === null ? 'null' : String(item))).join(', ')}]`
  }
  return value === null ? 'null' : String(value)
}

export function computeNextDeterministicSeed(currentSeed: number): number {
  const safeCurrent = Number.isInteger(currentSeed) && currentSeed >= 0
    ? currentSeed >>> 0
    : 20261215
  let next = ((Math.imul(safeCurrent, 1664525) + 1013904223) >>> 0) % 99_999_999
  if (next < 1000) next += 20261
  if (next === safeCurrent) {
    next = (next + 7919) % 99_999_999
  }
  return next
}

/**
 * Collects all learner-visible strings across primary and secondary fields so
 * Learn Standard #20 scanning also catches split-across-field payload leaks.
 */
function collectVisibleStrings(value: unknown, bucket: string[], seen = new WeakSet<object>(), depth = 0): void {
  if (depth > 24 || value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.length > 0) bucket.push(trimmed)
    return
  }
  if (typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      collectVisibleStrings(item, bucket, seen, depth + 1)
    }
    return
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    // Skip internal structural discriminators that are never concatenated into prose
    if (key === 'contractVersion' || key === 'op' || key === 'format') continue
    collectVisibleStrings(entry, bucket, seen, depth + 1)
  }
}

export function assertCombinedMicroLabStandard20Clean(payload: unknown, label: string): void {
  assertMicroLabStandard20Clean(payload, label)
  const visibleStrings: string[] = []
  collectVisibleStrings(payload, visibleStrings)
  if (visibleStrings.length > 1) {
    // Check adjacent pairs as well as full concatenation to catch split-across-field disclosures
    const combinedSpaced = visibleStrings.join(' ')
    assertMicroLabStandard20Clean(combinedSpaced, `${label} (combined visible text)`)
    for (let i = 0; i < visibleStrings.length - 1; i++) {
      const pairJoined = `${visibleStrings[i]!} ${visibleStrings[i + 1]!}`
      assertMicroLabStandard20Clean(pairJoined, `${label} (adjacent fields)`)
    }
  }
}

export function validateSecondaryDisplayText(
  value: string | null | undefined,
  fallback: string,
): { readonly ok: boolean, readonly text: string } {
  if (value === null || value === undefined) {
    return { ok: true, text: fallback }
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { ok: true, text: fallback }
  }
  if (!isSafeMicroLabText(trimmed) || detectMicroLabForbiddenDisclosureKeys(trimmed).length > 0) {
    return { ok: false, text: fallback }
  }
  return { ok: true, text: trimmed }
}

function computeOpaqueDigestHex(canonical: string): string {
  // Deterministic 128-bit (4 x 32-bit) FNV/Avalanche digest: strictly opaque,
  // zero raw input substrings retained, module-load-pure (no Node crypto).
  let h1 = 0x811C9DC5
  let h2 = 0x9E3779B9
  let h3 = 0x243F6A88
  let h4 = 0xB7E15162
  for (let i = 0; i < canonical.length; i++) {
    const code = canonical.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ (code + ((i & 0xFF) << 1)), 0x85EBCA6B)
    h3 = Math.imul((h3 + code) ^ (h1 >>> 13), 0xC2B2AE35)
    h4 = Math.imul(h4 ^ ((code << 7) ^ (h2 >>> 11) ^ i), 0x27D4EB2D)
  }
  const len = canonical.length
  h1 = Math.imul(h1 ^ len, 0x85EBCA6B) >>> 0
  h2 = Math.imul(h2 ^ (len << 3), 0xC2B2AE35) >>> 0
  h3 = Math.imul(h3 ^ (h1 >>> 16), 0x01000193) >>> 0
  h4 = Math.imul(h4 ^ (h2 >>> 15), 0x27D4EB2D) >>> 0
  return `mlfp_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${h3.toString(16).padStart(8, '0')}${h4.toString(16).padStart(8, '0')}`
}

/**
 * Produces a canonical, deterministic opaque content digest over the FULL
 * execution-relevant template content (not just `labId`), so same-`labId`
 * revisions trigger epoch invalidation and clean rehydration while retaining
 * ZERO raw template strings, captions, or source attribution.
 */
export function computeMicroLabTemplateFingerprint(input: unknown): string {
  const activeAncestors = new WeakSet<object>()

  function canonicalize(value: unknown, depth: number): string {
    if (depth > 28) return '"[depth-limit]"'
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'boolean') return value ? 'true' : 'false'
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return `"num:${String(value)}"`
      return String(normalizeZero(value))
    }
    if (typeof value === 'string') return JSON.stringify(value)
    if (typeof value !== 'object') return JSON.stringify(String(value))

    if (activeAncestors.has(value)) return '"[circular]"'
    activeAncestors.add(value)
    try {
      if (Array.isArray(value)) {
        return `[${value.map(item => canonicalize(item, depth + 1)).join(',')}]`
      }
      const record = value as Record<string, unknown>
      const keys = Object.keys(record).sort()
      const entries = keys.map(key => `${JSON.stringify(key)}:${canonicalize(record[key], depth + 1)}`)
      return `{${entries.join(',')}}`
    }
    finally {
      activeAncestors.delete(value)
    }
  }

  return computeOpaqueDigestHex(canonicalize(input, 0))
}

export function normalizeWithdrawnUrlList(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): readonly string[] {
  if (!withdrawnCanonicalUrls) return []
  const normalized = new Set<string>()
  for (const raw of withdrawnCanonicalUrls) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    normalized.add(normalizeMicroLabCanonicalUrl(trimmed))
  }
  return [...normalized].sort()
}

function buildCleanSuppressedProjection(raw: Record<string, unknown>): PublicMicroLabTemplate | null {
  for (const key of Object.keys(raw)) {
    if (!PUBLIC_PROJECTION_ALLOWED_KEYS.has(key)) return null
  }
  if (raw.contractVersion !== LEARN_M4_MICROLAB_CONTRACT_VERSION) return null
  if (raw.awardsMastery !== false) return null
  if (typeof raw.labId !== 'string' || raw.labId.trim().length === 0 || !isSafeMicroLabText(raw.labId)) return null
  if (typeof raw.objectiveKey !== 'string' || raw.objectiveKey.trim().length === 0 || !isSafeMicroLabText(raw.objectiveKey)) return null
  if (typeof raw.title !== 'string' || raw.title.trim().length < 3 || !isSafeMicroLabText(raw.title)) return null
  if (typeof raw.engine !== 'string' || !SUPPRESSED_SAFE_ENGINE_SET.has(raw.engine)) return null
  if (typeof raw.provenanceTier !== 'string' || !PROVENANCE_TIER_SET.has(raw.provenanceTier)) return null
  if (typeof raw.rightsDependent !== 'boolean') return null

  const tier = raw.provenanceTier as MicroLabProvenanceTier
  const expectedProvenanceLabel = MICROLAB_PROVENANCE_LABELS[tier]
  if (raw.provenanceLabel !== undefined && raw.provenanceLabel !== expectedProvenanceLabel) {
    return null
  }

  const rawCount = typeof raw.withdrawnSourceCount === 'number' && Number.isInteger(raw.withdrawnSourceCount) && raw.withdrawnSourceCount > 0
    ? raw.withdrawnSourceCount
    : 1

  const clean: PublicMicroLabTemplate = {
    contractVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    labId: raw.labId,
    objectiveKey: raw.objectiveKey,
    engine: raw.engine as MicroLabEngineKind,
    title: raw.title,
    summary: null,
    provenanceTier: tier,
    provenanceLabel: expectedProvenanceLabel,
    awardsMastery: false,
    rightsDependent: raw.rightsDependent,
    availability: 'source_withdrawn_suppressed',
    withdrawnSourceCount: rawCount,
    suppressionNotice: MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
    sourceDependencies: [],
    spec: null,
    accessibleFallback: null,
  }
  assertCombinedMicroLabStandard20Clean(clean, 'Suppressed micro-lab projection')
  return clean
}

/**
 * Validates and projects any incoming micro-lab template (raw `MicroLabTemplateEnvelope`
 * or server-projected `PublicMicroLabTemplate`) strictly through `shared/learn-m4-microlabs.ts`,
 * enforcing Learn Standard #20 isolation and fail-closed canonical rights withdrawal.
 */
export function projectSafeMicroLabEnvelope(
  input: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null,
): SafeMicroLabProjectionResult {
  if (input === null || input === undefined) {
    return {
      status: 'empty',
      template: null,
      unavailableReason: null,
      message: null,
    }
  }

  // First check Learn Standard #20 across raw input and combined text fields
  try {
    assertCombinedMicroLabStandard20Clean(input, 'Micro-lab envelope')
  }
  catch {
    return {
      status: 'rejected',
      template: null,
      unavailableReason: 'disclosure_rejected',
      message: 'This interactive lab could not be verified for safe display and has been withheld.',
    }
  }

  if (!isPlainRecord(input)) {
    return {
      status: 'rejected',
      template: null,
      unavailableReason: 'invalid_envelope',
      message: 'This interactive lab definition is malformed and cannot be opened.',
    }
  }

  const withdrawnList = withdrawnCanonicalUrls ?? undefined

  try {
    // Support already-projected PublicMicroLabTemplate DTOs as well as raw envelopes
    if (Object.hasOwn(input, 'availability')) {
      for (const key of Object.keys(input)) {
        if (!PUBLIC_PROJECTION_ALLOWED_KEYS.has(key)) {
          throw new LearnInputValidationError(`Unexpected key "${key}" on public micro-lab projection`)
        }
      }

      if (input.availability === 'source_withdrawn_suppressed') {
        const cleanSuppressed = buildCleanSuppressedProjection(input)
        if (!cleanSuppressed) {
          return {
            status: 'rejected',
            template: null,
            unavailableReason: 'invalid_envelope',
            message: 'This interactive lab definition is malformed and cannot be opened.',
          }
        }
        return {
          status: 'suppressed',
          template: cleanSuppressed,
          unavailableReason: null,
          message: null,
        }
      }

      if (input.availability !== 'available') {
        return {
          status: 'rejected',
          template: null,
          unavailableReason: 'invalid_envelope',
          message: 'This interactive lab definition has an unsupported availability state.',
        }
      }

      // Reconstruct canonical envelope and run full shared validation + live rights check
      const reconstructedEnvelope = {
        contractVersion: input.contractVersion,
        labId: input.labId,
        objectiveKey: input.objectiveKey,
        title: input.title,
        summary: input.summary,
        provenanceTier: input.provenanceTier,
        provenanceLabel: input.provenanceLabel,
        awardsMastery: input.awardsMastery,
        rightsDependent: input.rightsDependent,
        sourceDependencies: input.sourceDependencies,
        spec: input.spec,
      }
      const projected = projectPublicMicroLabTemplate(reconstructedEnvelope, withdrawnList)
      if (input.engine !== undefined && input.engine !== projected.engine) {
        return {
          status: 'rejected',
          template: null,
          unavailableReason: 'invalid_envelope',
          message: 'This interactive lab engine declaration did not match its specification.',
        }
      }
      assertCombinedMicroLabStandard20Clean(projected, 'Projected micro-lab')
      return {
        status: projected.availability === 'source_withdrawn_suppressed' ? 'suppressed' : 'ready',
        template: projected,
        unavailableReason: null,
        message: null,
      }
    }

    const projected = projectPublicMicroLabTemplate(input, withdrawnList)
    assertCombinedMicroLabStandard20Clean(projected, 'Projected micro-lab')
    return {
      status: projected.availability === 'source_withdrawn_suppressed' ? 'suppressed' : 'ready',
      template: projected,
      unavailableReason: null,
      message: null,
    }
  }
  catch (error) {
    const isStandard20 = error instanceof Error && error.message.includes('Learn Standard #20')
    return {
      status: 'rejected',
      template: null,
      unavailableReason: isStandard20 ? 'disclosure_rejected' : 'invalid_envelope',
      message: isStandard20
        ? 'This interactive lab could not be verified for safe display and has been withheld.'
        : 'This interactive lab definition could not be validated and has been withheld.',
    }
  }
}

/**
 * Direct typed delegators to `shared/learn-m4-microlabs.ts` evaluators (zero duplicated math).
 */
export function evaluateAlgorithmStepper(
  spec: AlgorithmStepperSpec,
  stepIndex: number,
): AlgorithmStepperEvaluation {
  return stepAlgorithmStateMachine(spec, stepIndex)
}

export function evaluateProbabilitySimulator(
  spec: ProbabilityBayesSimulatorSpec,
  overrides?: ProbabilityBayesSimulatorOverrides,
): ProbabilityBayesSimulatorEvaluation {
  return evaluateProbabilityBayesSimulator(spec, overrides)
}

export { evaluateCurveSliderPlotter }

// ============================================================================
// Pure SVG Geometry Helpers (Zero Mathematical Engine Duplication)
// ============================================================================

export interface CurvePlotTick {
  readonly value: number
  readonly label: string
  readonly coord: number
}

export interface CurvePlotSeriesPath {
  readonly id: string
  readonly label: string
  readonly pathD: string
  readonly strokeToken: string
  readonly strokeDasharray: string | undefined
  readonly discontinuityCount: number
}

export interface CurvePlotMarker {
  readonly id: string
  readonly label: string
  readonly cx: number
  readonly cy: number
  readonly xValue: number
  readonly yValue: number
}

export interface CurvePlotAnnotationLine {
  readonly id: string
  readonly text: string
  readonly xCoord: number
  readonly xValue: number
}

export interface CurvePlotGeometry {
  readonly width: number
  readonly height: number
  readonly padLeft: number
  readonly padRight: number
  readonly padTop: number
  readonly padBottom: number
  readonly plotWidth: number
  readonly plotHeight: number
  readonly xMin: number
  readonly xMax: number
  readonly yMin: number
  readonly yMax: number
  readonly xZeroCoord: number | null
  readonly yZeroCoord: number | null
  readonly xTicks: readonly CurvePlotTick[]
  readonly yTicks: readonly CurvePlotTick[]
  readonly series: readonly CurvePlotSeriesPath[]
  readonly referenceMarkers: readonly CurvePlotMarker[]
  readonly annotationLines: readonly CurvePlotAnnotationLine[]
}

const CURVE_STROKE_TOKENS = [
  { token: 'var(--learn-focus-ring)', dash: undefined },
  { token: 'var(--chart-2)', dash: '8 4' },
  { token: 'var(--citation-blue)', dash: '4 3' },
  { token: 'var(--foreground)', dash: '10 4 2 4' },
] as const

function buildEvenTicks(min: number, max: number, count: number): number[] {
  if (count <= 1 || min >= max) return [min]
  const ticks: number[] = []
  for (let i = 0; i < count; i++) {
    const val = i === count - 1 ? max : min + ((max - min) * i) / (count - 1)
    ticks.push(normalizeZero(val))
  }
  return ticks
}

export function buildCurvePlotGeometry(
  spec: CurveSliderPlotterSpec,
  evaluation: CurveSliderPlotterEvaluation,
  width = 680,
  height = 316,
): CurvePlotGeometry {
  const padLeft = 52
  const padRight = 22
  const padTop = 26
  const padBottom = 36
  const plotWidth = width - padLeft - padRight
  const plotHeight = height - padTop - padBottom

  const xMin = spec.domain.xMin
  const xMax = spec.domain.xMax

  let yMin: number
  let yMax: number
  if (spec.yRange) {
    yMin = spec.yRange.yMin
    yMax = spec.yRange.yMax
  }
  else {
    let minObserved = Number.POSITIVE_INFINITY
    let maxObserved = Number.NEGATIVE_INFINITY
    for (const curve of evaluation.curves) {
      for (const pt of curve.points) {
        if (pt.y !== null && Number.isFinite(pt.y)) {
          if (pt.y < minObserved) minObserved = pt.y
          if (pt.y > maxObserved) maxObserved = pt.y
        }
      }
    }
    for (const refPt of evaluation.referencePoints) {
      if (refPt.y !== undefined && Number.isFinite(refPt.y)) {
        if (refPt.y < minObserved) minObserved = refPt.y
        if (refPt.y > maxObserved) maxObserved = refPt.y
      }
    }
    if (!Number.isFinite(minObserved) || !Number.isFinite(maxObserved)) {
      yMin = -5
      yMax = 5
    }
    else if (minObserved === maxObserved) {
      yMin = minObserved - 1
      yMax = maxObserved + 1
    }
    else {
      const margin = (maxObserved - minObserved) * 0.1
      yMin = minObserved - margin
      yMax = maxObserved + margin
    }
  }

  const mapX = (x: number) => padLeft + ((x - xMin) / (xMax - xMin)) * plotWidth
  const mapY = (y: number) => padTop + ((yMax - y) / (yMax - yMin)) * plotHeight

  const xTicks = buildEvenTicks(xMin, xMax, 7).map(val => ({
    value: val,
    label: formatMicroLabNumber(val, 2),
    coord: mapX(val),
  }))

  const yTicks = buildEvenTicks(yMin, yMax, 7).map(val => ({
    value: val,
    label: formatMicroLabNumber(val, 2),
    coord: mapY(val),
  }))

  const ySpan = yMax - yMin
  const clipMargin = ySpan * 0.4

  const series: CurvePlotSeriesPath[] = evaluation.curves.map((curve, idx) => {
    const style = CURVE_STROKE_TOKENS[idx % CURVE_STROKE_TOKENS.length]!
    let pathD = ''
    let drawing = false

    for (const pt of curve.points) {
      if (pt.y === null || !Number.isFinite(pt.y)) {
        drawing = false
        continue
      }
      const inPlotBuffer = pt.y >= yMin - clipMargin && pt.y <= yMax + clipMargin
      if (inPlotBuffer) {
        const px = mapX(pt.x).toFixed(1)
        const py = mapY(pt.y).toFixed(1)
        pathD += `${drawing ? ' L ' : 'M '}${px} ${py}`
        drawing = true
      }
      else {
        drawing = false
      }
    }

    return {
      id: curve.id,
      label: curve.label,
      pathD: pathD.trim(),
      strokeToken: style.token,
      strokeDasharray: style.dash,
      discontinuityCount: curve.discontinuityCount,
    }
  })

  const primaryCurve = evaluation.curves[0] ?? null
  const referenceMarkers: CurvePlotMarker[] = []
  for (const refPt of evaluation.referencePoints) {
    let resolvedY: number | null = refPt.y !== undefined ? refPt.y : null
    if (resolvedY === null && primaryCurve) {
      let bestDist = Number.POSITIVE_INFINITY
      for (const sample of primaryCurve.points) {
        if (sample.y === null) continue
        const dist = Math.abs(sample.x - refPt.x)
        if (dist < bestDist) {
          bestDist = dist
          resolvedY = sample.y
        }
      }
    }
    if (resolvedY !== null && Number.isFinite(resolvedY)) {
      const clampedY = Math.max(yMin, Math.min(yMax, resolvedY))
      referenceMarkers.push({
        id: refPt.id,
        label: refPt.label,
        cx: mapX(refPt.x),
        cy: mapY(clampedY),
        xValue: refPt.x,
        yValue: resolvedY,
      })
    }
  }

  const annotationLines: CurvePlotAnnotationLine[] = evaluation.annotations.map(ann => ({
    id: ann.id,
    text: ann.text,
    xCoord: mapX(ann.x),
    xValue: ann.x,
  }))

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotWidth,
    plotHeight,
    xMin,
    xMax,
    yMin,
    yMax,
    xZeroCoord: xMin <= 0 && xMax >= 0 ? mapX(0) : null,
    yZeroCoord: yMin <= 0 && yMax >= 0 ? mapY(0) : null,
    xTicks,
    yTicks,
    series,
    referenceMarkers,
    annotationLines,
  }
}

export interface AlgorithmLayoutNode {
  readonly id: string
  readonly label: string
  readonly group: string | null
  readonly cx: number
  readonly cy: number
  readonly width: number
  readonly height: number
  readonly status: 'active' | 'visited' | 'unvisited'
}

export interface AlgorithmLayoutEdge {
  readonly id: string
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
  readonly midX: number
  readonly midY: number
  readonly label: string | null
  readonly directed: boolean
  readonly highlighted: boolean
}

export interface AlgorithmGraphLayout {
  readonly width: number
  readonly height: number
  readonly nodes: readonly AlgorithmLayoutNode[]
  readonly edges: readonly AlgorithmLayoutEdge[]
}

function computeBoxExitPoint(
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  halfW: number,
  halfH: number,
  gap: number,
): { x: number, y: number } {
  const tx = dx !== 0 ? (halfW + gap) / Math.abs(dx) : Number.POSITIVE_INFINITY
  const ty = dy !== 0 ? (halfH + gap) / Math.abs(dy) : Number.POSITIVE_INFINITY
  const t = Math.min(tx, ty)
  if (!Number.isFinite(t)) return { x: cx, y: cy }
  return { x: cx + dx * t, y: cy + dy * t }
}

export function buildAlgorithmGraphLayout(
  spec: AlgorithmStepperSpec,
  evaluation: AlgorithmStepperEvaluation,
  width = 640,
): AlgorithmGraphLayout {
  if (spec.nodes.length === 0) {
    return { width, height: 0, nodes: [], edges: [] }
  }

  const activeSet = new Set(evaluation.currentStep.activeNodeIds)
  const visitedSet = new Set<string>()
  for (let i = 0; i <= evaluation.currentStepIndex && i < spec.steps.length; i++) {
    for (const nodeId of spec.steps[i]!.activeNodeIds) {
      visitedSet.add(nodeId)
    }
  }
  const highlightedEdgeSet = new Set(evaluation.currentStep.highlightedEdgeIds)

  // Group nodes deterministically by declared `group` (layers), or fall back to columns of max 4
  const columns: Array<Array<AlgorithmStepperSpec['nodes'][number]>> = []
  const hasGroups = spec.nodes.some(node => typeof node.group === 'string' && node.group.length > 0)
  if (hasGroups) {
    const groupOrder = new Map<string, number>()
    for (const node of spec.nodes) {
      const key = node.group ?? '__ungrouped__'
      let colIdx = groupOrder.get(key)
      if (colIdx === undefined) {
        colIdx = columns.length
        groupOrder.set(key, colIdx)
        columns.push([])
      }
      columns[colIdx]!.push(node)
    }
  }
  else {
    const maxCols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(spec.nodes.length))))
    for (let c = 0; c < maxCols; c++) columns.push([])
    spec.nodes.forEach((node, idx) => {
      columns[idx % maxCols]!.push(node)
    })
  }

  const maxRows = Math.max(1, ...columns.map(col => col.length))
  const nodeW = columns.length <= 3 ? 136 : 118
  const nodeH = 58
  const rowGap = 38
  const padX = 32
  const padY = 34
  const height = Math.max(248, padY * 2 + maxRows * nodeH + (maxRows - 1) * rowGap)

  const usableW = width - padX * 2 - nodeW
  const colStep = columns.length > 1 ? usableW / (columns.length - 1) : 0

  const nodesById = new Map<string, AlgorithmLayoutNode>()
  const layoutNodes: AlgorithmLayoutNode[] = []

  columns.forEach((col, colIdx) => {
    const cx = columns.length === 1
      ? width / 2
      : padX + nodeW / 2 + colIdx * colStep
    const colTotalH = col.length * nodeH + (col.length - 1) * rowGap
    const startY = (height - colTotalH) / 2 + nodeH / 2

    col.forEach((node, rowIdx) => {
      const cy = startY + rowIdx * (nodeH + rowGap)
      const status: AlgorithmLayoutNode['status'] = activeSet.has(node.id)
        ? 'active'
        : visitedSet.has(node.id)
          ? 'visited'
          : 'unvisited'
      const positioned: AlgorithmLayoutNode = {
        id: node.id,
        label: node.label,
        group: node.group ?? null,
        cx,
        cy,
        width: nodeW,
        height: nodeH,
        status,
      }
      nodesById.set(node.id, positioned)
      layoutNodes.push(positioned)
    })
  })

  const layoutEdges: AlgorithmLayoutEdge[] = []
  for (const edge of spec.edges) {
    const from = nodesById.get(edge.fromNodeId)
    const to = nodesById.get(edge.toNodeId)
    if (!from || !to) continue
    const dx = to.cx - from.cx
    const dy = to.cy - from.cy
    const directed = edge.directed !== false
    const startPt = computeBoxExitPoint(from.cx, from.cy, dx, dy, from.width / 2, from.height / 2, 4)
    const endPt = computeBoxExitPoint(to.cx, to.cy, -dx, -dy, to.width / 2, to.height / 2, directed ? 9 : 4)
    layoutEdges.push({
      id: edge.id,
      x1: startPt.x,
      y1: startPt.y,
      x2: endPt.x,
      y2: endPt.y,
      midX: (startPt.x + endPt.x) / 2,
      midY: (startPt.y + endPt.y) / 2 - 11,
      label: edge.label ?? null,
      directed,
      highlighted: highlightedEdgeSet.has(edge.id),
    })
  }

  return {
    width,
    height,
    nodes: layoutNodes,
    edges: layoutEdges,
  }
}

function combinations(n: number, k: number): number {
  if (k < 0 || k > n) return 0
  let result = 1
  for (let i = 1; i <= k; i++) {
    result = (result * (n - i + 1)) / i
  }
  return result
}

function binomialPmf(n: number, k: number, p: number): number {
  return combinations(n, k) * Math.pow(p, k) * Math.pow(1 - p, n - k)
}

export interface MonteCarloTheoreticalSummary {
  readonly mean: number
  readonly stdDev: number
  readonly binExpectedFrequencies: readonly (number | null)[]
}

export function computeMonteCarloTheoreticalSummary(
  evaluation: MonteCarloEvaluation,
): MonteCarloTheoreticalSummary {
  const dist = evaluation.distribution
  let mean: number
  let stdDev: number

  switch (dist.kind) {
    case 'bernoulli':
      mean = dist.p
      stdDev = Math.sqrt(dist.p * (1 - dist.p))
      break
    case 'binomial':
      mean = dist.n * dist.p
      stdDev = Math.sqrt(dist.n * dist.p * (1 - dist.p))
      break
    case 'uniform':
      mean = (dist.min + dist.max) / 2
      stdDev = (dist.max - dist.min) / Math.sqrt(12)
      break
    case 'normal_clamped':
      mean = Math.max(dist.clampMin, Math.min(dist.clampMax, dist.mean))
      stdDev = dist.stdDev
      break
  }

  const totalBins = evaluation.histogram.length
  const binExpectedFrequencies = evaluation.histogram.map((bin, idx) => {
    const isLast = idx === totalBins - 1
    if (dist.kind === 'binomial') {
      const startK = Math.max(0, Math.ceil(bin.lowerBound - 1e-9))
      const rawEnd = isLast ? Math.floor(bin.upperBound + 1e-9) : Math.ceil(bin.upperBound - 1e-9) - 1
      const endK = Math.min(dist.n, rawEnd)
      let mass = 0
      for (let k = startK; k <= endK; k++) {
        mass += binomialPmf(dist.n, k, dist.p)
      }
      return normalizeZero(mass)
    }
    if (dist.kind === 'bernoulli') {
      let mass = 0
      if (0 >= bin.lowerBound && (isLast ? 0 <= bin.upperBound : 0 < bin.upperBound)) mass += 1 - dist.p
      if (1 >= bin.lowerBound && (isLast ? 1 <= bin.upperBound : 1 < bin.upperBound)) mass += dist.p
      return normalizeZero(mass)
    }
    if (dist.kind === 'uniform') {
      const overlapLo = Math.max(dist.min, bin.lowerBound)
      const overlapHi = Math.min(dist.max, bin.upperBound)
      const span = dist.max - dist.min
      return overlapHi > overlapLo && span > 0 ? normalizeZero((overlapHi - overlapLo) / span) : 0
    }
    return null
  })

  return {
    mean: normalizeZero(mean),
    stdDev: normalizeZero(stdDev),
    binExpectedFrequencies,
  }
}

export interface HistogramBarGeometry {
  readonly binIndex: number
  readonly label: string
  readonly count: number
  readonly empiricalFreq: number
  readonly theoreticalFreq: number | null
  readonly barX: number
  readonly barY: number
  readonly barWidth: number
  readonly barHeight: number
  readonly centerX: number
  readonly theoreticalY: number | null
}

export interface MonteCarloChartGeometry {
  readonly width: number
  readonly height: number
  readonly padLeft: number
  readonly padRight: number
  readonly padTop: number
  readonly padBottom: number
  readonly plotWidth: number
  readonly plotHeight: number
  readonly yTicks: readonly CurvePlotTick[]
  readonly bars: readonly HistogramBarGeometry[]
  readonly hasTheoreticalOverlay: boolean
}

export function buildMonteCarloChartGeometry(
  evaluation: MonteCarloEvaluation,
  theoretical: MonteCarloTheoreticalSummary,
  width = 680,
  height = 274,
): MonteCarloChartGeometry {
  const padLeft = 50
  const padRight = 18
  const padTop = 20
  const padBottom = 48
  const plotWidth = width - padLeft - padRight
  const plotHeight = height - padTop - padBottom

  let maxFreq = 0.25
  evaluation.histogram.forEach((bin, idx) => {
    if (bin.relativeFrequency > maxFreq) maxFreq = bin.relativeFrequency
    const theo = theoretical.binExpectedFrequencies[idx]
    if (theo !== null && theo !== undefined && theo > maxFreq) maxFreq = theo
  })
  const yMax = maxFreq * 1.14
  const mapY = (v: number) => padTop + plotHeight - (v / yMax) * plotHeight

  const yTicks = buildEvenTicks(0, yMax, 5).map(val => ({
    value: val,
    label: val.toFixed(2),
    coord: mapY(val),
  }))

  const count = Math.max(1, evaluation.histogram.length)
  const stepW = plotWidth / count
  const barWidth = Math.max(10, Math.min(44, stepW - 10))
  let hasTheoreticalOverlay = false

  const bars: HistogramBarGeometry[] = evaluation.histogram.map((bin, idx) => {
    const centerX = padLeft + idx * stepW + stepW / 2
    const barX = centerX - barWidth / 2
    const barY = mapY(bin.relativeFrequency)
    const barHeight = Math.max(1, padTop + plotHeight - barY)
    const theo = theoretical.binExpectedFrequencies[idx] ?? null
    if (theo !== null) hasTheoreticalOverlay = true
    const theoreticalY = theo !== null ? mapY(theo) : null
    const loLabel = formatMicroLabNumber(bin.lowerBound, 1)
    const hiLabel = formatMicroLabNumber(bin.upperBound, 1)
    return {
      binIndex: bin.binIndex,
      label: `${loLabel}–${hiLabel}`,
      count: bin.count,
      empiricalFreq: bin.relativeFrequency,
      theoreticalFreq: theo,
      barX,
      barY,
      barWidth,
      barHeight,
      centerX,
      theoreticalY,
    }
  })

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotWidth,
    plotHeight,
    yTicks,
    bars,
    hasTheoreticalOverlay,
  }
}

export interface DiscreteBayesBarRow {
  readonly id: string
  readonly label: string
  readonly prior: number
  readonly posterior: number | null
  readonly priorWidthPct: number
  readonly posteriorWidthPct: number
}

export function buildDiscreteBayesBarRows(evaluation: DiscreteBayesEvaluation): readonly DiscreteBayesBarRow[] {
  return evaluation.hypotheses.map(h => ({
    id: h.id,
    label: h.label,
    prior: h.prior,
    posterior: h.posterior,
    priorWidthPct: Math.max(0, Math.min(100, h.prior * 100)),
    posteriorWidthPct: h.posterior === null ? 0 : Math.max(0, Math.min(100, h.posterior * 100)),
  }))
}

export function clampMonteCarloTrials(value: number): number {
  if (!Number.isFinite(value)) return PROBABILITY_SIMULATOR_LIMITS.minTrials
  return Math.max(
    PROBABILITY_SIMULATOR_LIMITS.minTrials,
    Math.min(PROBABILITY_SIMULATOR_LIMITS.maxTrials, Math.round(value)),
  )
}

export function clampMonteCarloSeed(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(
    PROBABILITY_SIMULATOR_LIMITS.minSeed,
    Math.min(PROBABILITY_SIMULATOR_LIMITS.maxSeed, Math.trunc(value)),
  )
}
