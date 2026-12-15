import {
  BYOK_PROVIDER_LABELS,
  BYOK_PROVIDERS,
  isByokProvider,
  type ByokConnectionSource,
  type ByokCredentialStatus,
  type ByokProvider,
} from '~~/shared/learn-m3-byok-crypto'
import {
  BYOK_API_KEY_RE,
  BYOK_KEY_ID_LOOKUP_RE,
  BYOK_MASKED_SUFFIX_RE,
  BYOK_PKCE_CHALLENGE_RE,
  BYOK_PKCE_CODE_RE,
  BYOK_PKCE_STATE_RE,
  M3_BYOK_DEFAULT_CALLBACK_PATH,
  M3_BYOK_OPENROUTER_AUTH_URL,
} from '~~/shared/learn-m3-byok-vault'
import {
  BUDDS_HARNESS_LANES,
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_REMOTE_MCP_ENDPOINT_URL,
  isSafeHarnessText,
  type BuddsHarnessLane,
} from '~~/shared/learn-m3-harness-mcp'
import {
  buildMcpToolsList,
  isValidGrantId,
  type M3McpToolManifestItem,
  type M3OAuthScope,
} from '~~/shared/learn-m3-oauth-mcp'
import { getErrorMessage } from '~~/shared/errors'

// ============================================================================
// Warm Focus Semantic Token Classes (Zero Raw Hex / Zero Ratchet Violations)
// ============================================================================

export const HARNESS_FOCUS_RING
  = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:ring-0'

export const HARNESS_BTN_PRIMARY
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2 text-sm font-semibold leading-[1.3] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HARNESS_FOCUS_RING}`

export const HARNESS_BTN_OUTLINE
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HARNESS_FOCUS_RING}`

export const HARNESS_BTN_GHOST
  = `inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HARNESS_FOCUS_RING}`

export const HARNESS_BTN_DANGER_OUTLINE
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-destructive bg-transparent px-3.5 py-2 text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HARNESS_FOCUS_RING}`

export const HARNESS_BTN_DANGER_FILL
  = `inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-destructive px-4 py-2 text-sm font-semibold leading-[1.3] text-white dark:text-background transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${HARNESS_FOCUS_RING}`

export const HARNESS_INPUT
  = `min-h-11 w-full max-w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 ${HARNESS_FOCUS_RING}`

export const HARNESS_SELECT
  = `min-h-11 w-full max-w-full rounded-xl border border-input bg-background py-2 pr-8 pl-3 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${HARNESS_FOCUS_RING}`

export const HARNESS_BRIDGE_PAIR_COMMAND = 'npx budds-bridge pair' as const
export const HARNESS_REMOTE_MCP_ENDPOINT = BUDDS_REMOTE_MCP_ENDPOINT_URL
export const HARNESS_MCP_CONTRACT_VERSION = BUDDS_HARNESS_MCP_CONTRACT_VERSION
export const HARNESS_OPENROUTER_CALLBACK_PATH = M3_BYOK_DEFAULT_CALLBACK_PATH

export const HARNESS_CONVEX_AUTHORITY_STATEMENT
  = 'Mastery rungs, FSRS-7 review dates, permitted T0 evidence, rights-withdrawal enforcement, and Learn Standard #20 isolation always stay authoritative in Convex — never delegated to external AI.'

// ============================================================================
// Client View Types (Aligned Strictly with Convex & Nitro Server DTOs)
// ============================================================================

export type HarnessAccessState = 'checking' | 'allowed' | 'denied'
export type HarnessStatusTone = 'primary' | 'success' | 'attention' | 'error' | 'muted'

export interface HarnessPreferencesDto {
  readonly configured: boolean
  readonly activeLane: BuddsHarnessLane
  readonly strictZeroDataRetention: boolean
  readonly fallbackToOpenWeight: boolean
  readonly generation: number
  readonly updatedAt: number | null
}

export interface HarnessCredentialMetadataDto {
  readonly credentialId?: string
  readonly keyId: string
  readonly provider: ByokProvider
  readonly connectionSource: ByokConnectionSource
  readonly status: ByokCredentialStatus
  readonly envelopeVersion?: number
  readonly keyVersion: string
  readonly maskedSuffix: string
  readonly generation: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly revokedAt: number | null
}

export interface HarnessOAuthGrantDto {
  readonly grantId: string
  readonly clientId: string
  readonly lane: 'remote_mcp' | 'budds_bridge'
  readonly audience: string
  readonly scopes: readonly string[]
  readonly generation: number
  readonly status: 'active' | 'revoked'
  readonly deviceLabel: string | null
  readonly lastUsedAt: number | null
  readonly expiresAt: number
  readonly createdAt: number
  readonly revokedAt: number | null
  readonly revocationReason: string | null
}

export interface HarnessActionBanner {
  readonly tone: 'success' | 'attention' | 'error' | 'primary'
  readonly headline: string
  readonly detail: string
  readonly kind:
    | 'openrouter_connected'
    | 'openrouter_cancelled'
    | 'openrouter_error'
    | 'credential_saved'
    | 'credential_revoked'
    | 'grant_revoked'
    | 'preferences_saved'
    | 'generation_conflict'
    | 'sync_error'
    | 'action_error'
  readonly retryAction?: 'openrouter-start' | 'fallback-open-weight' | 'reload'
}

export type HarnessRevokeConfirmationTarget =
  | {
    readonly kind: 'byok_credential'
    readonly keyId: string
    readonly provider: ByokProvider
    readonly connectionSource: ByokConnectionSource
    readonly maskedSuffix: string
    readonly willFallbackToOpenWeight: boolean
  }
  | {
    readonly kind: 'oauth_grant'
    readonly grantId: string
    readonly lane: 'remote_mcp' | 'budds_bridge'
    readonly displayLabel: string
    readonly clientId: string
  }

export interface HarnessLaneCatalogEntry {
  readonly lane: BuddsHarnessLane
  readonly number: 1 | 2 | 3 | 4
  readonly railTitle: string
  readonly shortLabel: string
  readonly fullTitle: string
  readonly selectOptionLabel: string
}

export const HARNESS_LANE_CATALOG: readonly HarnessLaneCatalogEntry[] = Object.freeze([
  Object.freeze({
    lane: 'web_open_weight',
    number: 1,
    railTitle: '1. Open-Weight Default',
    shortLabel: 'Lane 1 · Open-Weight Default',
    fullTitle: 'Budds Open-Weight Default',
    selectOptionLabel: 'Lane 1 · Open-Weight Default',
  }),
  Object.freeze({
    lane: 'budds_bridge',
    number: 2,
    railTitle: '2. Local Bridge (ACP)',
    shortLabel: 'Lane 2 · Local Companion (ACP)',
    fullTitle: 'Local Companion & ACP Bridge',
    selectOptionLabel: 'Lane 2 · Local Bridge',
  }),
  Object.freeze({
    lane: 'remote_mcp',
    number: 3,
    railTitle: '3. Remote MCP Server',
    shortLabel: 'Lane 3 · Remote MCP Server',
    fullTitle: 'Remote MCP Connector',
    selectOptionLabel: 'Lane 3 · Remote MCP',
  }),
  Object.freeze({
    lane: 'byok_openrouter',
    number: 4,
    railTitle: '4. BYOK & OpenRouter',
    shortLabel: 'Lane 4 · BYOK & OpenRouter',
    fullTitle: 'BYOK & OpenRouter OAuth PKCE',
    selectOptionLabel: 'Lane 4 · BYOK / OpenRouter',
  }),
])

export const HARNESS_DEFAULT_PREFERENCES: HarnessPreferencesDto = Object.freeze({
  configured: false,
  activeLane: 'web_open_weight',
  strictZeroDataRetention: false,
  fallbackToOpenWeight: true,
  generation: 0,
  updatedAt: null,
})

export interface HarnessMcpToolView {
  readonly name: M3McpToolManifestItem['name']
  readonly description: string
  readonly mode: M3McpToolManifestItem['annotations']['mode']
  readonly requiredScope: M3OAuthScope
  readonly scopeBadgeLabel: string
  readonly requiresConfirmation: boolean
  readonly canAwardMastery: boolean
}

export const HARNESS_FROZEN_MCP_TOOLS: readonly HarnessMcpToolView[] = Object.freeze(
  buildMcpToolsList().map(item => Object.freeze({
    name: item.name,
    description: item.description,
    mode: item.annotations.mode,
    requiredScope: item.annotations.requiredScope,
    scopeBadgeLabel: item.annotations.mode === 'read_write'
      ? 'Read / Write'
      : item.annotations.requiredScope === 'budds.learn.read'
        ? 'Read'
        : 'Write',
    requiresConfirmation: item.annotations.requiresConfirmationTokenOnConfirm,
    canAwardMastery: item.annotations.canAwardMastery,
  })),
)

export const HARNESS_BYOK_PROVIDER_OPTIONS: readonly { readonly value: ByokProvider, readonly label: string }[] = Object.freeze(
  BYOK_PROVIDERS.map(provider => Object.freeze({
    value: provider,
    label: BYOK_PROVIDER_LABELS[provider],
  })),
)

// ============================================================================
// Validation & Security Helpers (Pre-Network / Fail-Closed)
// ============================================================================

export function isBuddsHarnessLane(value: unknown): value is BuddsHarnessLane {
  return typeof value === 'string' && (BUDDS_HARNESS_LANES as readonly string[]).includes(value)
}

export function getHarnessLaneEntry(lane: BuddsHarnessLane): HarnessLaneCatalogEntry {
  return HARNESS_LANE_CATALOG.find(entry => entry.lane === lane) ?? HARNESS_LANE_CATALOG[0]!
}

/**
 * Strictly validates an OpenRouter OAuth PKCE authorization URL before
 * triggering top-level browser navigation (`window.location.assign`).
 */
export function isValidOpenRouterAuthorizationUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    return false
  }
  if (!isSafeHarnessText(rawUrl)) return false

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    return false
  }

  let expectedAuth: URL
  try {
    expectedAuth = new URL(M3_BYOK_OPENROUTER_AUTH_URL)
  }
  catch {
    return false
  }

  if (
    parsed.protocol !== 'https:'
    || parsed.origin !== expectedAuth.origin
    || parsed.pathname !== expectedAuth.pathname
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.hash !== ''
  ) {
    return false
  }

  if (parsed.searchParams.get('code_challenge_method') !== 'S256') {
    return false
  }

  const codeChallenge = parsed.searchParams.get('code_challenge') ?? ''
  if (!BYOK_PKCE_CHALLENGE_RE.test(codeChallenge)) {
    return false
  }

  const callbackRaw = parsed.searchParams.get('callback_url') ?? ''
  if (!callbackRaw) return false
  try {
    const callbackUrl = new URL(callbackRaw)
    const isLoopbackHttp = callbackUrl.protocol === 'http:'
      && (callbackUrl.hostname === 'localhost' || callbackUrl.hostname === '127.0.0.1')
    if (callbackUrl.protocol !== 'https:' && !isLoopbackHttp) return false
    const state = callbackUrl.searchParams.get('state') ?? ''
    if (!BYOK_PKCE_STATE_RE.test(state)) return false
  }
  catch {
    return false
  }

  return true
}

/**
 * Validates a direct API key against `BYOK_API_KEY_RE` before sending over
 * HTTPS so malformed inputs fail closed client-side without touching the server.
 */
export function validateDirectApiKeyInput(raw: string): {
  readonly ok: true
  readonly apiKey: string
} | {
  readonly ok: false
  readonly message: string
} {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, message: 'Paste an API key to encrypt and save.' }
  }
  if (/\s/u.test(trimmed)) {
    return { ok: false, message: 'API keys cannot contain spaces or line breaks.' }
  }
  if (trimmed.length < 8) {
    return { ok: false, message: 'API key must be at least 8 characters long.' }
  }
  if (!BYOK_API_KEY_RE.test(trimmed)) {
    return { ok: false, message: 'API key must contain 8 to 4,096 printable ASCII characters with no whitespace.' }
  }
  return { ok: true, apiKey: trimmed }
}

export function isValidByokKeyIdForRevoke(value: unknown): value is string {
  return typeof value === 'string' && BYOK_KEY_ID_LOOKUP_RE.test(value)
}

export function isValidOAuthGrantIdForRevoke(value: unknown): value is string {
  return typeof value === 'string' && isValidGrantId(value)
}

export type OpenRouterReturnQuery =
  | { readonly kind: 'none' }
  | { readonly kind: 'provider_error', readonly errorCode: string, readonly errorDescription: string | null }
  | { readonly kind: 'callback', readonly code: string, readonly state: string, readonly valid: boolean }

function readSingleParam(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string')
    return first ?? null
  }
  return null
}

/**
 * Extracts OpenRouter PKCE return query parameters from Nuxt `route.query`
 * and/or `window.location.search`.
 */
export function parseOpenRouterReturnParams(
  routeQuery: Record<string, unknown>,
  locationSearch?: string,
): OpenRouterReturnQuery {
  const searchParams = typeof locationSearch === 'string' && locationSearch.length > 0
    ? new URLSearchParams(locationSearch)
    : null

  const rawError = readSingleParam(routeQuery.error) ?? searchParams?.get('error') ?? null
  const rawErrorDesc = readSingleParam(routeQuery.error_description) ?? searchParams?.get('error_description') ?? null
  const rawCode = readSingleParam(routeQuery.code) ?? searchParams?.get('code') ?? null
  const rawState = readSingleParam(routeQuery.state) ?? searchParams?.get('state') ?? null

  if (rawError !== null && rawError.trim().length > 0) {
    const safeCode = rawError.trim().slice(0, 80)
    const safeDesc = rawErrorDesc && isSafeHarnessText(rawErrorDesc.trim())
      ? rawErrorDesc.trim().slice(0, 200)
      : null
    return {
      kind: 'provider_error',
      errorCode: safeCode,
      errorDescription: safeDesc,
    }
  }

  if (rawCode !== null || rawState !== null) {
    const code = (rawCode ?? '').trim()
    const state = (rawState ?? '').trim()
    const valid = BYOK_PKCE_CODE_RE.test(code) && BYOK_PKCE_STATE_RE.test(state)
    return {
      kind: 'callback',
      code,
      state,
      valid,
    }
  }

  return { kind: 'none' }
}

/**
 * Builds a clean relative URL (`pathname + remaining query + hash`) with
 * `code`, `state`, `error`, and `error_description` stripped so sensitive
 * OAuth return parameters are never retained in browser history or referrers.
 */
export function stripOpenRouterOAuthParamsFromUrl(currentHref: string): string | null {
  try {
    const parsed = new URL(currentHref, 'https://budds.app')
    const keysToStrip = ['code', 'state', 'error', 'error_description']
    let modified = false
    for (const key of keysToStrip) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.delete(key)
        modified = true
      }
    }
    if (!modified) return null
    const search = parsed.searchParams.toString()
    return `${parsed.pathname}${search ? `?${search}` : ''}${parsed.hash}`
  }
  catch {
    return null
  }
}

// ============================================================================
// Formatting, Masking & Sanitized Error Copy
// ============================================================================

export function formatMaskedSuffixDisplay(maskedSuffix: string | null | undefined): string {
  if (!maskedSuffix || !BYOK_MASKED_SUFFIX_RE.test(maskedSuffix)) {
    return '••••'
  }
  return `••••${maskedSuffix.slice(4)}`
}

export function formatProviderLabel(provider: ByokProvider): string {
  return BYOK_PROVIDER_LABELS[provider] ?? provider
}

export function formatConnectionSourceLabel(source: ByokConnectionSource): string {
  return source === 'openrouter_pkce' ? 'OpenRouter PKCE' : 'Direct API key'
}

export function formatGrantDisplayName(grant: Pick<HarnessOAuthGrantDto, 'deviceLabel' | 'clientId' | 'lane'>): string {
  const trimmedLabel = grant.deviceLabel?.trim()
  if (trimmedLabel && trimmedLabel.length > 0) {
    return trimmedLabel
  }
  const normalizedClient = grant.clientId.toLowerCase()
  if (normalizedClient.includes('claude')) return 'Claude Remote MCP'
  if (normalizedClient.includes('chatgpt') || normalizedClient.includes('openai')) return 'ChatGPT Connector'
  if (grant.lane === 'budds_bridge') return `Local Bridge (${grant.clientId.slice(0, 14)})`
  return `Remote MCP Client (${grant.clientId.slice(0, 14)})`
}

export function formatOAuthScopeBadge(scope: string): string {
  if (scope === 'budds.learn.read') return 'Read'
  if (scope === 'budds.learn.write') return 'Write'
  return scope
}

const utcDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
})

export function formatHarnessTimestamp(ms: number | null | undefined, nowMs: number = Date.now()): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return 'Not yet recorded'
  }
  const deltaSec = Math.round((nowMs - ms) / 1000)
  if (deltaSec >= 0 && deltaSec < 60) {
    return `${Math.max(1, deltaSec)}s ago`
  }
  if (deltaSec >= 60 && deltaSec < 3600) {
    return `${Math.floor(deltaSec / 60)}m ago`
  }
  if (deltaSec >= 3600 && deltaSec < 86_400) {
    return `${Math.floor(deltaSec / 3600)}h ago`
  }
  return `${utcDateTimeFormatter.format(ms)} UTC`
}

export function formatRailSummary(
  preferences: HarnessPreferencesDto,
  isCapabilityOffPreview: boolean,
): string {
  if (isCapabilityOffPreview) {
    return 'Built-in Open-Weight active · External lanes coming soon'
  }
  switch (preferences.activeLane) {
    case 'web_open_weight':
      return 'Default: Open-Weight · Zero external setup'
    case 'budds_bridge':
      return preferences.fallbackToOpenWeight
        ? 'Default: Local Bridge · Fallback: Open-Weight'
        : 'Default: Local Bridge · Auto-fallback off'
    case 'remote_mcp':
      return preferences.fallbackToOpenWeight
        ? 'Default: Remote MCP · Fallback: Open-Weight'
        : 'Default: Remote MCP · Auto-fallback off'
    case 'byok_openrouter':
      return preferences.fallbackToOpenWeight
        ? 'Default: BYOK / OpenRouter · Fallback: Open-Weight'
        : 'Default: BYOK / OpenRouter · Auto-fallback off'
  }
}

export function isGenerationConflictError(error: unknown): boolean {
  const raw = getErrorMessage(error, '')
  return /generation_conflict|generation mismatch/iu.test(raw)
}

export function isCapabilityDisabledError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const status = (error as { statusCode?: number, status?: number }).statusCode
      ?? (error as { status?: number }).status
    if (status === 404) return true
  }
  const raw = getErrorMessage(error, '')
  return /m3_byok_vault_disabled|m3_harness_disabled|m3_remote_mcp_disabled/iu.test(raw)
}

export function isAccessDeniedError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const status = (error as { statusCode?: number, status?: number }).statusCode
      ?? (error as { status?: number }).status
    if (status === 401 || status === 403) return true
  }
  const raw = getErrorMessage(error, '')
  return /Learn V2 access denied|BYOK vault access denied|Authentication required|Account deletion|anonymous_caller/iu.test(raw)
}

export function isFallbackEligibleNetworkOrBridgeError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const status = (error as { statusCode?: number, status?: number }).statusCode
      ?? (error as { status?: number }).status
    if (status === 502 || status === 503 || status === 504) return true
    if (typeof status === 'number' && status >= 400 && status < 500) return false
  }
  return true
}

const SECRET_TOKEN_PATTERNS = [
  /\b(?:sk-[A-Za-z0-9_-]{8,}|or-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{8,})\b/gu,
  /\b(?:m3a|m3r|m3c|m3s)_[A-Za-z0-9_-]{8,}\b/gu,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu,
] as const

export function sanitizeHarnessUiError(
  error: unknown,
  fallback: string,
  secretsToScrub: readonly (string | null | undefined)[] = [],
): string {
  if (isGenerationConflictError(error)) {
    return 'Your harness settings changed in another tab or session. Latest preferences were reloaded — please apply your update again.'
  }

  let message = getErrorMessage(error, fallback)
  if (!message || message.trim().length === 0) {
    return fallback
  }

  if (/Cannot activate byok_openrouter lane without an active BYOK credential/iu.test(message)) {
    return 'Connect OpenRouter or save a direct API key before setting BYOK as your default lane.'
  }
  if (/OpenRouter authorization state is invalid or expired/iu.test(message)) {
    return 'Your OpenRouter authorization expired or was already used. Try connecting again.'
  }
  if (/bounded_query_overflow/iu.test(message)) {
    return 'You reached the credential or session limit for this account. Revoke an unused item before adding a new one.'
  }
  if (isAccessDeniedError(error)) {
    return 'Budds could not verify Learn V2 access for this action. Reload the page and try again.'
  }
  if (isCapabilityDisabledError(error)) {
    return 'This harness capability is currently disabled for your workspace.'
  }

  for (const secret of secretsToScrub) {
    if (secret && secret.length >= 4) {
      message = message.split(secret).join('[redacted]')
    }
  }
  for (const pattern of SECRET_TOKEN_PATTERNS) {
    message = message.replace(pattern, '[redacted]')
  }

  const trimmed = message.trim()
  if (trimmed.length === 0 || !isSafeHarnessText(trimmed)) {
    return fallback
  }
  return trimmed.slice(0, 280)
}

/**
 * Normalizes a safe credential summary returned from either Convex metadata
 * queries or Nitro BYOK POST responses into a single UI projection.
 */
export function normalizeServerCredentialDto(raw: {
  readonly credentialId?: string
  readonly keyId: string
  readonly provider: ByokProvider
  readonly connectionSource?: ByokConnectionSource
  readonly status: ByokCredentialStatus
  readonly envelopeVersion?: number
  readonly keyVersion: string | number
  readonly maskedSuffix: string
  readonly generation?: number
  readonly credentialGeneration?: number
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly revokedAt?: number | null
}): HarnessCredentialMetadataDto {
  const keyVersion = typeof raw.keyVersion === 'number'
    ? `v${raw.keyVersion}`
    : raw.keyVersion
  const now = Date.now()
  return {
    ...(raw.credentialId ? { credentialId: raw.credentialId } : {}),
    keyId: raw.keyId,
    provider: isByokProvider(raw.provider) ? raw.provider : 'openrouter',
    connectionSource: raw.connectionSource ?? (raw.keyId.startsWith('byok_or_') ? 'openrouter_pkce' : 'direct_api_key'),
    status: raw.status,
    ...(raw.envelopeVersion !== undefined ? { envelopeVersion: raw.envelopeVersion } : {}),
    keyVersion,
    maskedSuffix: raw.maskedSuffix,
    generation: raw.generation ?? raw.credentialGeneration ?? 1,
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
    revokedAt: raw.revokedAt ?? null,
  }
}

export function statusToneIconClass(tone: HarnessStatusTone): string {
  switch (tone) {
    case 'primary':
      return 'text-primary'
    case 'success':
      return 'text-green-700 dark:text-green-400'
    case 'attention':
      return 'text-[var(--learn-attention)]'
    case 'error':
      return 'text-[var(--learn-error)]'
    case 'muted':
      return 'text-muted-foreground'
  }
}

export function bannerBorderClass(tone: HarnessActionBanner['tone']): string {
  switch (tone) {
    case 'primary':
      return 'border-l-primary'
    case 'success':
      return 'border-l-[var(--learn-success)]'
    case 'attention':
      return 'border-l-[var(--learn-attention)]'
    case 'error':
      return 'border-l-[var(--learn-error)]'
  }
}

export const FORBIDDEN_HARNESS_SCOPE_PATTERNS = Object.freeze([
  /\bvoid\s+lab\b/iu,
  /sandbox\.budds\.app/iu,
  /\btier\s*3\s+sandbox\b/iu,
])

export function findForbiddenHarnessCopyMatches(text: string): string[] {
  const matches: string[] = []
  for (const pattern of FORBIDDEN_HARNESS_SCOPE_PATTERNS) {
    const found = text.match(pattern)
    if (found) matches.push(found[0])
  }
  return matches
}
