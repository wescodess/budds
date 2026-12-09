import routingConfigJson from './learn-model-routing.json'

export const LEARN_MODEL_ROUTING_VERSION = 'learn-model-routing.v1' as const

/**
 * Compile-time default capability state matching #642 dark-merge parity:
 * open-weight routing stays OFF until explicitly opted in via
 * LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true.
 */
export const LEARN_OPEN_WEIGHT_ROUTING_DEFAULT_ENABLED = false as const

export const LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY = 'LEARN_OPEN_WEIGHT_ROUTING_ENABLED' as const

export const LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY = 'LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED' as const

export const LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_ENV_KEY = 'LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL' as const

export const OPEN_WEIGHT_R5_SCORER_EPOCH = 'learn-v2.open-weight-r5-cascade.v1' as const

export const OPEN_WEIGHT_R5_SCORER_VERSION = 'learn-v2.open-weight-mastery-cascade.v1' as const

export const LEARN_MODEL_SLOTS = [
  'R1_blueprint',
  'R2_session_content',
  'R3_socratic_tutor',
  'R4_entailment_verifier',
  'R5_mastery_scorer',
  'R6_interactive_lab',
] as const

export type LearnModelSlot = typeof LEARN_MODEL_SLOTS[number]

export const LEARN_INFERENCE_LANES = [
  'lane1_open_default',
  'lane2_local_bridge',
  'lane3_remote_mcp',
  'lane4_byok',
] as const

export type LearnInferenceLane = typeof LEARN_INFERENCE_LANES[number]

export type LearnSlotAuthority = 'server_locked' | 'byo_overridable'

export interface LearnModelSlotPolicy {
  readonly slot: LearnModelSlot
  readonly description: string
  readonly authority: LearnSlotAuthority
  readonly defaultModel: string
  readonly guardModel?: string
  readonly fallbackModel: string
  readonly providerOrder: readonly string[]
  readonly guardProviderOrder?: readonly string[]
  readonly allowProviderFallbacks: boolean
  readonly denyProviderDataCollection: boolean
  readonly requireZeroDataRetention: boolean
  readonly disableReasoning: boolean
  readonly guardDisableReasoning?: boolean
  readonly maxOutputTokens: number
  readonly maxPricePer1M: {
    readonly prompt: number
    readonly completion: number
  }
  readonly guardMaxPricePer1M?: {
    readonly prompt: number
    readonly completion: number
  }
}

export interface LearnModelRoutingTable {
  readonly version: typeof LEARN_MODEL_ROUTING_VERSION
  readonly benchmarkRef: string
  readonly pinnedAt: string
  readonly sessionCostTargetUsd: number
  readonly slots: Readonly<Record<LearnModelSlot, LearnModelSlotPolicy>>
}

export const LEARN_SERVER_LOCKED_SLOTS: ReadonlySet<LearnModelSlot> = new Set([
  'R4_entailment_verifier',
  'R5_mastery_scorer',
])

export const LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS = Object.freeze([
  'qwen/qwen3-32b',
  'mistralai/mistral-small-2603',
  'deepseek/deepseek-v3.2',
  'qwen/qwen3-235b-a22b-2507',
  'meta-llama/llama-4-maverick',
] as const)

/**
 * Additional open-weight models in the server model allowlist (`server/utils/models.ts`)
 * that can be selected via per-slot `LEARN_MODEL_SLOT_*` env overrides and must also
 * fail closed / fall back safely under emergency rollback or baseline mastery isolation.
 */
export const LEARN_OPEN_WEIGHT_ALLOWLISTED_MODELS = Object.freeze([
  ...LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS,
  'meta-llama/llama-3.1-70b-instruct',
  'deepseek/deepseek-chat-v3-0324',
  'mistralai/mistral-large-latest',
] as const)

/**
 * Subset of Learn router models that accept OpenRouter's `reasoning` parameter
 * (so sending `reasoning: { enabled: false }` alongside `require_parameters: true`
 * succeeds). Non-reasoning models — including `qwen/qwen3-235b-a22b-2507`
 * (Instruct-2507 non-thinking variant) and rollback models (`openai/gpt-4o-mini`,
 * `anthropic/claude-3.5-haiku`, `meta-llama/llama-4-maverick`) — are intentionally
 * excluded so OpenRouter never rejects requests under `require_parameters: true`.
 */
export const LEARN_REASONING_CAPABLE_MODELS: ReadonlySet<string> = new Set([
  'qwen/qwen3-32b',
  'mistralai/mistral-small-2603',
  'deepseek/deepseek-v3.2',
])

export function isReasoningCapableLearnModel(model: string): boolean {
  return LEARN_REASONING_CAPABLE_MODELS.has(model.trim())
}

export function isOpenWeightBenchmarkedLearnModel(model: string): boolean {
  const normalized = model.trim().toLowerCase()
  if (!normalized) return false
  return LEARN_OPEN_WEIGHT_BENCHMARKED_MODELS.some(candidate => (
    normalized === candidate
    || normalized.startsWith(`${candidate}:`)
    || normalized.startsWith(`${candidate}-`)
  ))
}

export function isOpenWeightLearnModel(model: string): boolean {
  const normalized = model.trim().toLowerCase()
  if (!normalized) return false
  return LEARN_OPEN_WEIGHT_ALLOWLISTED_MODELS.some(candidate => (
    normalized === candidate
    || normalized.startsWith(`${candidate}:`)
    || normalized.startsWith(`${candidate}-`)
  ))
}

/**
 * Approved proprietary baseline mastery scorer models permitted when
 * `LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true` (or after emergency rollback of
 * open-weight-generated content) while `LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED`
 * remains `false`. Prevents uncertified open-weight models (including non-benchmarked
 * open-weight allowlist entries such as `meta-llama/llama-3.1-70b-instruct`) from
 * silently serving as authoritative mastery scorers before R5 dual-family certification.
 */
export const LEARN_BASELINE_PROPRIETARY_SCORER_MODELS: ReadonlySet<string> = new Set([
  'openai/gpt-4o-mini',
  'openai/gpt-4o',
  'anthropic/claude-3.5-haiku',
  'anthropic/claude-sonnet-4-5',
  'google/gemini-2.5-flash-preview',
])

export function isApprovedBaselineMasteryScorerModel(model: string): boolean {
  return LEARN_BASELINE_PROPRIETARY_SCORER_MODELS.has(model.trim())
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

export const LEARN_MODEL_ROUTING_TABLE = deepFreeze(structuredClone(routingConfigJson)) as LearnModelRoutingTable

export const LEARN_SLOT_ENV_OVERRIDE_KEYS: Readonly<Record<LearnModelSlot, string>> = Object.freeze({
  R1_blueprint: 'LEARN_MODEL_SLOT_R1_BLUEPRINT',
  R2_session_content: 'LEARN_MODEL_SLOT_R2_SESSION_CONTENT',
  R3_socratic_tutor: 'LEARN_MODEL_SLOT_R3_SOCRATIC_TUTOR',
  R4_entailment_verifier: 'LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER',
  R5_mastery_scorer: 'LEARN_MODEL_SLOT_R5_MASTERY_SCORER',
  R6_interactive_lab: 'LEARN_MODEL_SLOT_R6_INTERACTIVE_LAB',
})

export type LearnDispatchPinnedSlot = 'R2_session_content' | 'R4_entailment_verifier'

export interface LearnDispatchSlotRouteSnapshot {
  readonly routingVersion: typeof LEARN_MODEL_ROUTING_VERSION
  readonly mode: 'legacy_passthrough' | 'open_weight_default'
  readonly slot: LearnDispatchPinnedSlot
  readonly lane: LearnInferenceLane
  readonly model: string
  readonly maxOutputTokens: number | null
  readonly providerOrder?: string[]
  readonly allowProviderFallbacks?: boolean
  readonly denyProviderDataCollection?: boolean
  readonly requireZeroDataRetention?: boolean
  readonly collectLogPayload?: boolean
  readonly reasoningEnabled?: boolean
  readonly maxPricePer1M?: {
    readonly prompt: number
    readonly completion: number
  }
}

export interface LearnPhaseDDispatchRouteSnapshot {
  readonly r2?: LearnDispatchSlotRouteSnapshot
  readonly r4?: LearnDispatchSlotRouteSnapshot
}

/**
 * Approved canonical vendor/slug aliases that upstream providers or OpenRouter
 * may report in `response.model` for a requested Learn router model.
 * Kept strictly explicit so weaker/smaller sibling variants (e.g. `gpt-4o-mini`
 * when `gpt-4o` was requested) or unrelated models always fail closed.
 */
export const LEARN_MODEL_OBSERVED_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'anthropic/claude-3.5-haiku': Object.freeze(['anthropic/claude-3-5-haiku']),
  'anthropic/claude-sonnet-4-5': Object.freeze([
    'anthropic/claude-sonnet-4.5',
    'anthropic/claude-4.5-sonnet',
    'anthropic/claude-4-5-sonnet',
  ]),
  'deepseek/deepseek-v3.2': Object.freeze(['deepseek/deepseek-v3-2']),
  'deepseek/deepseek-chat-v3-0324': Object.freeze(['deepseek/deepseek-v3-0324']),
  'qwen/qwen3-235b-a22b-2507': Object.freeze(['qwen/qwen3-235b-a22b-instruct-2507']),
})

const STRICT_OBSERVED_MODEL_ASCII_RE = /^[\x20-\x7e]{1,200}$/
const SNAPSHOT_YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const SNAPSHOT_YYYYMMDD_RE = /^(\d{4})(\d{2})(\d{2})$/
const SNAPSHOT_YYYY_MM_RE = /^(\d{4})-(\d{2})$/
const SNAPSHOT_YYMM_RE = /^(\d{2})(\d{2})$/
const SNAPSHOT_MM_DD_RE = /^(\d{2})-(\d{2})$/
const MIN_SNAPSHOT_YEAR = 2020
const MAX_SNAPSHOT_YEAR = 2099

function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (
    !Number.isSafeInteger(year)
    || !Number.isSafeInteger(month)
    || !Number.isSafeInteger(day)
    || year < MIN_SNAPSHOT_YEAR
    || year > MAX_SNAPSHOT_YEAR
    || month < 1
    || month > 12
    || day < 1
    || day > 31
  ) {
    return false
  }
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
  )
}

function isValidCalendarDateSnapshotSuffix(suffix: string): boolean {
  const ymdDash = SNAPSHOT_YYYY_MM_DD_RE.exec(suffix)
  if (ymdDash) {
    return isValidCalendarYmd(Number(ymdDash[1]), Number(ymdDash[2]), Number(ymdDash[3]))
  }
  const ymdCompact = SNAPSHOT_YYYYMMDD_RE.exec(suffix)
  if (ymdCompact) {
    return isValidCalendarYmd(Number(ymdCompact[1]), Number(ymdCompact[2]), Number(ymdCompact[3]))
  }
  const ymDash = SNAPSHOT_YYYY_MM_RE.exec(suffix)
  if (ymDash) {
    const year = Number(ymDash[1])
    const month = Number(ymDash[2])
    return isValidCalendarYmd(year, month, 1)
  }
  const yymm = SNAPSHOT_YYMM_RE.exec(suffix)
  if (yymm) {
    const year = 2000 + Number(yymm[1])
    const month = Number(yymm[2])
    return isValidCalendarYmd(year, month, 1)
  }
  const mmdd = SNAPSHOT_MM_DD_RE.exec(suffix)
  if (mmdd) {
    const month = Number(mmdd[1])
    const day = Number(mmdd[2])
    // Validate month/day against a leap year so 02-29 is permitted while 02-30/04-31/99-00 fail closed.
    return isValidCalendarYmd(2024, month, day)
  }
  return false
}

function stripGatewayModelPrefix(normalized: string): string {
  return normalized.startsWith('openrouter/') ? normalized.slice('openrouter/'.length) : normalized
}

function splitVendorAndSlug(model: string): { vendor: string | null, slug: string } {
  const slashIndex = model.indexOf('/')
  if (slashIndex <= 0 || slashIndex === model.length - 1) {
    return { vendor: null, slug: model }
  }
  return {
    vendor: model.slice(0, slashIndex),
    slug: model.slice(slashIndex + 1),
  }
}

function matchesSlugOrDateSnapshot(observedSlug: string, candidateSlug: string): boolean {
  if (observedSlug === candidateSlug) return true
  if (!observedSlug.startsWith(`${candidateSlug}-`)) return false
  const suffix = observedSlug.slice(candidateSlug.length + 1)
  return isValidCalendarDateSnapshotSuffix(suffix)
}

/**
 * Validates that a provider-reported `observedModel` matches the frozen
 * `requestedModel` (allowing case normalization, optional `openrouter/` gateway
 * prefix, upstream vendor-prefix omission, explicit approved aliases, and
 * strict calendar date snapshot suffixes such as `-20260317` or `-2024-07-18`).
 * Fails closed on cross-vendor mismatches, variant downgrades (e.g. `gpt-4o` ->
 * `gpt-4o-mini`), unapproved suffixes, or unrelated model substitutions.
 */
export function isObservedLearnModelCompatibleWithRequested(
  requestedModel: string,
  observedModel: string,
): boolean {
  if (typeof requestedModel !== 'string' || typeof observedModel !== 'string') return false
  if (
    !STRICT_OBSERVED_MODEL_ASCII_RE.test(requestedModel)
    || !STRICT_OBSERVED_MODEL_ASCII_RE.test(observedModel)
  ) {
    return false
  }
  const reqTrimmed = requestedModel.trim()
  const obsTrimmed = observedModel.trim()
  if (!reqTrimmed || !obsTrimmed) {
    return false
  }
  const reqCanonical = stripGatewayModelPrefix(reqTrimmed.toLowerCase())
  const obsCanonical = stripGatewayModelPrefix(obsTrimmed.toLowerCase())
  if (!reqCanonical || !obsCanonical) return false

  const reqParts = splitVendorAndSlug(reqCanonical)
  const obsParts = splitVendorAndSlug(obsCanonical)

  if (reqParts.vendor !== null) {
    if (obsParts.vendor !== null && obsParts.vendor !== reqParts.vendor) {
      return false
    }
  }
  else if (obsParts.vendor !== null) {
    return false
  }

  const aliasEntries = LEARN_MODEL_OBSERVED_ALIASES[reqCanonical] ?? []
  const candidateSlugs = new Set<string>([reqParts.slug])
  for (const alias of aliasEntries) {
    const aliasParts = splitVendorAndSlug(alias.toLowerCase())
    if (reqParts.vendor === null || aliasParts.vendor === reqParts.vendor || aliasParts.vendor === null) {
      candidateSlugs.add(aliasParts.slug)
    }
  }

  for (const candidateSlug of candidateSlugs) {
    if (matchesSlugOrDateSnapshot(obsParts.slug, candidateSlug)) {
      return true
    }
  }
  return false
}

export function isLearnModelSlot(value: string): value is LearnModelSlot {
  return (LEARN_MODEL_SLOTS as readonly string[]).includes(value)
}

export function isLearnInferenceLane(value: string): value is LearnInferenceLane {
  return (LEARN_INFERENCE_LANES as readonly string[]).includes(value)
}

export function getLearnModelFamily(model: string): string | null {
  const trimmed = model.trim()
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex <= 0 || slashIndex === trimmed.length - 1) return null
  return trimmed.slice(0, slashIndex).toLowerCase()
}

export function isServerLockedLearnSlot(slot: LearnModelSlot): boolean {
  return LEARN_SERVER_LOCKED_SLOTS.has(slot)
}

export function isLearnOpenWeightRoutingEnabled(
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  if (!source) return LEARN_OPEN_WEIGHT_ROUTING_DEFAULT_ENABLED
  return source[LEARN_OPEN_WEIGHT_ROUTING_ENV_KEY]?.trim() === 'true'
}

export interface CertifiedOpenWeightR5Pair {
  readonly epoch: typeof OPEN_WEIGHT_R5_SCORER_EPOCH
  readonly scorerVersion: typeof OPEN_WEIGHT_R5_SCORER_VERSION
  readonly primaryModel: string
  readonly guardModel: string
  readonly tieBreakerModel: string | null
}

/**
 * R5 open-weight dual-family mastery scoring stays default-off behind BOTH
 * LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true AND explicit dual-family certification,
 * bound strictly to the reviewed default primary/guard pair (`qwen/qwen3-32b` +
 * `deepseek/deepseek-v3.2`) so uncertified slot overrides cannot execute under
 * the certified epoch.
 */
export function isOpenWeightR5ScorerCertified(
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  if (!isLearnOpenWeightRoutingEnabled(env)) return false
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  if (!source) return false
  if (source[LEARN_OPEN_WEIGHT_R5_CERTIFIED_ENV_KEY]?.trim() !== 'true') return false
  const slotOverride = source[LEARN_SLOT_ENV_OVERRIDE_KEYS.R5_mastery_scorer]?.trim()
  if (slotOverride && slotOverride !== LEARN_MODEL_ROUTING_TABLE.slots.R5_mastery_scorer.defaultModel) {
    return false
  }
  return true
}

/**
 * Resolves the reviewed R5 dual-family scorer pair (`primaryModel` + `guardModel`,
 * plus optional distinct third-family `tieBreakerModel` when configured via
 * `LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL`). Returns `null` whenever R5
 * certification is off or any configured model fails family/allowlist checks.
 */
export function resolveCertifiedOpenWeightR5Pair(
  env?: Readonly<Record<string, string | undefined>>,
): CertifiedOpenWeightR5Pair | null {
  if (!isOpenWeightR5ScorerCertified(env)) return null
  const policy = LEARN_MODEL_ROUTING_TABLE.slots.R5_mastery_scorer
  const primaryModel = policy.defaultModel.trim()
  const guardModel = policy.guardModel?.trim() ?? ''
  const primaryFamily = getLearnModelFamily(primaryModel)
  const guardFamily = getLearnModelFamily(guardModel)
  if (!primaryModel || !guardModel || !primaryFamily || !guardFamily || primaryFamily === guardFamily) {
    return null
  }
  const source = env ?? (typeof process !== 'undefined' ? process.env : undefined)
  const rawTieBreaker = source?.[LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_ENV_KEY]?.trim() ?? ''
  let tieBreakerModel: string | null = null
  if (rawTieBreaker) {
    const tieBreakerFamily = getLearnModelFamily(rawTieBreaker)
    if (
      !isApprovedBaselineMasteryScorerModel(rawTieBreaker)
      || !tieBreakerFamily
      || tieBreakerFamily === primaryFamily
      || tieBreakerFamily === guardFamily
    ) {
      return null
    }
    tieBreakerModel = rawTieBreaker
  }
  return {
    epoch: OPEN_WEIGHT_R5_SCORER_EPOCH,
    scorerVersion: OPEN_WEIGHT_R5_SCORER_VERSION,
    primaryModel,
    guardModel,
    tieBreakerModel,
  }
}

export function getLearnModelSlotPolicy(slot: LearnModelSlot): LearnModelSlotPolicy {
  if (typeof slot !== 'string' || !isLearnModelSlot(slot)) {
    throw new Error(`Unknown Learn model routing slot: ${String(slot)}`)
  }
  const policy = LEARN_MODEL_ROUTING_TABLE.slots[slot]
  if (!policy) {
    throw new Error(`Unknown Learn model routing slot: ${String(slot)}`)
  }
  return policy
}

function assertPositiveFinitePricePair(
  price: { readonly prompt: number, readonly completion: number } | undefined,
  label: string,
): void {
  if (
    !price
    || typeof price.prompt !== 'number'
    || typeof price.completion !== 'number'
    || !Number.isFinite(price.prompt)
    || !Number.isFinite(price.completion)
    || price.prompt <= 0
    || price.completion <= 0
  ) {
    throw new Error(`${label} must have finite positive prompt and completion caps`)
  }
}

/**
 * Verifies static integrity of the versioned routing table at module/test time.
 * Ensures R4 and R5 stay server-locked with zero-data-retention and data-collection
 * denied, and every slot has positive bounded output tokens and pricing caps.
 */
export function validateLearnModelRoutingTable(table: LearnModelRoutingTable = LEARN_MODEL_ROUTING_TABLE): void {
  if (table.version !== LEARN_MODEL_ROUTING_VERSION) {
    throw new Error(`Unexpected Learn model routing version: ${table.version}`)
  }
  for (const slot of LEARN_MODEL_SLOTS) {
    const policy = table.slots[slot]
    if (!policy || policy.slot !== slot) {
      throw new Error(`Missing or mismatched routing policy for slot ${slot}`)
    }
    if (!policy.defaultModel.trim() || !policy.fallbackModel.trim()) {
      throw new Error(`Slot ${slot} must pin non-empty defaultModel and fallbackModel`)
    }
    if (policy.guardModel !== undefined) {
      if (typeof policy.guardModel !== 'string' || !policy.guardModel.trim()) {
        throw new Error(`Slot ${slot} guardModel must be a non-empty string when provided`)
      }
      const defaultFamily = getLearnModelFamily(policy.defaultModel)
      const guardFamily = getLearnModelFamily(policy.guardModel)
      if (!defaultFamily || !guardFamily || defaultFamily === guardFamily) {
        throw new Error(`Slot ${slot} guardModel must come from a distinct model family than defaultModel`)
      }
    }
    if (!policy.denyProviderDataCollection) {
      throw new Error(`Slot ${slot} must deny provider data collection`)
    }
    if (LEARN_SERVER_LOCKED_SLOTS.has(slot)) {
      if (policy.authority !== 'server_locked') {
        throw new Error(`Authoritative slot ${slot} must remain server_locked`)
      }
      if (!policy.requireZeroDataRetention) {
        throw new Error(`Authoritative slot ${slot} must require zero data retention`)
      }
    }
    if (!Number.isSafeInteger(policy.maxOutputTokens) || policy.maxOutputTokens < 128 || policy.maxOutputTokens > 16_384) {
      throw new Error(`Slot ${slot} maxOutputTokens is out of bounds`)
    }
    assertPositiveFinitePricePair(policy.maxPricePer1M, `Slot ${slot} maxPricePer1M`)
    if (policy.guardMaxPricePer1M !== undefined) {
      assertPositiveFinitePricePair(policy.guardMaxPricePer1M, `Slot ${slot} guardMaxPricePer1M`)
    }
  }
}
