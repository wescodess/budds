import type { GenerateParams, GenerateResponse } from './ai-gateway'
import { isAllowedModel } from './models'
import {
  LEARN_MODEL_ROUTING_VERSION,
  LEARN_SLOT_ENV_OVERRIDE_KEYS,
  getLearnModelSlotPolicy,
  isLearnOpenWeightRoutingEnabled,
  isServerLockedLearnSlot,
  type LearnInferenceLane,
  type LearnModelSlot,
  type LearnModelSlotPolicy,
} from '../../shared/learn-model-routing'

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

function readValidSlotEnvOverride(
  slot: LearnModelSlot,
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  if (!source) return null
  const envKey = LEARN_SLOT_ENV_OVERRIDE_KEYS[slot]
  const candidate = source[envKey]?.trim()
  if (!candidate) return null
  return isAllowedModel(candidate) ? candidate : null
}

function normalizeByoModel(byoModel?: string | null): string | null {
  if (typeof byoModel !== 'string') return null
  const trimmed = byoModel.trim()
  if (!trimmed || trimmed.length > 160) return null
  if (/[\r\n\0]/.test(trimmed)) return null
  return trimmed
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

  const normalizedByo = normalizeByoModel(options.byoModel)
  const wantsByo = lane !== 'lane1_open_default' && normalizedByo !== null
  const serverLocked = isServerLockedLearnSlot(slot)

  if (wantsByo && !serverLocked) {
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
        denyProviderDataCollection: true,
        requireZeroDataRetention: policy.requireZeroDataRetention,
      },
    }
  }

  const envModel = readValidSlotEnvOverride(slot, options.env)
  const selectedModel = envModel ?? policy.defaultModel
  const usesDefaultProviderPin = envModel === null

  const gatewayOverrides: LearnModelGatewayOverrides = {
    allowProviderFallbacks: usesDefaultProviderPin ? policy.allowProviderFallbacks : true,
    denyProviderDataCollection: policy.denyProviderDataCollection,
    requireZeroDataRetention: policy.requireZeroDataRetention,
    ...(usesDefaultProviderPin && policy.providerOrder.length > 0
      ? { providerOrder: [...policy.providerOrder] }
      : {}),
    ...(policy.disableReasoning && usesDefaultProviderPin
      ? { reasoning: { enabled: false } }
      : {}),
    maxPrice: {
      prompt: policy.maxPricePer1M.prompt,
      completion: policy.maxPricePer1M.completion,
    },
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
    byoOverrideRejected: wantsByo && serverLocked,
    gatewayOverrides,
  }
}

/**
 * Merges a resolved route onto a `GenerateParams` payload while keeping
 * `legacy_passthrough` completely untouched (byte-for-byte #642 off-parity).
 */
export function applyLearnModelRouteToGenerateParams(
  baseParams: GenerateParams,
  route: ResolvedLearnModelRoute,
): GenerateParams {
  if (route.mode === 'legacy_passthrough') {
    return baseParams
  }

  return {
    ...baseParams,
    model: route.model,
    ...route.gatewayOverrides,
    ...(baseParams.max_tokens === undefined && route.maxOutputTokens !== null
      ? { max_tokens: route.maxOutputTokens }
      : {}),
  }
}

/**
 * Builds payload-free cost and token telemetry for observability without ever
 * retaining learner text, prompts, or source excerpts.
 */
export function buildLearnModelCostTelemetry(
  route: ResolvedLearnModelRoute,
  response: Pick<GenerateResponse, 'model' | 'usage'>,
): LearnModelCostTelemetry {
  const promptTokens = Number.isFinite(response.usage?.prompt_tokens) ? response.usage.prompt_tokens : 0
  const completionTokens = Number.isFinite(response.usage?.completion_tokens) ? response.usage.completion_tokens : 0
  const totalTokens = Number.isFinite(response.usage?.total_tokens)
    ? response.usage.total_tokens
    : promptTokens + completionTokens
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
    returnedModel: typeof response.model === 'string' && response.model.trim() ? response.model.trim() : null,
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
  }
}
