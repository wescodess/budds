import type { GenerateParams, GenerateResponse } from './ai-gateway'
import { isAllowedModel } from './models'
import {
  LEARN_MODEL_ROUTING_VERSION,
  LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS,
  LEARN_SLOT_ENV_OVERRIDE_KEYS,
  getLearnModelSlotPolicy,
  isApprovedBaselineMasteryScorerModel,
  isLearnInferenceLane,
  isLearnOpenWeightRoutingEnabled,
  isObservedLearnModelCompatibleWithRequested,
  isReasoningCapableLearnModel,
  isServerLockedLearnSlot,
  type LearnDispatchPinnedSlot,
  type LearnDispatchSlotRouteSnapshot,
  type LearnInferenceLane,
  type LearnModelSlot,
  type LearnModelSlotPolicy,
} from '../../shared/learn-model-routing'

const STRICT_BYO_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,95}$/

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

/**
 * Allowlist-only telemetry model label sanitizer so adversarial or unexpected
 * provider `model` strings can never echo learner text or excerpts into logs.
 */
function sanitizeTelemetryModelLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.replace(/[^\x20-\x7e]/g, '').trim()
  if (!cleaned) return null
  return isAllowedLearnRouterModel(cleaned) ? cleaned : 'unknown'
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
    redactUpstreamErrorBody: true,
    ...(restBaseParams.max_tokens === undefined && route.maxOutputTokens !== null
      ? { max_tokens: route.maxOutputTokens }
      : {}),
  }
}

export { isObservedLearnModelCompatibleWithRequested }

/**
 * Captures the wire-affecting fields of a resolved R2/R4 Learn model route at
 * dispatch time so commit & reconciliation reconstruct the exact serialized
 * request digest without re-reading mutable live slot env vars (#829).
 */
export function snapshotLearnModelRouteForDispatch(
  route: ResolvedLearnModelRoute,
): LearnDispatchSlotRouteSnapshot {
  if (route.mode === 'byo_override') {
    throw new Error(`BYO model override for slot ${route.slot} cannot be snapshotted for server dispatch`)
  }
  if (route.slot !== 'R2_session_content' && route.slot !== 'R4_entailment_verifier') {
    throw new Error(`Dispatch route snapshot only supports R2/R4 slots, received ${route.slot}`)
  }
  const slot: LearnDispatchPinnedSlot = route.slot
  const model = route.model.trim()
  if (route.mode === 'legacy_passthrough') {
    return {
      routingVersion: route.routingVersion,
      mode: 'legacy_passthrough',
      slot,
      lane: route.lane,
      model,
      maxOutputTokens: null,
    }
  }
  const overrides = route.gatewayOverrides
  return {
    routingVersion: route.routingVersion,
    mode: 'open_weight_default',
    slot,
    lane: route.lane,
    model,
    maxOutputTokens: route.maxOutputTokens,
    ...(overrides.providerOrder && overrides.providerOrder.length > 0
      ? { providerOrder: [...overrides.providerOrder] }
      : {}),
    ...(overrides.allowProviderFallbacks !== undefined
      ? { allowProviderFallbacks: overrides.allowProviderFallbacks }
      : {}),
    ...(overrides.denyProviderDataCollection !== undefined
      ? { denyProviderDataCollection: overrides.denyProviderDataCollection }
      : {}),
    ...(overrides.requireZeroDataRetention !== undefined
      ? { requireZeroDataRetention: overrides.requireZeroDataRetention }
      : {}),
    ...(overrides.collectLogPayload !== undefined
      ? { collectLogPayload: overrides.collectLogPayload }
      : {}),
    ...(overrides.reasoning !== undefined
      ? { reasoningEnabled: overrides.reasoning.enabled }
      : {}),
    ...(overrides.maxPrice !== undefined
      ? {
          maxPricePer1M: {
            prompt: overrides.maxPrice.prompt,
            completion: overrides.maxPrice.completion,
          },
        }
      : {}),
  }
}

/**
 * Reconstructs a `ResolvedLearnModelRoute` deterministically from a persisted
 * dispatch route snapshot without consulting live environment variables (#829).
 */
export function reconstructLearnModelRouteFromDispatchSnapshot(
  snapshot: LearnDispatchSlotRouteSnapshot,
): ResolvedLearnModelRoute {
  const policy = getLearnModelSlotPolicy(snapshot.slot)
  if (snapshot.mode === 'legacy_passthrough') {
    return {
      routingVersion: snapshot.routingVersion,
      mode: 'legacy_passthrough',
      slot: snapshot.slot,
      lane: snapshot.lane,
      authority: policy.authority,
      model: snapshot.model,
      guardModel: null,
      fallbackModel: null,
      maxOutputTokens: null,
      byoOverrideRejected: false,
      gatewayOverrides: {},
    }
  }
  const gatewayOverrides: LearnModelGatewayOverrides = {
    ...(snapshot.providerOrder && snapshot.providerOrder.length > 0
      ? { providerOrder: [...snapshot.providerOrder] }
      : {}),
    ...(snapshot.allowProviderFallbacks !== undefined
      ? { allowProviderFallbacks: snapshot.allowProviderFallbacks }
      : {}),
    ...(snapshot.denyProviderDataCollection !== undefined
      ? { denyProviderDataCollection: snapshot.denyProviderDataCollection }
      : {}),
    ...(snapshot.requireZeroDataRetention !== undefined
      ? { requireZeroDataRetention: snapshot.requireZeroDataRetention }
      : {}),
    ...(snapshot.collectLogPayload !== undefined
      ? { collectLogPayload: snapshot.collectLogPayload }
      : {}),
    ...(snapshot.reasoningEnabled !== undefined
      ? { reasoning: { enabled: snapshot.reasoningEnabled } }
      : {}),
    ...(snapshot.maxPricePer1M !== undefined
      ? {
          maxPrice: {
            prompt: snapshot.maxPricePer1M.prompt,
            completion: snapshot.maxPricePer1M.completion,
          },
        }
      : {}),
  }
  return {
    routingVersion: snapshot.routingVersion,
    mode: 'open_weight_default',
    slot: snapshot.slot,
    lane: snapshot.lane,
    authority: policy.authority,
    model: snapshot.model,
    guardModel: policy.guardModel ?? null,
    fallbackModel: policy.fallbackModel,
    maxOutputTokens: snapshot.maxOutputTokens,
    byoOverrideRejected: false,
    gatewayOverrides,
  }
}

/**
 * Reconstructs a deterministic historical R2/R4 route from durable pre-upgrade
 * job fields (`model`, `mode`) without reading mutable live environment vars.
 * Returns `null` when an `open_weight_default` model is not an allowlisted Learn
 * router model and therefore cannot be unambiguously reconstructed.
 */
export function reconstructHistoricalLearnModelRoute(
  slot: LearnDispatchPinnedSlot,
  model: string,
  mode: 'legacy_passthrough' | 'open_weight_default',
): ResolvedLearnModelRoute | null {
  const trimmed = model.trim()
  if (!trimmed) return null
  if (mode === 'legacy_passthrough') {
    return resolveLearnModelRoute(slot, {
      legacyModel: trimmed,
      enabled: false,
    })
  }
  if (!isAllowedLearnRouterModel(trimmed)) {
    return null
  }
  const envKey = LEARN_SLOT_ENV_OVERRIDE_KEYS[slot]
  const reconstructed = resolveLearnModelRoute(slot, {
    legacyModel: '',
    enabled: true,
    env: { [envKey]: trimmed },
  })
  return reconstructed.model === trimmed ? reconstructed : null
}

/**
 * Prevents rolled-back (`LEARN_OPEN_WEIGHT_ROUTING_ENABLED=false`) workers or
 * retries from dispatching a previously routed job through `legacy_passthrough`
 * without reasoning/privacy/pin controls. Preserves exact `storedModel`
 * passthrough for ordinary unmarked legacy jobs (#642), even if legacy env
 * vars are later rotated or cleared.
 */
export function resolveLearnRollbackSafeLegacyModel(
  storedModel: string | null | undefined,
  legacyEnvModel: string | null | undefined,
  env?: Readonly<Record<string, string | undefined>>,
  storedModelRoutingVersion?: string | null | undefined,
): string {
  const trimmedStored = storedModel?.trim() || ''
  const trimmedLegacyEnv = legacyEnvModel?.trim() || ''
  if (!trimmedStored) return ''
  if (!isLearnOpenWeightRoutingEnabled(env) && Boolean(storedModelRoutingVersion?.trim())) {
    return trimmedLegacyEnv
  }
  return trimmedStored
}

/**
 * Resolves the effective `providerModel` to record on a `learnJobs` row or use
 * when loading job context. Preserves exact `legacyModel` passthrough when
 * `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` is off for unmarked legacy jobs; prevents
 * rolled-back routed job rows (carrying `storedModelRoutingVersion`) from
 * running unguarded in `legacy_passthrough`; supplies the resolved slot model
 * (including any valid per-slot env override) when enabled without requiring
 * legacy `LEARN_V2_*_MODEL` env vars.
 */
export function resolveLearnJobProviderModel(
  slot: LearnModelSlot,
  legacyModel: string | null | undefined,
  env?: Readonly<Record<string, string | undefined>>,
  fallbackLegacyEnvModel?: string | null | undefined,
  storedModelRoutingVersion?: string | null | undefined,
): string | undefined {
  const safeLegacy = resolveLearnRollbackSafeLegacyModel(
    legacyModel,
    fallbackLegacyEnvModel,
    env,
    storedModelRoutingVersion,
  )
  const route = resolveLearnModelRoute(slot, { legacyModel: safeLegacy, env })
  return route.model.trim() || undefined
}

/**
 * Resolves the authoritative baseline mastery scorer model when R5 open-weight
 * dual-family certification is NOT enabled (`LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED=false`).
 * - When `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` is off: returns `contentProviderModel`
 *   verbatim for exact #642 capability-off parity.
 * - When `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` is on and `contentProviderModel` is an
 *   uncertified open-weight content generator model (e.g. `mistralai/mistral-small-2603`),
 *   refuses to silently promote it to authoritative mastery scorer and instead resolves
 *   an explicit baseline scorer (`LEARN_V2_MASTERY_MODEL` / `LEARN_V2_SESSION_CONTENT_MODEL`),
 *   failing closed (`undefined`) if none is configured or if it is an open-weight model.
 */
/**
 * Returns true when compatibility baseline mastery scoring must enforce the
 * approved proprietary scorer allowlist (`LEARN_BASELINE_PROPRIETARY_SCORER_MODELS`):
 * - Always when `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` is enabled.
 * - After emergency rollback (`LEARN_OPEN_WEIGHT_ROUTING_ENABLED=false`) when
 *   the published `sessionContent` row carries explicit `modelRoutingVersion`
 *   provenance (meaning it was produced under enabled open-weight routing),
 *   preserving exact #642 off-parity for ordinary legacy content even when
 *   legacy env vars are later modified or cleared.
 */
export function requiresApprovedBaselineMasteryScorer(
  contentProviderModel: string | null | undefined,
  env?: Readonly<Record<string, string | undefined>>,
  contentModelRoutingVersion?: string | null,
): boolean {
  if (isLearnOpenWeightRoutingEnabled(env)) {
    return true
  }
  const trimmedContent = contentProviderModel?.trim() || ''
  if (!trimmedContent) {
    return false
  }
  return Boolean(contentModelRoutingVersion?.trim())
}

export function resolveLearnBaselineMasteryScorerModel(
  contentProviderModel: string | null | undefined,
  env?: Readonly<Record<string, string | undefined>>,
  contentModelRoutingVersion?: string | null,
): string | undefined {
  const trimmedContent = contentProviderModel?.trim() || ''
  if (!requiresApprovedBaselineMasteryScorer(contentProviderModel, env, contentModelRoutingVersion)) {
    return trimmedContent ? (contentProviderModel ?? undefined) : undefined
  }
  if (trimmedContent && isApprovedBaselineMasteryScorerModel(trimmedContent)) {
    return trimmedContent
  }
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  const configuredBaseline = source?.LEARN_V2_MASTERY_MODEL?.trim()
    || source?.LEARN_V2_SESSION_CONTENT_MODEL?.trim()
    || ''
  if (!configuredBaseline || !isApprovedBaselineMasteryScorerModel(configuredBaseline)) {
    return undefined
  }
  return configuredBaseline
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
