/**
 * Dedicated server-only Strict-ZDR BYOK provider transport and OpenRouter PKCE
 * code exchange helper for Milestone M3.
 *
 * Security invariants (Astra Pre-Build Blueprint #1 — Section 2):
 * - Hardcoded canonical HTTPS provider endpoints & closed model allowlists ONLY.
 * - Rejects caller-supplied custom base URLs, path traversal, arbitrary headers,
 *   privacy downgrades, and HTTP redirects (`redirect: 'error'` + explicit 3xx).
 * - OpenRouter requests ALWAYS enforce
 *   `provider: { zdr: true, data_collection: 'deny', allow_fallbacks: false }`.
 * - When `strictZeroDataRetention` is true (default), dispatch requires BOTH
 *   (a) a route with `zdrRoutingSupported: true` in the closed allowlist AND
 *   (b) `strictZdrAccountVerified: true` proving the OpenRouter account or
 *   guardrail excludes Safety Retention (because OpenRouter self-serve accounts
 *   allow Safety Retention by default even with per-request `provider.zdr: true`).
 *   Otherwise the transport fails closed before `fetch` (`0` upstream calls).
 * - Optional server-configured Cloudflare AI Gateway ALWAYS sends
 *   `cf-aig-collect-log: false`, `cf-aig-collect-log-payload: false`,
 *   `cf-aig-skip-cache: true`, `cf-aig-max-attempts: 1`, and
 *   `cf-aig-no-wholesale: true` (disabling Unified Billing wholesale fallback).
 * - Single attempt ONLY (never auto-retries billable upstream requests), strict
 *   `AbortController` timeout, bounded request & response bytes (`Content-Length`
 *   + streaming chunks), and sanitized errors with zero secret leakage.
 */

import { z } from 'zod'
import {
  formatMaskedCredentialSuffix,
  isByokProvider,
  redactByokSecretsFromText,
  type ByokProvider,
} from '../../shared/learn-m3-byok-crypto'

export const BYOK_OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions' as const
export const BYOK_OPENROUTER_PKCE_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys' as const
export const BYOK_OPENAI_CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions' as const
export const BYOK_ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages' as const
export const BYOK_GEMINI_MODELS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models' as const
export const BYOK_CLOUDFLARE_AI_GATEWAY_HOST = 'gateway.ai.cloudflare.com' as const

export const BYOK_PROVIDER_ENDPOINTS = Object.freeze({
  openrouter: Object.freeze({
    chatCompletions: BYOK_OPENROUTER_CHAT_COMPLETIONS_URL,
    pkceKeyExchange: BYOK_OPENROUTER_PKCE_EXCHANGE_URL,
    host: 'openrouter.ai',
  }),
  openai: Object.freeze({
    chatCompletions: BYOK_OPENAI_CHAT_COMPLETIONS_URL,
    host: 'api.openai.com',
  }),
  anthropic: Object.freeze({
    messages: BYOK_ANTHROPIC_MESSAGES_URL,
    host: 'api.anthropic.com',
  }),
  gemini: Object.freeze({
    modelsBase: BYOK_GEMINI_MODELS_BASE_URL,
    host: 'generativelanguage.googleapis.com',
  }),
} as const)

/**
 * Per-model transport routing policy.
 *
 * `zdrRoutingSupported: true` indicates ONLY that the route supports OpenRouter
 * per-request ZDR routing (`provider: { zdr: true, data_collection: 'deny', allow_fallbacks: false }`)
 * backed by an active `safety_retention: false` OpenRouter ZDR endpoint.
 * Per OpenRouter's ZDR specification (`https://openrouter.ai/docs/guides/features/zdr`),
 * self-serve OpenRouter accounts still allow Safety Retention by default unless
 * account privacy settings or a guardrail exclude it. Strict ZDR dispatch therefore
 * ALSO requires `strictZdrAccountVerified: true` on the request.
 */
export interface ByokModelRoutePolicy {
  readonly model: string
  readonly zdrRoutingSupported: boolean
}

/**
 * Closed allowlist of active, non-retired, non-auto-substituted provider models
 * (verified against live OpenRouter ZDR endpoints and OpenAI / Anthropic / Gemini
 * official active-model & deprecation docs on 2026-12-14).
 */
export const BYOK_PROVIDER_MODEL_CATALOG: Readonly<Record<ByokProvider, readonly ByokModelRoutePolicy[]>> = Object.freeze({
  openrouter: Object.freeze([
    Object.freeze({ model: 'openai/gpt-6-luna', zdrRoutingSupported: true }),
    Object.freeze({ model: 'openai/gpt-6.1-sol', zdrRoutingSupported: true }),
    Object.freeze({ model: 'openai/gpt-5.4-mini', zdrRoutingSupported: true }),
    Object.freeze({ model: 'openai/gpt-5.4', zdrRoutingSupported: true }),
    Object.freeze({ model: 'anthropic/claude-sonnet-5.5', zdrRoutingSupported: true }),
    Object.freeze({ model: 'anthropic/claude-haiku-5.5', zdrRoutingSupported: true }),
    Object.freeze({ model: 'google/gemma-4-31b-it', zdrRoutingSupported: true }),
    Object.freeze({ model: 'meta-llama/llama-3.3-70b-instruct', zdrRoutingSupported: true }),
    Object.freeze({ model: 'qwen/qwen3-235b-a22b-2507', zdrRoutingSupported: true }),
    Object.freeze({ model: 'deepseek/deepseek-v4.1-flash', zdrRoutingSupported: true }),
  ]),
  openai: Object.freeze([
    Object.freeze({ model: 'gpt-6-luna', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gpt-6.1-terra', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gpt-5.4-mini', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gpt-5.4', zdrRoutingSupported: false }),
  ]),
  anthropic: Object.freeze([
    Object.freeze({ model: 'claude-sonnet-5-5', zdrRoutingSupported: false }),
    Object.freeze({ model: 'claude-haiku-5-5', zdrRoutingSupported: false }),
    Object.freeze({ model: 'claude-opus-5-5', zdrRoutingSupported: false }),
  ]),
  gemini: Object.freeze([
    Object.freeze({ model: 'gemini-4-neon', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gemini-4-carbon', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gemini-4-hydrogen', zdrRoutingSupported: false }),
    Object.freeze({ model: 'gemini-3.8-flash', zdrRoutingSupported: false }),
  ]),
})

export const DEFAULT_BYOK_TIMEOUT_MS = 30_000 as const
export const MAX_BYOK_TIMEOUT_MS = 120_000 as const
export const DEFAULT_BYOK_MAX_REQUEST_BYTES = 128_000 as const
export const MAX_BYOK_REQUEST_BYTES_LIMIT = 512_000 as const
export const DEFAULT_BYOK_MAX_RESPONSE_BYTES = 256_000 as const
export const MAX_BYOK_RESPONSE_BYTES_LIMIT = 1_048_576 as const
export const DEFAULT_BYOK_PKCE_MAX_RESPONSE_BYTES = 16_384 as const
export const MAX_BYOK_PKCE_RESPONSE_BYTES_LIMIT = 65_536 as const

const ANTHROPIC_API_VERSION = '2023-06-01'
const OPENROUTER_REFERER = 'https://budds.app'
const OPENROUTER_TITLE = 'Budds'

const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/
const CLOUDFLARE_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/
const CLOUDFLARE_GATEWAY_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/
const CONTENT_LENGTH_REGEX = /^\d+$/
const PRINTABLE_ASCII_REGEX = /^[!-~]+$/
const RESPONSE_JSON_SCHEMA_NAME_REGEX = /^[A-Za-z0-9_-]{1,64}$/
const MAX_BYOK_API_KEY_LENGTH = 4096

const FORBIDDEN_ENDPOINT_OVERRIDE_KEYS = Object.freeze([
  'baseUrl',
  'baseURL',
  'endpoint',
  'url',
  'targetUrl',
  'apiUrl',
  'host',
  'hostname',
  'overrideUrl',
  'origin',
] as const)

const FORBIDDEN_HEADER_OVERRIDE_KEYS = Object.freeze([
  'headers',
  'extraHeaders',
  'customHeaders',
  'requestHeaders',
] as const)

const utf8Encoder = new TextEncoder()

export type ByokTransportFailureKind =
  | 'not_dispatched'
  | 'definitive_failure'
  | 'invalid_response'
  | 'outcome_unknown'

export type ByokTransportErrorCode =
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNSUPPORTED_MODEL'
  | 'ZDR_POLICY_VIOLATION'
  | 'FORBIDDEN_ENDPOINT_OVERRIDE'
  | 'FORBIDDEN_HEADER_OVERRIDE'
  | 'INVALID_GATEWAY_CONFIG'
  | 'REDIRECT_REJECTED'
  | 'REQUEST_TOO_LARGE'
  | 'RESPONSE_TOO_LARGE'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK_ERROR'
  | 'UPSTREAM_HTTP_ERROR'
  | 'INVALID_RESPONSE'

export class ByokTransportError extends Error {
  readonly code: ByokTransportErrorCode
  readonly statusCode: number
  readonly failureKind: ByokTransportFailureKind
  readonly retryable = false as const

  constructor(
    code: ByokTransportErrorCode,
    message: string,
    options: {
      readonly statusCode: number
      readonly failureKind: ByokTransportFailureKind
    },
  ) {
    super(message)
    this.name = 'ByokTransportError'
    this.code = code
    this.statusCode = options.statusCode
    this.failureKind = options.failureKind
  }
}

export interface ByokChatMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

export interface ByokResponseJsonSchema {
  readonly name: string
  readonly schema: Record<string, unknown>
  readonly strict?: boolean
}

export interface ByokCloudflareAiGatewayConfig {
  readonly accountId: string
  readonly gatewayId: string
  readonly gatewayApiKey?: string
  readonly host?: string
}

export type ByokFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>

export interface ByokCompletionRequest {
  readonly provider: ByokProvider
  readonly model: string
  readonly apiKey: string
  readonly messages: readonly ByokChatMessage[]
  readonly responseJsonSchema?: ByokResponseJsonSchema
  readonly temperature?: number
  readonly maxTokens?: number
  readonly strictZeroDataRetention?: boolean
  /**
   * Server-verified attestation that the OpenRouter credential's account privacy
   * settings or guardrail exclude Safety Retention ("ZDR only"). Required (must
   * be `true`) whenever `strictZeroDataRetention` is true (the default); defaults
   * to `false` so unverified strict-ZDR requests fail closed before `fetch`.
   */
  readonly strictZdrAccountVerified?: boolean
  readonly cloudflareAiGateway?: ByokCloudflareAiGatewayConfig
  readonly timeoutMs?: number
  readonly maxRequestBytes?: number
  readonly maxResponseBytes?: number
  readonly signal?: AbortSignal
  readonly fetchImpl?: ByokFetchLike
}

export interface ByokCompletionResult {
  readonly provider: ByokProvider
  readonly model: string
  readonly text: string
  readonly finishReason: string | null
  readonly generationId: string | null
  readonly strictZeroDataRetention: boolean
  readonly usedCloudflareAiGateway: boolean
  readonly usage: {
    readonly promptTokens: number | null
    readonly completionTokens: number | null
    readonly totalTokens: number | null
  }
}

export interface OpenRouterPkceExchangeRequest {
  readonly code: string
  readonly codeVerifier: string
  readonly codeChallengeMethod?: 'S256'
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly signal?: AbortSignal
  readonly fetchImpl?: ByokFetchLike
}

export interface OpenRouterPkceExchangeResult {
  readonly apiKey: string
  readonly maskedSuffix: string
}

const openAiStyleResponseSchema = z.object({
  id: z.string().max(256).optional(),
  model: z.string().optional(),
  choices: z.array(z.object({
    message: z.object({
      content: z.string(),
    }),
    finish_reason: z.string().max(256).nullable().optional(),
  })).min(1),
  usage: z.object({
    prompt_tokens: z.number().finite().nonnegative().optional(),
    completion_tokens: z.number().finite().nonnegative().optional(),
    total_tokens: z.number().finite().nonnegative().optional(),
  }).optional(),
})

const anthropicResponseSchema = z.object({
  id: z.string().max(256).optional(),
  model: z.string().optional(),
  content: z.array(z.object({
    type: z.string(),
    text: z.string().optional(),
  })).min(1),
  stop_reason: z.string().max(256).nullable().optional(),
  usage: z.object({
    input_tokens: z.number().finite().nonnegative().optional(),
    output_tokens: z.number().finite().nonnegative().optional(),
  }).optional(),
})

const geminiResponseSchema = z.object({
  candidates: z.array(z.object({
    content: z.object({
      parts: z.array(z.object({
        text: z.string().optional(),
      })).min(1),
    }),
    finishReason: z.string().max(256).nullable().optional(),
  })).min(1),
  usageMetadata: z.object({
    promptTokenCount: z.number().finite().nonnegative().optional(),
    candidatesTokenCount: z.number().finite().nonnegative().optional(),
    totalTokenCount: z.number().finite().nonnegative().optional(),
  }).optional(),
})

const openRouterPkceResponseSchema = z.object({
  key: z.string().min(8).max(4096),
})

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function hasWhitespaceOrControlChar(value: string): boolean {
  return hasControlChar(value) || /\s/.test(value)
}

function hasPathTraversalOrUrlInjection(value: string): boolean {
  return (
    value.includes('..')
    || value.includes('\\')
    || value.includes('?')
    || value.includes('#')
    || value.includes('%')
    || value.includes('@')
    || value.includes('://')
    || value.startsWith('/')
    || value.endsWith('/')
    || value.includes('//')
    || hasWhitespaceOrControlChar(value)
  )
}

function lookupModelPolicy(provider: ByokProvider, model: string): ByokModelRoutePolicy | null {
  if (typeof model !== 'string' || model.length === 0 || hasPathTraversalOrUrlInjection(model)) {
    return null
  }
  const entries = BYOK_PROVIDER_MODEL_CATALOG[provider]
  for (const entry of entries) {
    if (entry.model === model) return entry
  }
  return null
}

export function isAllowlistedByokModel(provider: ByokProvider, model: string): boolean {
  if (!isByokProvider(provider)) return false
  return lookupModelPolicy(provider, model) !== null
}

export function isZdrRoutingSupportedByokRoute(provider: ByokProvider, model: string): boolean {
  if (!isByokProvider(provider)) return false
  const policy = lookupModelPolicy(provider, model)
  return policy !== null && policy.zdrRoutingSupported
}

function assertNoForbiddenCallerOverrides(rawRequest: Record<string, unknown>): void {
  for (const key of FORBIDDEN_ENDPOINT_OVERRIDE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawRequest, key) && rawRequest[key] !== undefined) {
      throw new ByokTransportError(
        'FORBIDDEN_ENDPOINT_OVERRIDE',
        'BYOK transport rejects caller-supplied endpoint or base URL overrides',
        { statusCode: 400, failureKind: 'not_dispatched' },
      )
    }
  }

  for (const key of FORBIDDEN_HEADER_OVERRIDE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawRequest, key) && rawRequest[key] !== undefined) {
      throw new ByokTransportError(
        'FORBIDDEN_HEADER_OVERRIDE',
        'BYOK transport rejects caller-supplied custom request headers',
        { statusCode: 400, failureKind: 'not_dispatched' },
      )
    }
  }

  if (Object.prototype.hasOwnProperty.call(rawRequest, 'redirect') && rawRequest.redirect !== undefined && rawRequest.redirect !== 'error') {
    throw new ByokTransportError(
      'REDIRECT_REJECTED',
      'BYOK transport enforces redirect: "error" and rejects redirect overrides',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (Object.prototype.hasOwnProperty.call(rawRequest, 'maxAttempts') && rawRequest.maxAttempts !== undefined && rawRequest.maxAttempts !== 1) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK transport enforces single-attempt execution (maxAttempts must be 1)',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
}

function assertNoPrivacyDowngradeOverrides(rawRequest: Record<string, unknown>): void {
  const rejectPrivacyDowngrade = () => {
    throw new ByokTransportError(
      'ZDR_POLICY_VIOLATION',
      'BYOK transport rejects privacy-downgrading routing or fallback overrides',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (rawRequest.allowFallbacks === true || rawRequest.allow_fallbacks === true) {
    rejectPrivacyDowngrade()
  }
  if (rawRequest.allowProviderFallbacks === true || rawRequest.fallbackToHostedPaid === true || rawRequest.fallbackToNonZdr === true) {
    rejectPrivacyDowngrade()
  }
  if (rawRequest.dataCollection !== undefined && rawRequest.dataCollection !== 'deny') {
    rejectPrivacyDowngrade()
  }
  if (rawRequest.data_collection !== undefined && rawRequest.data_collection !== 'deny') {
    rejectPrivacyDowngrade()
  }
  if (
    rawRequest.zdr === false
    || rawRequest.requireZeroDataRetention === false
    || rawRequest.allowSafetyRetention === true
    || rawRequest.allow_safety_retention_google === true
    || rawRequest.allow_safety_retention_other === true
  ) {
    rejectPrivacyDowngrade()
  }

  const providerRouting = (rawRequest.providerRouting ?? rawRequest.openrouterProvider) as unknown
  if (providerRouting !== undefined) {
    if (!providerRouting || typeof providerRouting !== 'object' || Array.isArray(providerRouting)) {
      rejectPrivacyDowngrade()
    }
    const routingObj = providerRouting as Record<string, unknown>
    if (
      routingObj.zdr !== true
      || routingObj.data_collection !== 'deny'
      || routingObj.allow_fallbacks !== false
    ) {
      rejectPrivacyDowngrade()
    }
  }
}

function validateCloudflareAiGatewayConfig(
  config: ByokCloudflareAiGatewayConfig,
): { readonly accountId: string; readonly gatewayId: string; readonly gatewayApiKey?: string } {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new ByokTransportError(
      'INVALID_GATEWAY_CONFIG',
      'Cloudflare AI Gateway config must be an object',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (config.host !== undefined && config.host !== BYOK_CLOUDFLARE_AI_GATEWAY_HOST) {
    throw new ByokTransportError(
      'FORBIDDEN_ENDPOINT_OVERRIDE',
      'Cloudflare AI Gateway host must strictly equal gateway.ai.cloudflare.com',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (
    typeof config.accountId !== 'string'
    || !CLOUDFLARE_ACCOUNT_ID_REGEX.test(config.accountId)
    || hasPathTraversalOrUrlInjection(config.accountId)
  ) {
    throw new ByokTransportError(
      'INVALID_GATEWAY_CONFIG',
      'Cloudflare AI Gateway accountId is invalid',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (
    typeof config.gatewayId !== 'string'
    || !CLOUDFLARE_GATEWAY_ID_REGEX.test(config.gatewayId)
    || hasPathTraversalOrUrlInjection(config.gatewayId)
  ) {
    throw new ByokTransportError(
      'INVALID_GATEWAY_CONFIG',
      'Cloudflare AI Gateway gatewayId is invalid',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (config.gatewayApiKey !== undefined) {
    if (
      typeof config.gatewayApiKey !== 'string'
      || config.gatewayApiKey.length === 0
      || config.gatewayApiKey.length > MAX_BYOK_API_KEY_LENGTH
      || !PRINTABLE_ASCII_REGEX.test(config.gatewayApiKey)
    ) {
      throw new ByokTransportError(
        'INVALID_REQUEST',
        'Cloudflare AI Gateway API key is invalid',
        { statusCode: 400, failureKind: 'not_dispatched' },
      )
    }
  }

  return {
    accountId: config.accountId,
    gatewayId: config.gatewayId,
    gatewayApiKey: config.gatewayApiKey,
  }
}

function assertCanonicalHttpsUrl(urlString: string, expectedHost: string): string {
  let parsed: URL
  try {
    parsed = new URL(urlString)
  }
  catch {
    throw new ByokTransportError(
      'FORBIDDEN_ENDPOINT_OVERRIDE',
      'Resolved BYOK endpoint URL is invalid',
      { statusCode: 500, failureKind: 'not_dispatched' },
    )
  }

  if (
    parsed.protocol !== 'https:'
    || parsed.hostname !== expectedHost
    || parsed.port !== ''
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== ''
    || parsed.pathname.includes('..')
  ) {
    throw new ByokTransportError(
      'FORBIDDEN_ENDPOINT_OVERRIDE',
      'Resolved BYOK endpoint failed canonical HTTPS host verification',
      { statusCode: 500, failureKind: 'not_dispatched' },
    )
  }

  return parsed.toString()
}

export function resolveByokProviderEndpoint(
  provider: ByokProvider,
  model: string,
  cloudflareAiGateway?: ByokCloudflareAiGatewayConfig,
): string {
  if (!isByokProvider(provider)) {
    throw new ByokTransportError(
      'UNSUPPORTED_PROVIDER',
      'BYOK provider is not in the closed provider allowlist',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const policy = lookupModelPolicy(provider, model)
  if (!policy) {
    throw new ByokTransportError(
      'UNSUPPORTED_MODEL',
      'Requested model is not in the closed BYOK provider allowlist',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (cloudflareAiGateway) {
    const validatedGateway = validateCloudflareAiGatewayConfig(cloudflareAiGateway)
    const gatewayPrefix = `https://${BYOK_CLOUDFLARE_AI_GATEWAY_HOST}/v1/${validatedGateway.accountId}/${validatedGateway.gatewayId}`
    let gatewayUrl: string
    switch (provider) {
      case 'openrouter':
        gatewayUrl = `${gatewayPrefix}/openrouter/v1/chat/completions`
        break
      case 'openai':
        gatewayUrl = `${gatewayPrefix}/openai/chat/completions`
        break
      case 'anthropic':
        gatewayUrl = `${gatewayPrefix}/anthropic/v1/messages`
        break
      case 'gemini':
        gatewayUrl = `${gatewayPrefix}/google-ai-studio/v1beta/models/${policy.model}:generateContent`
        break
    }
    return assertCanonicalHttpsUrl(gatewayUrl, BYOK_CLOUDFLARE_AI_GATEWAY_HOST)
  }

  switch (provider) {
    case 'openrouter':
      return assertCanonicalHttpsUrl(BYOK_OPENROUTER_CHAT_COMPLETIONS_URL, BYOK_PROVIDER_ENDPOINTS.openrouter.host)
    case 'openai':
      return assertCanonicalHttpsUrl(BYOK_OPENAI_CHAT_COMPLETIONS_URL, BYOK_PROVIDER_ENDPOINTS.openai.host)
    case 'anthropic':
      return assertCanonicalHttpsUrl(BYOK_ANTHROPIC_MESSAGES_URL, BYOK_PROVIDER_ENDPOINTS.anthropic.host)
    case 'gemini':
      return assertCanonicalHttpsUrl(
        `${BYOK_GEMINI_MODELS_BASE_URL}/${policy.model}:generateContent`,
        BYOK_PROVIDER_ENDPOINTS.gemini.host,
      )
  }
}

export function sanitizeByokDiagnosticText(
  rawText: string,
  secrets: readonly (string | null | undefined)[],
): string {
  const scrubbedSecrets = redactByokSecretsFromText(rawText, secrets)
  return scrubbedSecrets
    .replace(/\bBearer\s+[^\s,;'"`]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(authorization|x-api-key|x-goog-api-key|cf-aig-authorization)\s*[:=]\s*[^\r\n,;]+/gi, '$1: [REDACTED]')
    .replace(/([?&](?:api_key|key|token|code|code_verifier)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\n\s+at\s+.+/g, '')
    .trim()
    .slice(0, 240)
}

function cancelResponseBody(body: { cancel: () => Promise<unknown> } | null | undefined): void {
  try {
    void Promise.resolve(body?.cancel()).catch(() => undefined)
  }
  catch {
    // Cleanup errors must never mask the primary transport failure.
  }
}

function assertPositiveBoundedInt(
  value: number,
  max: number,
  fieldName: string,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      `BYOK transport ${fieldName} must be a positive safe integer <= ${max}`,
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
  return value
}

async function readBoundedResponseText(
  response: Response,
  maxResponseBytes: number,
): Promise<string> {
  const declaredLength = response.headers?.get?.('content-length')
  if (declaredLength !== null && declaredLength !== undefined) {
    const trimmedLength = declaredLength.trim()
    if (!CONTENT_LENGTH_REGEX.test(trimmedLength)) {
      cancelResponseBody(response.body)
      throw new ByokTransportError(
        'RESPONSE_TOO_LARGE',
        'BYOK upstream response declared an invalid Content-Length header',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }
    const parsedLength = Number(trimmedLength)
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maxResponseBytes) {
      cancelResponseBody(response.body)
      throw new ByokTransportError(
        'RESPONSE_TOO_LARGE',
        'BYOK upstream response exceeded the byte limit',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let totalBytes = 0
    let text = ''
    let completed = false

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          completed = true
          break
        }
        totalBytes += value.byteLength
        if (totalBytes > maxResponseBytes) {
          throw new ByokTransportError(
            'RESPONSE_TOO_LARGE',
            'BYOK upstream response stream exceeded the byte limit',
            { statusCode: 502, failureKind: 'invalid_response' },
          )
        }
        text += decoder.decode(value, { stream: true })
      }
      return text + decoder.decode()
    }
    finally {
      if (!completed) cancelResponseBody(reader)
      try {
        reader.releaseLock()
      }
      catch {
        // Ignore release errors after stream cancellation.
      }
    }
  }

  if (typeof response.text === 'function') {
    const text = await response.text()
    if (utf8Encoder.encode(text).byteLength > maxResponseBytes) {
      throw new ByokTransportError(
        'RESPONSE_TOO_LARGE',
        'BYOK upstream response exceeded the byte limit',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }
    return text
  }

  throw new ByokTransportError(
    'INVALID_RESPONSE',
    'BYOK upstream response body is unreadable',
    { statusCode: 502, failureKind: 'invalid_response' },
  )
}

function hasReflectedByokSecretInText(
  text: string,
  secrets: readonly (string | null | undefined)[],
): boolean {
  if (text.length === 0 || secrets.length === 0) return false
  return redactByokSecretsFromText(text, secrets) !== text
}

function hasReflectedByokSecretInParsedJson(
  value: unknown,
  secrets: readonly (string | null | undefined)[],
): boolean {
  if (secrets.length === 0) return false
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (typeof current === 'string') {
      if (hasReflectedByokSecretInText(current, secrets)) return true
      continue
    }
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        stack.push(current[i])
      }
      continue
    }
    if (current && typeof current === 'object') {
      for (const [key, entryValue] of Object.entries(current as Record<string, unknown>)) {
        if (hasReflectedByokSecretInText(key, secrets)) return true
        stack.push(entryValue)
      }
    }
  }
  return false
}

async function executeSingleAttemptJsonPost(options: {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly timeoutMs: number
  readonly maxRequestBytes: number
  readonly maxResponseBytes: number
  readonly signal?: AbortSignal
  readonly fetchImpl?: ByokFetchLike
  readonly secrets: readonly (string | null | undefined)[]
}): Promise<unknown> {
  const requestByteLength = utf8Encoder.encode(options.body).byteLength
  if (requestByteLength > options.maxRequestBytes) {
    throw new ByokTransportError(
      'REQUEST_TOO_LARGE',
      'BYOK request body exceeded the byte limit',
      { statusCode: 413, failureKind: 'not_dispatched' },
    )
  }

  if (options.signal?.aborted) {
    throw new ByokTransportError(
      'ABORTED',
      'BYOK request was aborted before dispatch',
      { statusCode: 499, failureKind: 'not_dispatched' },
    )
  }

  const fetchFn = options.fetchImpl ?? fetch
  const controller = new AbortController()
  let timedOut = false

  const onCallerAbort = () => {
    controller.abort(new DOMException('BYOK transport request aborted by caller', 'AbortError'))
  }

  if (options.signal) {
    options.signal.addEventListener('abort', onCallerAbort, { once: true })
  }

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException('BYOK transport request timed out', 'AbortError'))
  }, options.timeoutMs)

  let response: Response
  try {
    response = await fetchFn(options.url, {
      method: 'POST',
      headers: { ...options.headers },
      body: options.body,
      redirect: 'error',
      signal: controller.signal,
    })
  }
  catch (error) {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener('abort', onCallerAbort)

    if (error instanceof ByokTransportError) {
      throw error
    }
    if (timedOut) {
      throw new ByokTransportError(
        'TIMEOUT',
        'BYOK upstream provider request timed out',
        { statusCode: 504, failureKind: 'outcome_unknown' },
      )
    }
    if (
      controller.signal.aborted
      || (error instanceof DOMException && error.name === 'AbortError')
    ) {
      throw new ByokTransportError(
        'ABORTED',
        'BYOK upstream provider request was aborted',
        { statusCode: 499, failureKind: 'outcome_unknown' },
      )
    }

    const rawMessage = error instanceof Error ? error.message : ''
    const causeMessage = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
    if (/redirect/i.test(rawMessage) || /redirect/i.test(causeMessage)) {
      throw new ByokTransportError(
        'REDIRECT_REJECTED',
        'BYOK transport rejected upstream redirect',
        { statusCode: 502, failureKind: 'definitive_failure' },
      )
    }

    // Never leak raw upstream error messages, URLs, or credentials.
    throw new ByokTransportError(
      'NETWORK_ERROR',
      'BYOK upstream provider request failed before receiving a valid response',
      { statusCode: 502, failureKind: 'outcome_unknown' },
    )
  }

  try {
    if (
      response.redirected
      || response.type === 'opaqueredirect'
      || (response.status >= 300 && response.status < 400)
    ) {
      cancelResponseBody(response.body)
      throw new ByokTransportError(
        'REDIRECT_REJECTED',
        `BYOK transport rejected upstream HTTP ${response.status} redirect`,
        { statusCode: 502, failureKind: 'definitive_failure' },
      )
    }

    if (!response.ok) {
      // Cancel upstream error body immediately so echoed credentials, headers,
      // or upstream stack traces can never leak through error messages.
      cancelResponseBody(response.body)
      throw new ByokTransportError(
        'UPSTREAM_HTTP_ERROR',
        `BYOK upstream provider request failed with HTTP ${response.status}`,
        {
          statusCode: response.status,
          failureKind: response.status >= 500 ? 'outcome_unknown' : 'definitive_failure',
        },
      )
    }

    const responseText = await readBoundedResponseText(response, options.maxResponseBytes)
    if (hasReflectedByokSecretInText(responseText, options.secrets)) {
      throw new ByokTransportError(
        'INVALID_RESPONSE',
        'BYOK upstream provider response reflected sensitive credential material',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(responseText) as unknown
    }
    catch {
      throw new ByokTransportError(
        'INVALID_RESPONSE',
        'BYOK upstream provider returned invalid JSON payload',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }

    if (hasReflectedByokSecretInParsedJson(parsedJson, options.secrets)) {
      throw new ByokTransportError(
        'INVALID_RESPONSE',
        'BYOK upstream provider response reflected sensitive credential material',
        { statusCode: 502, failureKind: 'invalid_response' },
      )
    }

    return parsedJson
  }
  catch (error) {
    if (error instanceof ByokTransportError) {
      throw error
    }
    if (timedOut) {
      throw new ByokTransportError(
        'TIMEOUT',
        'BYOK upstream provider response timed out',
        { statusCode: 504, failureKind: 'outcome_unknown' },
      )
    }
    if (
      controller.signal.aborted
      || (error instanceof DOMException && error.name === 'AbortError')
    ) {
      throw new ByokTransportError(
        'ABORTED',
        'BYOK upstream provider response was aborted',
        { statusCode: 499, failureKind: 'outcome_unknown' },
      )
    }
    throw new ByokTransportError(
      'INVALID_RESPONSE',
      'BYOK upstream provider response stream failed',
      { statusCode: 502, failureKind: 'outcome_unknown' },
    )
  }
  finally {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener('abort', onCallerAbort)
  }
}

export function formatByokResponseJsonSchemaContract(
  responseJsonSchema: ByokResponseJsonSchema,
): string {
  return [
    `REQUIRED JSON OUTPUT SCHEMA (${responseJsonSchema.name}):`,
    'Return ONLY a single valid JSON object conforming strictly to this JSON Schema (no markdown fences, no commentary):',
    JSON.stringify(responseJsonSchema.schema),
  ].join('\n')
}

export function applyByokResponseJsonSchemaToMessages(
  messages: readonly ByokChatMessage[],
  responseJsonSchema?: ByokResponseJsonSchema,
): readonly ByokChatMessage[] {
  if (!responseJsonSchema) return messages
  const serializedSchema = JSON.stringify(responseJsonSchema.schema)
  const directive = formatByokResponseJsonSchemaContract(responseJsonSchema)
  const systemIndex = messages.findIndex(message => message.role === 'system')
  if (systemIndex >= 0) {
    const existingSystem = messages[systemIndex]!
    if (existingSystem.content.includes(serializedSchema)) {
      return messages
    }
    return messages.map((message, index) =>
      index === systemIndex
        ? { ...message, content: `${message.content}\n\n${directive}` }
        : message,
    )
  }
  return [{ role: 'system', content: directive }, ...messages]
}

function validateResponseJsonSchema(
  responseJsonSchema: ByokResponseJsonSchema | undefined,
): ByokResponseJsonSchema | undefined {
  if (responseJsonSchema === undefined) return undefined
  if (!responseJsonSchema || typeof responseJsonSchema !== 'object' || Array.isArray(responseJsonSchema)) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK responseJsonSchema must be an object',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
  if (
    typeof responseJsonSchema.name !== 'string'
    || !RESPONSE_JSON_SCHEMA_NAME_REGEX.test(responseJsonSchema.name)
  ) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK responseJsonSchema.name must match /^[A-Za-z0-9_-]{1,64}$/',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
  if (
    !responseJsonSchema.schema
    || typeof responseJsonSchema.schema !== 'object'
    || Array.isArray(responseJsonSchema.schema)
  ) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK responseJsonSchema.schema must be a JSON Schema object',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
  if (responseJsonSchema.strict !== undefined && typeof responseJsonSchema.strict !== 'boolean') {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK responseJsonSchema.strict must be a boolean when provided',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }
  return responseJsonSchema
}

function buildProviderRequestPayload(
  provider: ByokProvider,
  model: string,
  messages: readonly ByokChatMessage[],
  temperature: number,
  explicitTemperature: number | undefined,
  maxTokens: number,
  responseJsonSchema?: ByokResponseJsonSchema,
): string {
  const effectiveMessages = applyByokResponseJsonSchemaToMessages(messages, responseJsonSchema)
  const openAiResponseFormat = responseJsonSchema
    ? {
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: responseJsonSchema.name,
            strict: responseJsonSchema.strict ?? true,
            schema: responseJsonSchema.schema,
          },
        },
      }
    : {}

  switch (provider) {
    case 'openrouter':
      return JSON.stringify({
        model,
        messages: effectiveMessages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
        ...openAiResponseFormat,
        provider: {
          zdr: true,
          data_collection: 'deny',
          allow_fallbacks: false,
        },
      })
    case 'openai':
      return JSON.stringify({
        model,
        messages: effectiveMessages,
        ...(explicitTemperature !== undefined ? { temperature: explicitTemperature } : {}),
        max_completion_tokens: maxTokens,
        stream: false,
        store: false,
        ...openAiResponseFormat,
      })
    case 'anthropic': {
      const systemText = effectiveMessages
        .filter(message => message.role === 'system')
        .map(message => message.content)
        .join('\n\n')
      const conversationMessages = effectiveMessages
        .filter(message => message.role !== 'system')
        .map(message => ({ role: message.role, content: message.content }))
      if (conversationMessages.length === 0) {
        throw new ByokTransportError(
          'INVALID_REQUEST',
          'Anthropic BYOK requests require at least one non-system message',
          { statusCode: 400, failureKind: 'not_dispatched' },
        )
      }
      return JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature,
        ...(systemText ? { system: systemText } : {}),
        messages: conversationMessages,
      })
    }
    case 'gemini': {
      const systemText = effectiveMessages
        .filter(message => message.role === 'system')
        .map(message => message.content)
        .join('\n\n')
      const contents = effectiveMessages
        .filter(message => message.role !== 'system')
        .map(message => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        }))
      if (contents.length === 0) {
        throw new ByokTransportError(
          'INVALID_REQUEST',
          'Gemini BYOK requests require at least one non-system message',
          { statusCode: 400, failureKind: 'not_dispatched' },
        )
      }
      return JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
          ...(responseJsonSchema
            ? {
                responseMimeType: 'application/json',
                responseJsonSchema: responseJsonSchema.schema,
              }
            : {}),
        },
      })
    }
  }
}

function buildProviderRequestHeaders(
  provider: ByokProvider,
  apiKey: string,
  cloudflareAiGateway?: { readonly gatewayApiKey?: string },
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  }

  switch (provider) {
    case 'openrouter':
      headers.Authorization = `Bearer ${apiKey}`
      headers['HTTP-Referer'] = OPENROUTER_REFERER
      headers['X-Title'] = OPENROUTER_TITLE
      break
    case 'openai':
      headers.Authorization = `Bearer ${apiKey}`
      break
    case 'anthropic':
      headers['x-api-key'] = apiKey
      headers['anthropic-version'] = ANTHROPIC_API_VERSION
      break
    case 'gemini':
      // Pass Gemini key exclusively in the official HTTP header, never in URL query params.
      headers['x-goog-api-key'] = apiKey
      break
  }

  if (cloudflareAiGateway) {
    headers['cf-aig-collect-log'] = 'false'
    headers['cf-aig-collect-log-payload'] = 'false'
    headers['cf-aig-skip-cache'] = 'true'
    headers['cf-aig-max-attempts'] = '1'
    headers['cf-aig-no-wholesale'] = 'true'
    if (cloudflareAiGateway.gatewayApiKey) {
      headers['cf-aig-authorization'] = `Bearer ${cloudflareAiGateway.gatewayApiKey}`
    }
  }

  return headers
}

function parseProviderCompletionResponse(
  provider: ByokProvider,
  requestedModel: string,
  rawPayload: unknown,
  strictZeroDataRetention: boolean,
  usedCloudflareAiGateway: boolean,
): ByokCompletionResult {
  switch (provider) {
    case 'openrouter':
    case 'openai': {
      const parsed = openAiStyleResponseSchema.safeParse(rawPayload)
      if (!parsed.success) {
        throw new ByokTransportError(
          'INVALID_RESPONSE',
          'BYOK upstream provider returned an invalid completion response shape',
          { statusCode: 502, failureKind: 'invalid_response' },
        )
      }
      const choice = parsed.data.choices[0]!
      return Object.freeze({
        provider,
        model: requestedModel,
        text: choice.message.content,
        finishReason: choice.finish_reason ?? null,
        generationId: parsed.data.id ?? null,
        strictZeroDataRetention,
        usedCloudflareAiGateway,
        usage: Object.freeze({
          promptTokens: parsed.data.usage?.prompt_tokens ?? null,
          completionTokens: parsed.data.usage?.completion_tokens ?? null,
          totalTokens: parsed.data.usage?.total_tokens ?? null,
        }),
      })
    }
    case 'anthropic': {
      const parsed = anthropicResponseSchema.safeParse(rawPayload)
      if (!parsed.success) {
        throw new ByokTransportError(
          'INVALID_RESPONSE',
          'Anthropic BYOK upstream returned an invalid message response shape',
          { statusCode: 502, failureKind: 'invalid_response' },
        )
      }
      const textParts = parsed.data.content
        .filter(block => block.type === 'text' && typeof block.text === 'string')
        .map(block => block.text!)
      if (textParts.length === 0) {
        throw new ByokTransportError(
          'INVALID_RESPONSE',
          'Anthropic BYOK upstream returned no text content blocks',
          { statusCode: 502, failureKind: 'invalid_response' },
        )
      }
      const inputTokens = parsed.data.usage?.input_tokens ?? null
      const outputTokens = parsed.data.usage?.output_tokens ?? null
      return Object.freeze({
        provider,
        model: requestedModel,
        text: textParts.join(''),
        finishReason: parsed.data.stop_reason ?? null,
        generationId: parsed.data.id ?? null,
        strictZeroDataRetention,
        usedCloudflareAiGateway,
        usage: Object.freeze({
          promptTokens: inputTokens,
          completionTokens: outputTokens,
          totalTokens: inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null,
        }),
      })
    }
    case 'gemini': {
      const parsed = geminiResponseSchema.safeParse(rawPayload)
      if (!parsed.success) {
        throw new ByokTransportError(
          'INVALID_RESPONSE',
          'Gemini BYOK upstream returned an invalid candidate response shape',
          { statusCode: 502, failureKind: 'invalid_response' },
        )
      }
      const candidate = parsed.data.candidates[0]!
      const textParts = candidate.content.parts
        .filter(part => typeof part.text === 'string')
        .map(part => part.text!)
      if (textParts.length === 0) {
        throw new ByokTransportError(
          'INVALID_RESPONSE',
          'Gemini BYOK upstream returned no text parts',
          { statusCode: 502, failureKind: 'invalid_response' },
        )
      }
      return Object.freeze({
        provider,
        model: requestedModel,
        text: textParts.join(''),
        finishReason: candidate.finishReason ?? null,
        generationId: null,
        strictZeroDataRetention,
        usedCloudflareAiGateway,
        usage: Object.freeze({
          promptTokens: parsed.data.usageMetadata?.promptTokenCount ?? null,
          completionTokens: parsed.data.usageMetadata?.candidatesTokenCount ?? null,
          totalTokens: parsed.data.usageMetadata?.totalTokenCount ?? null,
        }),
      })
    }
  }
}

/**
 * Executes a single-attempt, strict-ZDR BYOK completion request against a
 * hardcoded canonical HTTPS provider endpoint (or verified Cloudflare AI Gateway).
 */
export async function executeByokCompletion(
  request: ByokCompletionRequest,
): Promise<ByokCompletionResult> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK completion request must be an object',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const rawRequest = request as unknown as Record<string, unknown>
  assertNoForbiddenCallerOverrides(rawRequest)
  assertNoPrivacyDowngradeOverrides(rawRequest)

  if (!isByokProvider(request.provider)) {
    throw new ByokTransportError(
      'UNSUPPORTED_PROVIDER',
      'BYOK provider is not in the closed provider allowlist',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const policy = lookupModelPolicy(request.provider, request.model)
  if (!policy) {
    throw new ByokTransportError(
      'UNSUPPORTED_MODEL',
      'Requested BYOK model is not in the closed provider allowlist',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const strictZeroDataRetention = request.strictZeroDataRetention ?? true
  if (typeof strictZeroDataRetention !== 'boolean') {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'strictZeroDataRetention must be a boolean',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const strictZdrAccountVerified = request.strictZdrAccountVerified ?? false
  if (typeof strictZdrAccountVerified !== 'boolean') {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'strictZdrAccountVerified must be a boolean',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (strictZeroDataRetention && !policy.zdrRoutingSupported) {
    throw new ByokTransportError(
      'ZDR_POLICY_VIOLATION',
      'Requested BYOK provider/model route does not support OpenRouter ZDR routing',
      { statusCode: 403, failureKind: 'not_dispatched' },
    )
  }

  if (strictZeroDataRetention && !strictZdrAccountVerified) {
    throw new ByokTransportError(
      'ZDR_POLICY_VIOLATION',
      'OpenRouter strict ZDR requires verified account or guardrail zero-retention configuration (strictZdrAccountVerified: true) in addition to per-request provider.zdr',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (
    typeof request.apiKey !== 'string'
    || request.apiKey.length < 8
    || request.apiKey.length > MAX_BYOK_API_KEY_LENGTH
    || !PRINTABLE_ASCII_REGEX.test(request.apiKey)
  ) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK credential key is missing or malformed',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK completion request requires at least one message',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  for (const message of request.messages) {
    if (
      !message
      || typeof message !== 'object'
      || !['system', 'user', 'assistant'].includes(message.role)
      || typeof message.content !== 'string'
      || message.content.length === 0
    ) {
      throw new ByokTransportError(
        'INVALID_REQUEST',
        'BYOK completion messages must have valid roles and non-empty string content',
        { statusCode: 400, failureKind: 'not_dispatched' },
      )
    }
  }

  const temperature = request.temperature ?? 0.7
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'BYOK temperature must be a finite number between 0 and 2',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const maxTokens = request.maxTokens ?? 1024
  assertPositiveBoundedInt(maxTokens, 32_768, 'maxTokens')

  const timeoutMs = assertPositiveBoundedInt(
    request.timeoutMs ?? DEFAULT_BYOK_TIMEOUT_MS,
    MAX_BYOK_TIMEOUT_MS,
    'timeoutMs',
  )
  const maxRequestBytes = assertPositiveBoundedInt(
    request.maxRequestBytes ?? DEFAULT_BYOK_MAX_REQUEST_BYTES,
    MAX_BYOK_REQUEST_BYTES_LIMIT,
    'maxRequestBytes',
  )
  const maxResponseBytes = assertPositiveBoundedInt(
    request.maxResponseBytes ?? DEFAULT_BYOK_MAX_RESPONSE_BYTES,
    MAX_BYOK_RESPONSE_BYTES_LIMIT,
    'maxResponseBytes',
  )

  const validatedGateway = request.cloudflareAiGateway
    ? validateCloudflareAiGatewayConfig(request.cloudflareAiGateway)
    : undefined
  const validatedResponseJsonSchema = validateResponseJsonSchema(request.responseJsonSchema)

  const url = resolveByokProviderEndpoint(request.provider, policy.model, request.cloudflareAiGateway)
  const headers = buildProviderRequestHeaders(request.provider, request.apiKey, validatedGateway)
  const body = buildProviderRequestPayload(
    request.provider,
    policy.model,
    request.messages,
    temperature,
    request.temperature,
    maxTokens,
    validatedResponseJsonSchema,
  )

  const secrets = [request.apiKey, validatedGateway?.gatewayApiKey]
  const parsedPayload = await executeSingleAttemptJsonPost({
    url,
    headers,
    body,
    timeoutMs,
    maxRequestBytes,
    maxResponseBytes,
    signal: request.signal,
    fetchImpl: request.fetchImpl,
    secrets,
  })

  const result = parseProviderCompletionResponse(
    request.provider,
    policy.model,
    parsedPayload,
    strictZeroDataRetention,
    validatedGateway !== undefined,
  )

  if (
    hasReflectedByokSecretInText(result.text, secrets)
    || (result.finishReason !== null && hasReflectedByokSecretInText(result.finishReason, secrets))
    || (result.generationId !== null && hasReflectedByokSecretInText(result.generationId, secrets))
  ) {
    throw new ByokTransportError(
      'INVALID_RESPONSE',
      'BYOK upstream provider response reflected sensitive credential material',
      { statusCode: 502, failureKind: 'invalid_response' },
    )
  }

  return result
}

/**
 * Exchanges an OpenRouter OAuth PKCE authorization code for a learner's API key
 * strictly against `POST https://openrouter.ai/api/v1/auth/keys` using S256.
 * Enforces `redirect: 'error'`, single attempt, strict timeout, bounded response
 * bytes, schema validation, and zero secret leakage in errors.
 */
export async function exchangeOpenRouterPkceCode(
  request: OpenRouterPkceExchangeRequest,
): Promise<OpenRouterPkceExchangeResult> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'OpenRouter PKCE exchange request must be an object',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const rawRequest = request as unknown as Record<string, unknown>
  assertNoForbiddenCallerOverrides(rawRequest)

  if (request.codeChallengeMethod !== undefined && request.codeChallengeMethod !== 'S256') {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'OpenRouter PKCE exchange requires codeChallengeMethod "S256"',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (
    typeof request.code !== 'string'
    || request.code.length === 0
    || request.code.length > 2048
    || hasWhitespaceOrControlChar(request.code)
  ) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'OpenRouter PKCE authorization code is missing or invalid',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  if (typeof request.codeVerifier !== 'string' || !PKCE_VERIFIER_REGEX.test(request.codeVerifier)) {
    throw new ByokTransportError(
      'INVALID_REQUEST',
      'OpenRouter PKCE codeVerifier must be 43-128 RFC 7636 unreserved characters',
      { statusCode: 400, failureKind: 'not_dispatched' },
    )
  }

  const timeoutMs = assertPositiveBoundedInt(
    request.timeoutMs ?? DEFAULT_BYOK_TIMEOUT_MS,
    MAX_BYOK_TIMEOUT_MS,
    'timeoutMs',
  )
  const maxResponseBytes = assertPositiveBoundedInt(
    request.maxResponseBytes ?? DEFAULT_BYOK_PKCE_MAX_RESPONSE_BYTES,
    MAX_BYOK_PKCE_RESPONSE_BYTES_LIMIT,
    'maxResponseBytes',
  )

  const url = assertCanonicalHttpsUrl(
    BYOK_OPENROUTER_PKCE_EXCHANGE_URL,
    BYOK_PROVIDER_ENDPOINTS.openrouter.host,
  )

  const body = JSON.stringify({
    code: request.code,
    code_verifier: request.codeVerifier,
    code_challenge_method: 'S256',
  })

  const rawPayload = await executeSingleAttemptJsonPost({
    url,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body,
    timeoutMs,
    maxRequestBytes: 4096,
    maxResponseBytes,
    signal: request.signal,
    fetchImpl: request.fetchImpl,
    secrets: [request.code, request.codeVerifier],
  })

  const parsed = openRouterPkceResponseSchema.safeParse(rawPayload)
  if (!parsed.success || !PRINTABLE_ASCII_REGEX.test(parsed.data.key)) {
    throw new ByokTransportError(
      'INVALID_RESPONSE',
      'OpenRouter PKCE exchange returned an invalid credential payload',
      { statusCode: 502, failureKind: 'invalid_response' },
    )
  }

  return Object.freeze({
    apiKey: parsed.data.key,
    maskedSuffix: formatMaskedCredentialSuffix(parsed.data.key),
  })
}
