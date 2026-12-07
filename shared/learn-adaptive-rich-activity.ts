import {
  ADAPTIVE_ACTIVITY_FALLBACK_ANALYTICS_VERSION,
  ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION,
  ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION,
  adaptiveActivityFallbackForReason,
  getAdaptiveActivityRegistry,
  type AdaptiveActivityEvidenceContext,
  type AdaptiveActivityPrimitiveType,
  type AdaptiveActivityValidationReason,
} from './learn-adaptive-activity-registry'
import {
  ADAPTIVE_ACTIVITY_RENDERERS,
  canvasRendererForPrimitive,
  type AdaptiveActivityRenderer,
} from './learn-adaptive-renderer-contract'
import {
  LEARN_RICH_CONTENT_LIMITS,
  validateLearnRichContent,
  type LearnRichContentBody,
  type LearnRichContentFailureCode,
} from './learn-rich-content'

export const ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION = 'learn-adaptive.activity-contract.rich.v1' as const
export const ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION = 'learn-adaptive.renderer.rich.v1' as const

const RICH_PRIMITIVE_REGISTRY = [
  { type: 'cited_explanation', allowedActions: ['continue', 'inspect_source', 'ask_for_example'], testId: 'learn-primitive-cited-explanation' },
  { type: 'diagnostic_prompt', allowedActions: ['submit_response'], testId: 'learn-primitive-diagnostic-prompt' },
  { type: 'worked_example', allowedActions: ['reveal_example', 'continue'], testId: 'learn-primitive-worked-example' },
  { type: 'independent_application', allowedActions: ['submit_response', 'save_draft'], testId: 'learn-primitive-independent-application' },
  { type: 'source_comparison', allowedActions: ['choose_source', 'submit_comparison'], testId: 'learn-primitive-source-comparison' },
  { type: 'artifact_workspace', allowedActions: ['save_artifact', 'apply_artifact', 'share_artifact'], testId: 'learn-primitive-artifact-workspace' },
  { type: 'reflection_next_move', allowedActions: ['accept_next_move', 'override_next_move', 'end_thread'], testId: 'learn-primitive-reflection-next-move' },
] as const

type RichAdaptiveActivityAction<Type extends AdaptiveActivityPrimitiveType> =
  Extract<typeof RICH_PRIMITIVE_REGISTRY[number], { type: Type }>['allowedActions'][number]

type AdaptiveEvidenceIntegrityState = 'accepted' | 'conflict' | 'gap' | 'stale' | 'unavailable'
type UnknownRecord = Record<string, unknown>

interface RichAdaptiveActivityProps {
  cited_explanation: { heading: string, explanation: LearnRichContentBody, sourceRefs: string[] }
  diagnostic_prompt: { prompt: LearnRichContentBody, responseFormat: 'short_text' | 'long_text', assistance: 'none' | 'hint_available' }
  worked_example: { heading: string, problem: LearnRichContentBody, steps: LearnRichContentBody[], guidedConsequence: string, sourceRefs: string[] }
  independent_application: { prompt: LearnRichContentBody, responseFormat: 'short_text' | 'long_text' | 'structured', draftPersistence: boolean }
  source_comparison: { prompt: LearnRichContentBody, sources: Array<{ sourceRef: string, label: string, summary: LearnRichContentBody, integrityState: AdaptiveEvidenceIntegrityState }> }
  artifact_workspace: { prompt: LearnRichContentBody, artifactKind: 'note' | 'plan' | 'draft' | 'answer' | 'other', starterText: string }
  reflection_next_move: { feedback: LearnRichContentBody, nextMove: string, allowedDecisions: Array<'accept' | 'override' | 'end'> }
}

type RichPrimitiveValue<Type extends AdaptiveActivityPrimitiveType> = {
  contractVersion: typeof ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION
  rendererVersion: typeof ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION
  type: Type
  action: RichAdaptiveActivityAction<Type>
  props: RichAdaptiveActivityProps[Type]
  testId: Extract<typeof RICH_PRIMITIVE_REGISTRY[number], { type: Type }>['testId']
}

export type ValidatedRichAdaptiveActivityPrimitive = {
  [Type in AdaptiveActivityPrimitiveType]: RichPrimitiveValue<Type>
}[AdaptiveActivityPrimitiveType]

class RichAdaptiveActivityValidationError extends Error {
  constructor(public readonly code: AdaptiveActivityValidationReason, message: string) { super(message) }
}

function invalid(code: AdaptiveActivityValidationReason, message: string): never {
  throw new RichAdaptiveActivityValidationError(code, message)
}

function record(value: unknown, label: string): UnknownRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('invalid_props', `${label} must be an object`)
  return value as UnknownRecord
}

function exact(value: UnknownRecord, required: readonly string[], label: string) {
  if (Object.keys(value).length !== required.length || required.some(key => !Object.hasOwn(value, key))) invalid('invalid_props', `${label} has invalid props`)
}

function text(value: unknown, label: string, maximum: number) {
  if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\p{Cf}]/u.test(value)) invalid('invalid_props', `${label} is invalid`)
  const normalized = value.trim()
  if (normalized.length > maximum) invalid('oversized_prop', `${label} exceeds ${maximum} characters`)
  if (/\b(?:javascript|vbscript|file)\s*:|\bdata\s*:\s*text\/html/iu.test(normalized)) invalid('unsafe_url', `${label} contains an unsafe URL`)
  if (/<\/?[a-z][^>]*>|\bon[a-z]+\s*=/iu.test(normalized)) invalid('executable_content', `${label} contains executable markup`)
  return normalized
}

function references(value: unknown, label: string) {
  if (!Array.isArray(value) || value.length < 1) invalid('invalid_props', `${label} are invalid`)
  if (value.length > 8) invalid('oversized_prop', `${label} exceed the maximum of 8`)
  const refs = value.map((item, index) => text(item, `${label} ${index}`, 200))
  if (new Set(refs).size !== refs.length) invalid('invalid_props', `${label} are invalid`)
  return refs
}

function choice<const T extends readonly string[]>(value: unknown, choices: T, label: string): T[number] {
  if (typeof value !== 'string' || !choices.includes(value)) invalid('invalid_props', `${label} is invalid`)
  return value as T[number]
}

function boolean(value: unknown, label: string) {
  if (typeof value !== 'boolean') invalid('invalid_props', `${label} is invalid`)
  return value
}

function textArray(value: unknown, label: string, minimum: number, maximum: number, itemMaximum: number) {
  if (!Array.isArray(value) || value.length < minimum) invalid('invalid_props', `${label} are invalid`)
  if (value.length > maximum) invalid('oversized_prop', `${label} exceed the maximum of ${maximum}`)
  return value.map((item, index) => text(item, `${label} ${index}`, itemMaximum))
}

function evidenceReference(sourceRef: string, context: AdaptiveActivityEvidenceContext, acceptedOnly: boolean) {
  const contextRecord = context as Readonly<Record<string, unknown>>
  const candidate = Object.hasOwn(contextRecord, sourceRef) ? contextRecord[sourceRef] : null
  const integrityState = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
    ? (candidate as UnknownRecord).integrityState
    : null
  const integrityStates: readonly AdaptiveEvidenceIntegrityState[] = ['accepted', 'conflict', 'gap', 'stale', 'unavailable']
  if (typeof integrityState !== 'string' || !integrityStates.includes(integrityState as AdaptiveEvidenceIntegrityState) || (acceptedOnly && integrityState !== 'accepted')) {
    invalid('invalid_evidence_link', `Evidence reference ${sourceRef} is not valid for this activity`)
  }
  return { integrityState: integrityState as AdaptiveEvidenceIntegrityState }
}

function mapRichErrorToActivityReason(code: LearnRichContentFailureCode): AdaptiveActivityValidationReason {
  switch (code) {
    case 'code_unit_limit_exceeded':
    case 'mermaid_source_too_large':
    case 'mermaid_description_too_large':
    case 'too_many_segments':
    case 'too_many_diagrams':
    case 'session_diagram_limit_exceeded':
    case 'markdown_depth_exceeded':
    case 'markdown_node_limit_exceeded':
    case 'mermaid_entity_limit_exceeded':
    case 'mermaid_edge_limit_exceeded':
      return 'oversized_prop'
    case 'unsafe_link':
    case 'forbidden_link_origin':
    case 'malformed_link':
      return 'unsafe_url'
    case 'raw_html_rejected':
    case 'image_rejected':
    case 'mdc_directive_rejected':
    case 'binding_rejected':
    case 'attribute_extension_rejected':
    case 'frontmatter_rejected':
    case 'mermaid_directive_rejected':
    case 'mermaid_unsafe_syntax':
      return 'executable_content'
    default:
      return 'invalid_props'
  }
}

function richBody(
  value: unknown,
  label: string,
  maxCodeUnits: number,
  diagramTracker: { count: number },
  forbiddenLinkOrigins?: readonly string[],
): LearnRichContentBody {
  const result = validateLearnRichContent(value, {
    maxCodeUnits,
    forbiddenOrigins: forbiddenLinkOrigins,
    existingSessionDiagramCount: diagramTracker.count,
  })
  if (!result.ok) {
    invalid(mapRichErrorToActivityReason(result.code), `${label} is invalid: ${result.message}`)
  }
  diagramTracker.count += result.stats.diagramCount
  if (diagramTracker.count > LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession) {
    invalid('oversized_prop', `${label} exceeds the session ceiling of ${LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession} diagrams`)
  }
  return result.value
}

function validateRichProps<Type extends AdaptiveActivityPrimitiveType>(
  type: Type,
  value: unknown,
  context: AdaptiveActivityEvidenceContext,
  diagramTracker: { count: number },
  forbiddenLinkOrigins?: readonly string[],
): RichAdaptiveActivityProps[Type] {
  const props = record(value, `${type} rich props`)
  let validated: RichAdaptiveActivityProps[AdaptiveActivityPrimitiveType]
  switch (type) {
    case 'cited_explanation': {
      exact(props, ['heading', 'explanation', 'sourceRefs'], type)
      const sourceRefs = references(props.sourceRefs, 'Cited explanation source references')
      sourceRefs.forEach(sourceRef => evidenceReference(sourceRef, context, true))
      validated = {
        heading: text(props.heading, 'Cited explanation heading', 160),
        explanation: richBody(props.explanation, 'Cited explanation body', 4_000, diagramTracker, forbiddenLinkOrigins),
        sourceRefs,
      }
      break
    }
    case 'diagnostic_prompt':
      exact(props, ['prompt', 'responseFormat', 'assistance'], type)
      validated = {
        prompt: richBody(props.prompt, 'Diagnostic prompt body', 1_000, diagramTracker, forbiddenLinkOrigins),
        responseFormat: choice(props.responseFormat, ['short_text', 'long_text'], 'Diagnostic response format'),
        assistance: choice(props.assistance, ['none', 'hint_available'], 'Diagnostic assistance'),
      }
      break
    case 'worked_example': {
      exact(props, ['heading', 'problem', 'steps', 'guidedConsequence', 'sourceRefs'], type)
      const sourceRefs = references(props.sourceRefs, 'Worked example source references')
      sourceRefs.forEach(sourceRef => evidenceReference(sourceRef, context, true))
      if (!Array.isArray(props.steps) || props.steps.length < 1) invalid('invalid_props', 'Worked example steps are invalid')
      if (props.steps.length > 8) invalid('oversized_prop', 'Worked example steps exceed the maximum of 8')
      const steps = props.steps.map((item, index) => richBody(item, `Worked example step ${index}`, 1_000, diagramTracker, forbiddenLinkOrigins))
      validated = {
        heading: text(props.heading, 'Worked example heading', 160),
        problem: richBody(props.problem, 'Worked example problem', 1_000, diagramTracker, forbiddenLinkOrigins),
        steps,
        guidedConsequence: text(props.guidedConsequence, 'Worked example consequence', 300),
        sourceRefs,
      }
      break
    }
    case 'independent_application':
      exact(props, ['prompt', 'responseFormat', 'draftPersistence'], type)
      validated = {
        prompt: richBody(props.prompt, 'Independent application prompt', 1_000, diagramTracker, forbiddenLinkOrigins),
        responseFormat: choice(props.responseFormat, ['short_text', 'long_text', 'structured'], 'Independent application response format'),
        draftPersistence: boolean(props.draftPersistence, 'Independent application draft persistence'),
      }
      break
    case 'source_comparison': {
      exact(props, ['prompt', 'sources'], type)
      if (!Array.isArray(props.sources) || props.sources.length !== 2) invalid('invalid_props', 'Source comparison requires exactly two sources')
      const sources = props.sources.map((raw, index) => {
        const source = record(raw, `Source comparison source ${index}`)
        exact(source, ['sourceRef', 'label', 'summary'], `Source comparison source ${index}`)
        const sourceRef = text(source.sourceRef, `Source comparison source ${index} reference`, 200)
        return {
          sourceRef,
          label: text(source.label, `Source comparison source ${index} label`, 120),
          summary: richBody(source.summary, `Source comparison source ${index} summary`, 1_000, diagramTracker, forbiddenLinkOrigins),
          integrityState: evidenceReference(sourceRef, context, false).integrityState,
        }
      })
      if (new Set(sources.map(source => source.sourceRef)).size !== sources.length) invalid('invalid_props', 'Source comparison sources must be unique')
      validated = { prompt: richBody(props.prompt, 'Source comparison prompt', 1_000, diagramTracker, forbiddenLinkOrigins), sources }
      break
    }
    case 'artifact_workspace':
      exact(props, ['prompt', 'artifactKind', 'starterText'], type)
      validated = {
        prompt: richBody(props.prompt, 'Artifact workspace prompt', 1_000, diagramTracker, forbiddenLinkOrigins),
        artifactKind: choice(props.artifactKind, ['note', 'plan', 'draft', 'answer', 'other'], 'Artifact kind'),
        starterText: text(props.starterText, 'Artifact starter text', 4_000),
      }
      break
    case 'reflection_next_move': {
      exact(props, ['feedback', 'nextMove', 'allowedDecisions'], type)
      const allowedDecisions = textArray(props.allowedDecisions, 'Reflection decisions', 1, 3, 16).map(value => choice(value, ['accept', 'override', 'end'], 'Reflection decision'))
      if (new Set(allowedDecisions).size !== allowedDecisions.length) invalid('invalid_props', 'Reflection decisions must be unique')
      validated = {
        feedback: richBody(props.feedback, 'Reflection feedback', 2_000, diagramTracker, forbiddenLinkOrigins),
        nextMove: text(props.nextMove, 'Reflection next move', 500),
        allowedDecisions,
      }
      break
    }
  }
  return validated as RichAdaptiveActivityProps[Type]
}

export function getRichAdaptiveActivityRegistry() {
  return {
    ...getAdaptiveActivityRegistry(),
    contractVersion: ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION,
    rendererVersion: ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION,
  }
}

export function validateRichAdaptiveActivityPrimitive(
  input: unknown,
  evidenceContext: AdaptiveActivityEvidenceContext = {},
  options: { diagramTracker?: { count: number }, forbiddenLinkOrigins?: readonly string[] } = {},
) {
  const rawType = input && typeof input === 'object' && !Array.isArray(input) && typeof (input as UnknownRecord).type === 'string' ? (input as UnknownRecord).type as string : null
  const knownEntry = RICH_PRIMITIVE_REGISTRY.find(item => item.type === rawType)
  const diagramTracker = options.diagramTracker ?? { count: 0 }
  try {
    const candidate = record(input, 'Rich adaptive primitive')
    exact(candidate, ['type', 'action', 'props'], 'Rich adaptive primitive')
    const entry = RICH_PRIMITIVE_REGISTRY.find(item => item.type === candidate.type)
    if (!entry) invalid('unknown_primitive', 'Adaptive primitive is not registered')
    if (typeof candidate.action !== 'string' || !(entry.allowedActions as readonly string[]).includes(candidate.action)) invalid('unsupported_action', 'Adaptive primitive action is unsupported')
    const value = {
      contractVersion: ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION,
      rendererVersion: ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION,
      type: entry.type,
      action: candidate.action,
      props: validateRichProps(entry.type, candidate.props, evidenceContext, diagramTracker, options.forbiddenLinkOrigins),
      testId: entry.testId,
    } as ValidatedRichAdaptiveActivityPrimitive
    return {
      ok: true as const,
      value,
      diagramCount: diagramTracker.count,
      analytics: { name: 'adaptive_primitive_validation' as const, version: ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION, outcome: 'valid' as const, primitiveType: value.type, reasonCode: null },
    }
  }
  catch (error) {
    if (!(error instanceof RichAdaptiveActivityValidationError)) throw error
    return {
      ok: false as const,
      error: { code: error.code, message: error.message },
      fallback: adaptiveActivityFallbackForReason(error.code),
      analytics: { name: 'adaptive_primitive_validation' as const, version: ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION, outcome: 'rejected' as const, primitiveType: knownEntry?.type ?? null, reasonCode: error.code },
      fallbackAnalytics: { name: 'adaptive_primitive_fallback' as const, version: ADAPTIVE_ACTIVITY_FALLBACK_ANALYTICS_VERSION, outcome: 'fallback' as const, primitiveType: knownEntry?.type ?? null, reasonCode: error.code },
    }
  }
}

export function validateRichAdaptiveActivityPrimitiveSequence(
  input: unknown,
  evidenceContext: AdaptiveActivityEvidenceContext = {},
  options: { forbiddenLinkOrigins?: readonly string[] } = {},
) {
  const primitiveCount = Array.isArray(input) ? input.length : 0
  const sequenceFailure = (code: AdaptiveActivityValidationReason, message: string, primitiveIndex: number | null = null) => ({
    ok: false as const,
    error: { code, message, primitiveIndex },
    fallback: adaptiveActivityFallbackForReason(code),
    analytics: { name: 'adaptive_primitive_sequence_validation' as const, version: ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION, outcome: 'rejected' as const, primitiveCount, primitiveIndex, reasonCode: code },
    fallbackAnalytics: { name: 'adaptive_primitive_fallback' as const, version: ADAPTIVE_ACTIVITY_FALLBACK_ANALYTICS_VERSION, outcome: 'fallback' as const, primitiveCount, primitiveIndex, reasonCode: code },
  })
  if (!Array.isArray(input) || input.length < 1) return sequenceFailure('invalid_props', 'Adaptive primitive sequence must contain at least one item')
  if (input.length > 7) return sequenceFailure('oversized_plan', 'Adaptive primitive sequence exceeds seven items')
  const primitives: ValidatedRichAdaptiveActivityPrimitive[] = []
  const diagramTracker = { count: 0 }
  for (const [primitiveIndex, candidate] of input.entries()) {
    const result = validateRichAdaptiveActivityPrimitive(candidate, evidenceContext, { diagramTracker, forbiddenLinkOrigins: options.forbiddenLinkOrigins })
    if (!result.ok) return sequenceFailure(result.error.code, result.error.message, primitiveIndex)
    primitives.push(result.value)
  }
  return {
    ok: true as const,
    value: {
      contractVersion: ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION,
      rendererVersion: ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION,
      primitives,
      diagramCount: diagramTracker.count,
    },
    analytics: { name: 'adaptive_primitive_sequence_validation' as const, version: ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION, outcome: 'valid' as const, primitiveCount: primitives.length, primitiveIndex: null, reasonCode: null },
  }
}

type ProjectedPrimitive = {
  contractVersion?: unknown
  rendererVersion?: unknown
  type?: unknown
  action?: unknown
  testId?: unknown
  props?: unknown
}

function rendererFailure(reason: AdaptiveActivityValidationReason) {
  return { ok: false as const, reason, fallback: adaptiveActivityFallbackForReason(reason) }
}

export function resolveRichAdaptiveActivityRenderer(
  input: unknown,
  expectedRenderer: AdaptiveActivityRenderer,
  evidenceContext: AdaptiveActivityEvidenceContext = {},
  options: { forbiddenLinkOrigins?: readonly string[] } = {},
): { ok: true, value: ValidatedRichAdaptiveActivityPrimitive, renderer: AdaptiveActivityRenderer, accessibleName: string } | ReturnType<typeof rendererFailure> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return rendererFailure('invalid_props')
  const primitive = input as ProjectedPrimitive
  if (typeof primitive.type !== 'string' || !Object.hasOwn(ADAPTIVE_ACTIVITY_RENDERERS, primitive.type)) return rendererFailure('unknown_primitive')
  if (primitive.contractVersion !== ADAPTIVE_ACTIVITY_RICH_CONTRACT_VERSION
    || primitive.rendererVersion !== ADAPTIVE_ACTIVITY_RICH_RENDERER_VERSION) return rendererFailure('invalid_props')
  const validated = validateRichAdaptiveActivityPrimitive(
    { type: primitive.type, action: primitive.action, props: primitive.props },
    evidenceContext,
    { forbiddenLinkOrigins: options.forbiddenLinkOrigins },
  )
  if (!validated.ok) return rendererFailure(validated.error.code)
  if (Object.keys(primitive).length !== 6
    || !['contractVersion', 'rendererVersion', 'type', 'action', 'testId', 'props'].every(key => Object.hasOwn(primitive, key))) return rendererFailure('invalid_props')
  if (primitive.testId !== validated.value.testId) return rendererFailure('invalid_props')
  const descriptor = ADAPTIVE_ACTIVITY_RENDERERS[validated.value.type]
  if (canvasRendererForPrimitive(validated.value.type) !== descriptor.renderer
    || descriptor.renderer !== expectedRenderer) return rendererFailure('renderer_unavailable')
  return { ok: true, value: validated.value, renderer: descriptor.renderer, accessibleName: descriptor.accessibleName }
}
