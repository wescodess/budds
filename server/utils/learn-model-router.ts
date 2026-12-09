import type { GenerateParams, GenerateResponse } from './ai-gateway'
import { isAllowedModel } from './models'
import {
  LEARN_MODEL_ROUTING_VERSION,
  LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS,
  LEARN_SLOT_ENV_OVERRIDE_KEYS,
  getLearnModelSlotPolicy,
  isLearnInferenceLane,
  isLearnOpenWeightRoutingEnabled,
  isReasoningCapableLearnModel,
  isServerLockedLearnSlot,
  type LearnInferenceLane,
  type LearnModelSlot,
  type LearnModelSlotPolicy,
} from '../../shared/learn-model-routing'

const STRICT_BYO_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,95}$/
const MAX_RETURNED_MODEL_LENGTH = 200

export interface ResolveLearnModelRouteOptions {
  /** Legacy model string used verbatim when open-weight routing is off (#642 parity). */
  legacyModel: string
  /** Active inference lane (defaults to Lane 1 open-weight cloud default). */
  lane?: LearnInferenceLane
  /** Optional learner BYO model identifier (ignored on server-locked slots R4/R5). */
  byoModel?: string | null
  /** Explicit flag override for deterministic tests; defaults to env check. */
  enabled?: boolean
  /** Optional env map override for deterministic tests. */
  env?: Readonly<Record<string, string | undefined>>
}

export type LearnModelGatewayOverrides = Pick<
  GenerateParams,
  | 'providerOrder'
  | 'allowProviderFallbacks'
  | 'denyProviderDataCollection'
  | 'requireZeroDataRetention'
  | 'collectLogPayload'
  | 'reasoning'
  | 'maxPrice'
>

export interface ResolvedLearnModelRoute {
  readonly routingVersion: typeof LEARN_MODEL_ROUTING_VERSION
  readonly mode: 'legacy_passthrough' | 'open_weight_default' | 'byo_override'
  readonly slot: LearnModelSlot
  readonly lane: LearnInferenceLane
  readonly authority: LearnModelSlotPolicy['authority']
  readonly model: string
  readonly guardModel: string | null
  readonly fallbackModel: string | null
  readonly maxOutputTokens: number | null
  readonly byoOverrideRejected: boolean
  readonly gatewayOverrides: LearnModelGatewayOverrides
}

export interface LearnModelCostTelemetry {
  readonly routingVersion: typeof LEARN_MODEL_ROUTING_VERSION
  readonly slot: LearnModelSlot
  readonly lane: LearnInferenceLane
  readonly mode: ResolvedLearnModelRoute['mode']
  readonly requestedModel: string
  readonly returnedModel: string | null
  readonly promptTokens: number
  readonly completionTokens: number
  readonly totalTokens: number
  readonly costUsd: number | null
}

/**
 * Learn-scoped model allowlist: accepts either the standard Budds server
 * MODEL_ALLOWLIST or one of the M0.2-benchmarked open-weight models without
 * expanding MODEL_ALLOWLIST for ordinary non-Learn HTTP routes (#642 parity).
 */
export function isAllowedLearnRouterModel(model: string): boolean {
  return isAllowedModel(model) || (LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS as readonly string[]).includes(model)
}

function readValidSlotEnvOverride(
  slot: LearnModelSlot,
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  if (!source) return null
  const envKey = LEARN_SLOT_ENV_OVERRIDE_KEYS[slot]
  const candidate = source[envKey]?.trim()
  if (!candidate) return null
  return isAllowedLearnRouterModel(candidate) ? candidate : null
}

/**
 * Accepts only strict `<vendor>/<model>` identifiers without OpenRouter
 * modifier suffixes (`:online`, `:nitro`, etc.), whitespace, or control chars.
 */
function normalizeByoModel(byoModel?: string | null): string | null {
  if (typeof byoModel !== 'string') return null
  const trimmed = byoModel.trim()
  if (!trimmed || trimmed.length > 160) return null
  if (!STRICT_BYO_MODEL_PATTERN.test(trimmed)) return null
  return trimmed
}

function sanitizeTelemetryModelLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[^\x20-\x7e]/g, '').trim()
  if (!cleaned) return null
  return cleaned.slice(0, MAX_RETURNED_MODEL_LENGTH)
}

function toNonNegativeSafeTokenCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return null
  }
  return value
}

/**
 * Resolves the model and AI Gateway policy controls for one Learn Harness slot.
 *
 * Invariants:
 * 1. When LEARN_OPEN_WEIGHT_ROUTING_ENABLED is off (default), returns
 *    `mode: 'legacy_passthrough'` with the legacy model and empty gateway overrides
 *    so ordinary paths preserve exact `dev` behavior (#642 parity).
 * 2. Authoritative slots (`R4_entailment_verifier`, `R5_mastery_scorer`) ALWAYS
 *    reject client/BYO overrides and stay pinned to Budds' server-locked verifier stack.
 */
export function resolveLearnModelRoute(
  slot: LearnModelSlot,
  options: ResolveLearnModelRouteOptions,
): ResolvedLearnModelRoute {
  const lane = options.lane ?? 'lane1_open_default'
  if (typeof lane !== 'string' || !isLearnInferenceLane(lane)) {
    throw new Error(`Unknown Learn inference lane: ${String(lane)}`)
  }
  const policy = getLearnModelSlotPolicy(slot)
  const enabled = options.enabled ?? isLearnOpenWeightRoutingEnabled(options.env)

  if (!enabled) {
    return {
      routingVersion: LEARN_MODEL_ROUTING_VERSION,
      mode: 'legacy_passthrough',
      slot,
      lane,
      authority: policy.authority,
      model: options.legacyModel,
      guardModel: null,
      fallbackModel: null,
      maxOutputTokens: null,
      byoOverrideRejected: false,
      gatewayOverrides: {},
    }
  }

  const hasRawByoInput = typeof options.byoModel === 'string' && options.byoModel.trim().length > 0
  const normalizedByo = normalizeByoModel(options.byoModel)
  const wantsByo = lane !== 'lane1_open_default' && hasRawByoInput
  const serverLocked = isServerLockedLearnSlot(slot)

  if (wantsByo && !serverLocked && normalizedByo !== null) {
    return {
      routingVersion: LEARN_MODEL_ROUTING_VERSION,
      mode: 'byo_override',
      slot,
      lane,
      authority: policy.authority,
      model: normalizedByo,
      guardModel: null,
      fallbackModel: policy.defaultModel,
      maxOutputTokens: policy.maxOutputTokens,
      byoOverrideRejected: false,
      gatewayOverrides: {
        allowProviderFallbacks: false,
        denyProviderDataCollection: true,
        requireZeroDataRetention: policy.requireZeroDataRetention,
        collectLogPayload: false,
      },
    }
  }

  const envModel = readValidSlotEnvOverride(slot, options.env)
  const selectedModel = envModel ?? policy.defaultModel
  const usesDefaultProviderPin = envModel === null || envModel === policy.defaultModel

  const gatewayOverrides: LearnModelGatewayOverrides = {
    allowProviderFallbacks: policy.allowProviderFallbacks,
    denyProviderDataCollection: policy.denyProviderDataCollection,
    requireZeroDataRetention: policy.requireZeroDataRetention,
    ...(policy.denyProviderDataCollection || policy.requireZeroDataRetention
      ? { collectLogPayload: false }
      : {}),
    ...(usesDefaultProviderPin && policy.providerOrder.length > 0
      ? { providerOrder: [...policy.providerOrder] }
      : {}),
    ...(policy.disableReasoning && isReasoningCapableLearnModel(selectedModel)
      ? { reasoning: { enabled: false } }
      : {}),
    ...(usesDefaultProviderPin
      ? {
          maxPrice: {
            prompt: policy.maxPricePer1M.prompt,
            completion: policy.maxPricePer1M.completion,
          },
        }
      : {}),
  }

  return {
    routingVersion: LEARN_MODEL_ROUTING_VERSION,
    mode: 'open_weight_default',
    slot,
    lane,
    authority: policy.authority,
    model: selectedModel,
    guardModel: policy.guardModel ?? null,
    fallbackModel: policy.fallbackModel,
    maxOutputTokens: policy.maxOutputTokens,
    byoOverrideRejected: wantsByo && (serverLocked || normalizedByo === null),
    gatewayOverrides,
  }
}

/**
 * Merges a resolved route onto a `GenerateParams` payload while keeping
 * `legacy_passthrough` completely untouched (byte-for-byte #642 off-parity).
 *
 * Security invariants:
 * - Refuses to dispatch `byo_override` routes onto Budds' server-billed gateway
 *   (`NUXT_OPENROUTER_API_KEY`); BYO lanes must use a dedicated BYO transport.
 * - Combines privacy, fallback, and payload-logging controls monotonically so
 *   route overrides can only tighten caller safety guarantees, never weaken them.
 */
export function applyLearnModelRouteToGenerateParams(
  baseParams: GenerateParams,
  route: ResolvedLearnModelRoute,
): GenerateParams {
  if (route.mode === 'legacy_passthrough') {
    return baseParams
  }
  if (route.mode === 'byo_override') {
    throw new Error(`BYO model override for slot ${route.slot} cannot dispatch through Budds server-billed gateway`)
  }

  const overrides = route.gatewayOverrides
  const mergedAllowProviderFallbacks = baseParams.allowProviderFallbacks === false || overrides.allowProviderFallbacks === false
    ? false
    : overrides.allowProviderFallbacks ?? baseParams.allowProviderFallbacks
  const mergedDenyDataCollection = Boolean(baseParams.denyProviderDataCollection || overrides.denyProviderDataCollection)
  const mergedRequireZdr = Boolean(baseParams.requireZeroDataRetention || overrides.requireZeroDataRetention)
  const mergedCollectLogPayload = baseParams.collectLogPayload === false || overrides.collectLogPayload === false
    ? false
    : overrides.collectLogPayload ?? baseParams.collectLogPayload

  const {
    providerOrder: _droppedProviderOrder,
    maxPrice: _droppedMaxPrice,
    reasoning: _droppedReasoning,
    ...restBaseParams
  } = baseParams

  return {
    ...restBaseParams,
    model: route.model,
    ...(overrides.providerOrder ? { providerOrder: [...overrides.providerOrder] } : {}),
    ...(overrides.reasoning ? { reasoning: overrides.reasoning } : {}),
    ...(overrides.maxPrice ? { maxPrice: overrides.maxPrice } : {}),
    ...(mergedAllowProviderFallbacks !== undefined ? { allowProviderFallbacks: mergedAllowProviderFallbacks } : {}),
    ...(mergedDenyDataCollection ? { denyProviderDataCollection: true } : {}),
    ...(mergedRequireZdr ? { requireZeroDataRetention: true } : {}),
    ...(mergedCollectLogPayload !== undefined ? { collectLogPayload: mergedCollectLogPayload } : {}),
    ...(restBaseParams.max_tokens === undefined && route.maxOutputTokens !== null
      ? { max_tokens: route.maxOutputTokens }
      : {}),
  }
}

/**
 * Resolves the effective `providerModel` to record on a `learnJobs` row or use
 * when loading job context. Preserves exact `legacyModel` passthrough when
 * `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` is off; supplies the resolved slot model
 * (including any valid per-slot env override) when enabled without requiring
 * legacy `LEARN_V2_*_MODEL` env vars.
 */
export function resolveLearnJobProviderModel(
  slot: LearnModelSlot,
  legacyModel: string | null | undefined,
  env?: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const trimmedLegacy = legacyModel?.trim() || ''
  const route = resolveLearnModelRoute(slot, { legacyModel: trimmedLegacy, env })
  return route.model.trim() || undefined
}

export type LearnModelCostTelemetrySink = (telemetry: LearnModelCostTelemetry) => void

/**
 * Emits payload-free cost and token telemetry only when open-weight routing is
 * active (`mode !== 'legacy_passthrough'`), preserving exact off-parity when
 * disabled and never retaining prompts, learner answers, or source excerpts.
 */
export function emitLearnModelCostTelemetry(
  route: ResolvedLearnModelRoute,
  response: Pick<GenerateResponse, 'model' | 'usage'>,
  sink?: LearnModelCostTelemetrySink,
): LearnModelCostTelemetry | null {
  if (route.mode === 'legacy_passthrough') {
    return null
  }
  const telemetry = buildLearnModelCostTelemetry(route, response)
  if (sink) {
    sink(telemetry)
  }
  else {
    console.info('learn.model_routing.telemetry', telemetry)
  }
  return telemetry
}

/**
 * Builds payload-free cost and token telemetry for observability without ever
 * retaining learner text, prompts, or source excerpts.
 */
export function buildLearnModelCostTelemetry(
  route: ResolvedLearnModelRoute,
  response: Pick<GenerateResponse, 'model' | 'usage'>,
): LearnModelCostTelemetry {
  const promptTokens = toNonNegativeSafeTokenCount(response.usage?.prompt_tokens) ?? 0
  const completionTokens = toNonNegativeSafeTokenCount(response.usage?.completion_tokens) ?? 0
  const explicitTotal = toNonNegativeSafeTokenCount(response.usage?.total_tokens)
  const totalTokens = explicitTotal !== null ? explicitTotal : promptTokens + completionTokens
  const rawCost = response.usage?.cost
  const costUsd = typeof rawCost === 'number' && Number.isFinite(rawCost) && rawCost >= 0
    ? Number(rawCost.toFixed(8))
    : null

  return {
    routingVersion: route.routingVersion,
    slot: route.slot,
    lane: route.lane,
    mode: route.mode,
    requestedModel: route.model,
    returnedModel: sanitizeTelemetryModelLabel(response.model),
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
  }
}
