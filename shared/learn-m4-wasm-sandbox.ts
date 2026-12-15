import { z } from 'zod'
import { LearnInputValidationError } from './learn-v2-errors'
import {
  LEARN_M4_MICROLAB_PROVENANCE_TIERS,
  MICROLAB_AVAILABILITIES,
  MICROLAB_PROVENANCE_LABELS,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  detectMicroLabForbiddenDisclosureKeys,
  isSafeMicroLabText,
  microLabSourceDependencySchema,
  normalizeMicroLabCanonicalUrl,
  type MicroLabAvailability,
  type MicroLabDisclosureViolation,
  type MicroLabProvenanceTier,
  type MicroLabSourceDependency,
} from './learn-m4-microlabs'

/**
 * Milestone M4-04A — Pure Credential-Free WASM Micro-Lab Sandbox Protocol,
 * Origin/CSP Policy & Resource Cap Contract.
 *
 * 100% pure, module-load-pure TypeScript + Zod v4 module with ZERO Convex, Nitro, Vue,
 * DOM, network, `Math.random()`, `eval`, or `new Function` usage.
 *
 * Governing security invariants (M4 Pre-Build Security/Architecture Spec Audit):
 * - Dedicated credential-free execution origin: strictly rejects same-origin execution
 *   (`sandboxOrigin === appOrigin`), non-HTTPS origins (loopback HTTP `127.0.0.1:<port>`
 *   or `localhost:<port>` allowed ONLY with explicit `allowLoopbackDev: true` AND strictly
 *   different origin/port from `appOrigin`), URL credentials (`user:pass@`), paths/queries/
 *   fragments on origins, and opaque `'null'` origin values in origin-policy config.
 * - Minimal iframe sandbox policy: strictly `allow-scripts` ONLY. Forbids `allow-same-origin`,
 *   `allow-top-navigation`, `allow-forms`, `allow-popups`, `allow-downloads`,
 *   `allow-storage-access-by-user-activation`, and all other tokens. Because `allow-same-origin`
 *   is omitted, the sandboxed iframe document ALWAYS executes with a WHATWG HTML opaque origin
 *   (`'null'`), preventing cookie/storage access on both `appOrigin` and `sandboxOrigin`.
 * - Strict Document & Worker CSP: minimal directives with mandatory `connect-src 'none'`,
 *   zero `'unsafe-eval'`, zero `'unsafe-inline'`, zero wildcards (`*`), and exact single-origin
 *   `frame-ancestors <appOrigin>`.
 * - Bounded runtimes & hard resource ceilings: finite safe-integer enforcement for code input
 *   bytes (`<= 32_768`), execution timeout (`default 4_000ms`, ceiling `<= 10_000ms`), WASM
 *   linear memory (`default 64 MiB`, ceiling `<= 128 MiB`), combined stdout+stderr output bytes
 *   (`<= 16_384`, deterministic UTF-8 safe truncation), structured table bounds (`<= 200` rows,
 *   `<= 24` columns, `<= 256` cell chars), full serialized envelope cap (`<= 65_536` UTF-8 bytes),
 *   and disposable worker recycle policy.
 * - Strict WHATWG-compliant `postMessage` & `MessageChannel` envelope verification: pre-parse
 *   prototype-pollution guard (`__proto__`, `constructor`, `prototype`), pre-parse payload
 *   byte/depth caps, transport-aware origin & source binding (`opaque_iframe_post_message`:
 *   `sandbox_to_host` requires opaque `event.origin === 'null'` + host-verified
 *   `event.source === iframe.contentWindow` (`sourceMatched: true`), `host_to_sandbox` requires
 *   exact canonical `event.origin === expectedAppOrigin` and rejects `'null'`; `message_port`:
 *   requires `MessagePort` `event.origin === ''` bound to the transferred port), constant-time
 *   `channelToken` & `runId` checks, and strict Zod `.strict()` schemas.
 * - Ungraded output, Learn Standard `#20` structural isolation (`G-03`), ADR-0009 provenance,
 *   and canonical rights-withdrawal fail-closed suppression (`G-01`) with `Cache-Control: no-store`
 *   offline exclusion when rights-dependent.
 */

export const LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION = 'learn-v2.m4-wasm-sandbox.v1' as const

export const WASM_SANDBOX_RUNTIMES = Object.freeze([
  'python_pyodide',
  'sqlite_wasm',
  'js_sandbox',
] as const)
export type WasmSandboxRuntime = typeof WASM_SANDBOX_RUNTIMES[number]

export const WASM_SANDBOX_WORKER_LIFETIMES = Object.freeze([
  'single_run',
  'recycle_on_fault',
] as const)
export type WasmSandboxWorkerLifetime = typeof WASM_SANDBOX_WORKER_LIFETIMES[number]

export const WASM_SANDBOX_EXECUTION_STATUSES = Object.freeze([
  'completed',
  'runtime_error',
  'timeout',
  'memory_limit_exceeded',
  'output_truncated',
] as const)
export type WasmSandboxExecutionStatus = typeof WASM_SANDBOX_EXECUTION_STATUSES[number]

export const WASM_SANDBOX_TERMINATE_REASONS = Object.freeze([
  'user_cancelled',
  'timeout',
  'memory_limit_exceeded',
  'host_unmount',
  'protocol_violation',
] as const)
export type WasmSandboxTerminateReason = typeof WASM_SANDBOX_TERMINATE_REASONS[number]

export const WASM_SANDBOX_FAULT_CODES = Object.freeze([
  'worker_crashed',
  'wasm_instantiation_failed',
  'memory_limit_exceeded',
  'timeout',
  'protocol_violation',
  'runtime_unavailable',
] as const)
export type WasmSandboxFaultCode = typeof WASM_SANDBOX_FAULT_CODES[number]

export const WASM_SANDBOX_MESSAGE_TRANSPORTS = Object.freeze([
  'opaque_iframe_post_message',
  'message_port',
] as const)
export type WasmSandboxMessageTransport = typeof WASM_SANDBOX_MESSAGE_TRANSPORTS[number]

export const WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE = 'allow-scripts' as const

export const WASM_SANDBOX_ALLOWED_IFRAME_TOKENS = Object.freeze([
  'allow-scripts',
] as const)

export const WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS = Object.freeze([
  'allow-same-origin',
  'allow-top-navigation',
  'allow-top-navigation-by-user-activation',
  'allow-top-navigation-to-custom-protocols',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-downloads',
  'allow-storage-access-by-user-activation',
  'allow-modals',
  'allow-pointer-lock',
  'allow-orientation-lock',
  'allow-presentation',
] as const)

export const WASM_SANDBOX_LIMITS = Object.freeze({
  maxCodeInputBytes: 32_768,
  minTimeoutMs: 100,
  defaultTimeoutMs: 4_000,
  maxTimeoutMs: 10_000,
  minMemoryLimitBytes: 4 * 1024 * 1024,
  defaultMemoryLimitBytes: 64 * 1024 * 1024,
  maxMemoryLimitBytes: 128 * 1024 * 1024,
  maxOutputBytes: 16_384,
  maxTableCount: 8,
  maxTableRows: 200,
  maxTableColumns: 24,
  maxTableCellChars: 256,
  maxSeedFixtureBytes: 16_384,
  maxSeedFixtureTables: 8,
  maxSeedFixtureFiles: 8,
  maxSeedFixtureFileBytes: 8_192,
  maxEnvelopeBytes: 65_536,
  minEnvelopeBytesCap: 256,
  maxEnvelopeDepth: 12,
  maxEnvelopeWalkNodes: 32_768,
  maxFaultsBeforeWorkerRecycle: 1,
  maxRunsPerWorkerDefault: 1,
  maxRunsPerWorkerCeiling: 1,
  maxSourceDependencies: 16,
  maxCspHeaderLength: 2_048,
} as const)

export const WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE = 'One or more sources backing this interactive code sandbox have been withdrawn pending rights review. Starter code, seed data, and execution controls are temporarily unavailable.' as const

export const WASM_SANDBOX_NO_STORE_CACHE_CONTROL = 'no-store' as const

export {
  LEARN_M4_MICROLAB_PROVENANCE_TIERS,
  MICROLAB_AVAILABILITIES,
  MICROLAB_PROVENANCE_LABELS,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  normalizeMicroLabCanonicalUrl,
}
export type {
  MicroLabAvailability,
  MicroLabDisclosureViolation,
  MicroLabProvenanceTier,
  MicroLabSourceDependency,
}

// ============================================================================
// Pure Internal Helpers: Deep Freeze, UTF-8 Sizing, Constant-Time Comparison
// ============================================================================

const utf8Encoder = new TextEncoder()

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const PROHIBITED_CONTROL_OR_FORMAT_RE = /[\p{Cc}\p{Cf}]/u
const PROHIBITED_FORMAT_RE = /\p{Cf}/u
const IPV4_HOSTNAME_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u
const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const RUN_ID_RE = /^[a-zA-Z0-9_-]{8,96}$/u
const CHANNEL_TOKEN_RE = /^[a-zA-Z0-9._-]{24,128}$/u
const SAFE_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true
      i++
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true
    }
  }
  return false
}

function replaceUnpairedSurrogates(text: string): string {
  if (!hasUnpairedSurrogate(text)) return text
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        out += text.slice(i, i + 2)
        i++
      }
      else {
        out += '\uFFFD'
      }
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      out += '\uFFFD'
    }
    else {
      out += text[i]!
    }
  }
  return out
}

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength
}

/**
 * Constant-time UTF-8 string comparison for channel tokens and nonce-bound IDs.
 * Always scans `max(left.length, right.length)` bytes to avoid early-exit timing leaks.
 */
export function timingSafeEqualWasmTokens(left: string, right: string): boolean {
  const leftBytes = utf8Encoder.encode(left)
  const rightBytes = utf8Encoder.encode(right)
  const maxLength = Math.max(leftBytes.length, rightBytes.length)
  let diff = leftBytes.length ^ rightBytes.length
  for (let i = 0; i < maxLength; i++) {
    const a = i < leftBytes.length ? leftBytes[i]! : 0
    const b = i < rightBytes.length ? rightBytes[i]! : 0
    diff |= a ^ b
  }
  return diff === 0
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function safeIntSchema(min: number, max: number, label: string) {
  return z
    .number()
    .refine(Number.isSafeInteger, `${label} must be a finite safe integer`)
    .refine(value => value >= min, `${label} must be >= ${min}`)
    .refine(value => value <= max, `${label} must be <= ${max}`)
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .refine(isSafeMicroLabText, 'Text contains prohibited control, format, HTML, unsafe URI, or executable JavaScript constructs')
    .refine(value => value === value.trim(), 'Text must not have leading or trailing whitespace')
    .refine(value => value.length >= min, `Text must contain at least ${min} characters`)
    .refine(value => value.length <= max, `Text must not exceed ${max} characters`)
}

function hasProhibitedCodeControl(value: string): boolean {
  if (PROHIBITED_FORMAT_RE.test(value)) return true
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    // Permit ordinary whitespace controls: \t (9), \n (10), \r (13).
    if (code === 9 || code === 10 || code === 13) continue
    if (code <= 0x1F || (code >= 0x7F && code <= 0x9F)) return true
  }
  return false
}

function isSafeExecutableCodeText(value: string): boolean {
  if (hasUnpairedSurrogate(value)) return false
  if (hasProhibitedCodeControl(value)) return false
  return true
}

const executableCodeSchema = z
  .string()
  .refine(isSafeExecutableCodeText, 'Code contains prohibited NUL, control, BiDi format characters, or unpaired surrogates')
  .refine(value => value.trim().length > 0, 'Code must not be empty or whitespace-only')
  .refine(
    value => utf8ByteLength(value) <= WASM_SANDBOX_LIMITS.maxCodeInputBytes,
    `Code exceeds max input limit (${WASM_SANDBOX_LIMITS.maxCodeInputBytes} UTF-8 bytes)`,
  )

const sandboxOutputTextSchema = z
  .string()
  .refine(value => !hasUnpairedSurrogate(value), 'Output contains unpaired UTF-16 surrogates')
  .refine(value => !value.includes('\u0000'), 'Output contains prohibited NUL byte')
  .refine(
    value => utf8ByteLength(value) <= WASM_SANDBOX_LIMITS.maxOutputBytes,
    `Output stream exceeds max output limit (${WASM_SANDBOX_LIMITS.maxOutputBytes} UTF-8 bytes)`,
  )

const stableIdSchema = z
  .string()
  .regex(STABLE_ID_RE, 'Identifier must match lowercase stable ID format')
  .refine(isSafeMicroLabText, 'Identifier contains prohibited content')

const runIdSchema = z
  .string()
  .regex(RUN_ID_RE, 'runId must be an 8-96 character alphanumeric/underscore/hyphen nonce')

const channelTokenSchema = z
  .string()
  .regex(CHANNEL_TOKEN_RE, 'channelToken must be a 24-128 character URL-safe token')

// ============================================================================
// 1. Dedicated Credential-Free Execution Origin & Iframe Policy Validation
// ============================================================================

export interface WasmSandboxOriginValidationOptions {
  readonly allowLoopbackDev?: boolean
}

export interface WasmSandboxOriginPolicyInput {
  readonly appOrigin: string
  readonly sandboxOrigin: string
  readonly iframeSandbox?: string
  readonly allowLoopbackDev?: boolean
}

export interface ValidatedWasmSandboxIframePolicy {
  readonly sandboxAttribute: typeof WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE
  readonly tokens: readonly [typeof WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE]
}

export interface ValidatedWasmSandboxOriginPolicy {
  readonly appOrigin: string
  readonly sandboxOrigin: string
  readonly allowLoopbackDev: boolean
  readonly iframeSandbox: typeof WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE
  readonly iframeTokens: readonly [typeof WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE]
  readonly documentCsp: string
  readonly workerCsp: string
}

const FORBIDDEN_IFRAME_TOKEN_SET: ReadonlySet<string> = new Set(WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS)

/**
 * Validates an iframe `sandbox` attribute string for the WASM execution host.
 * Strictly requires `allow-scripts` ONLY and fails closed on empty strings,
 * duplicates, whitespace tricks, unknown tokens, or any forbidden privilege token
 * (`allow-same-origin`, `allow-top-navigation`, `allow-forms`, `allow-popups`,
 * `allow-downloads`, `allow-storage-access-by-user-activation`, etc.).
 */
export function validateWasmSandboxIframePolicy(sandboxAttribute: unknown): ValidatedWasmSandboxIframePolicy {
  if (typeof sandboxAttribute !== 'string') {
    throw new LearnInputValidationError('iframe sandbox policy must be a string set strictly to "allow-scripts"')
  }
  if (hasUnpairedSurrogate(sandboxAttribute) || PROHIBITED_CONTROL_OR_FORMAT_RE.test(sandboxAttribute)) {
    throw new LearnInputValidationError('iframe sandbox policy contains prohibited control or format characters')
  }
  if (sandboxAttribute !== sandboxAttribute.trim() || sandboxAttribute.length === 0) {
    throw new LearnInputValidationError('iframe sandbox policy must be exact "allow-scripts" with no leading/trailing whitespace')
  }

  const rawTokens = sandboxAttribute.split(/\s+/u)
  for (const token of rawTokens) {
    const lower = token.toLowerCase()
    if (FORBIDDEN_IFRAME_TOKEN_SET.has(lower)) {
      throw new LearnInputValidationError(`Forbidden iframe sandbox token "${token}" is strictly prohibited`)
    }
    if (token !== WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE) {
      throw new LearnInputValidationError(
        `Unexpected iframe sandbox token "${token}"; only exact "${WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE}" is permitted`,
      )
    }
  }

  if (rawTokens.length !== 1 || sandboxAttribute !== WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE) {
    throw new LearnInputValidationError(
      `iframe sandbox policy must contain exact single token "${WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE}"`,
    )
  }

  return Object.freeze({
    sandboxAttribute: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    tokens: WASM_SANDBOX_ALLOWED_IFRAME_TOKENS,
  })
}

function isLoopbackDevHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

/**
 * Validates a single canonical origin string (scheme + host + optional non-default port).
 * Rejects opaque `'null'`, wildcards, credentials (`user:pass@`), paths (including trailing `/`),
 * queries, fragments, control chars, non-HTTPS (unless `allowLoopbackDev: true` with explicit
 * port on `localhost` / `127.0.0.1`), and non-canonical port/hostname formatting.
 */
export function validateWasmSandboxOrigin(
  rawOrigin: unknown,
  label: string,
  options: WasmSandboxOriginValidationOptions = {},
): string {
  if (typeof rawOrigin !== 'string') {
    throw new LearnInputValidationError(`${label} must be a canonical origin string`)
  }
  if (options.allowLoopbackDev !== undefined && typeof options.allowLoopbackDev !== 'boolean') {
    throw new LearnInputValidationError('allowLoopbackDev must be a boolean')
  }
  const allowLoopbackDev = options.allowLoopbackDev === true

  if (rawOrigin.length === 0 || rawOrigin.length > 256) {
    throw new LearnInputValidationError(`${label} must be between 1 and 256 characters`)
  }
  if (hasUnpairedSurrogate(rawOrigin) || PROHIBITED_CONTROL_OR_FORMAT_RE.test(rawOrigin)) {
    throw new LearnInputValidationError(`${label} contains prohibited control, format, or surrogate characters`)
  }
  if (rawOrigin !== rawOrigin.trim() || /\s/u.test(rawOrigin)) {
    throw new LearnInputValidationError(`${label} must not contain whitespace`)
  }
  if (rawOrigin.toLowerCase() === 'null') {
    throw new LearnInputValidationError(`${label} cannot be opaque origin "null"`)
  }
  if (rawOrigin.includes('*') || rawOrigin.includes('\\')) {
    throw new LearnInputValidationError(`${label} must not contain wildcards or backslashes`)
  }
  if (rawOrigin.includes('@')) {
    throw new LearnInputValidationError(`${label} must not contain credentials or userinfo ("@")`)
  }
  if (rawOrigin.includes('?') || rawOrigin.includes('#')) {
    throw new LearnInputValidationError(`${label} must not contain query or fragment components`)
  }

  const schemeEnd = rawOrigin.indexOf('://')
  if (schemeEnd <= 0) {
    throw new LearnInputValidationError(`${label} must include an explicit scheme ("https://")`)
  }
  const authority = rawOrigin.slice(schemeEnd + 3)
  if (authority.length === 0 || authority.includes('/')) {
    throw new LearnInputValidationError(`${label} must be a bare origin with zero path or trailing slash`)
  }

  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  }
  catch {
    throw new LearnInputValidationError(`${label} is not a valid URL origin`)
  }

  if (parsed.origin === 'null') {
    throw new LearnInputValidationError(`${label} resolved to opaque origin "null"`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new LearnInputValidationError(`${label} must not contain embedded URL credentials`)
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new LearnInputValidationError(`${label} must not contain path, query, or fragment components`)
  }

  const protocol = parsed.protocol.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()

  if (!hostname || hostname.endsWith('.')) {
    throw new LearnInputValidationError(`${label} has an empty or trailing-dot hostname`)
  }

  if (protocol === 'http:') {
    if (!allowLoopbackDev) {
      throw new LearnInputValidationError(
        `${label} must use HTTPS (loopback HTTP requires explicit allowLoopbackDev: true)`,
      )
    }
    if (!isLoopbackDevHost(hostname)) {
      throw new LearnInputValidationError(
        `${label} HTTP is only permitted for loopback dev hosts 127.0.0.1 or localhost`,
      )
    }
    if (parsed.port === '') {
      throw new LearnInputValidationError(
        `${label} loopback dev HTTP origin must specify an explicit non-default port`,
      )
    }
  }
  else if (protocol === 'https:') {
    const loopback = isLoopbackDevHost(hostname)
    if (loopback) {
      if (!allowLoopbackDev) {
        throw new LearnInputValidationError(
          `${label} loopback host "${hostname}" requires explicit allowLoopbackDev: true`,
        )
      }
      if (parsed.port === '') {
        throw new LearnInputValidationError(
          `${label} loopback dev origin must specify an explicit non-default port`,
        )
      }
    }
    else {
      if (
        !hostname.includes('.')
        || hostname.endsWith('.localhost')
        || hostname.endsWith('.local')
        || hostname.endsWith('.internal')
        || hostname.startsWith('[')
        || IPV4_HOSTNAME_RE.test(hostname)
      ) {
        throw new LearnInputValidationError(
          `${label} must use a valid public HTTPS hostname (no private/local/IPv4 literals)`,
        )
      }
    }
  }
  else {
    throw new LearnInputValidationError(`${label} scheme "${protocol}" is prohibited; HTTPS is required`)
  }

  // Reject invalid port 0 in both production and loopback dev origins.
  if (parsed.port !== '') {
    const portNumber = Number(parsed.port)
    if (!Number.isSafeInteger(portNumber) || portNumber < 1 || portNumber > 65_535) {
      throw new LearnInputValidationError(
        `${label} port "${parsed.port}" must be an integer between 1 and 65535`,
      )
    }
  }

  // Enforce exact canonical serialization (rejects redundant default ports like `:443` / `:80`,
  // empty trailing `:`, or punycode/IP normalization mismatches).
  if (rawOrigin.toLowerCase() !== parsed.origin.toLowerCase()) {
    throw new LearnInputValidationError(
      `${label} must use exact canonical origin serialization ("${parsed.origin}") without redundant default ports`,
    )
  }

  return parsed.origin
}

/**
 * Validates the dedicated credential-free WASM sandbox origin pair and iframe sandbox policy.
 *
 * Transport & isolation architecture (WHATWG HTML compliant):
 * - `sandboxOrigin` is a dedicated credential-free cross-origin host serving the iframe document
 *   and WASM worker assets with `frame-ancestors <appOrigin>` and zero app cookies.
 * - `iframeSandbox` is strictly `'allow-scripts'` ONLY (without `allow-same-origin`), so the
 *   loaded iframe document executes in a unique opaque origin (`'null'`).
 * - Consequently, `host_to_sandbox` messages delivered via `iframe.contentWindow.postMessage(..., '*')`
 *   arrive inside the iframe with `event.origin === appOrigin` (verified strictly against
 *   `expectedAppOrigin`, never `'null'`), while `sandbox_to_host` messages via
 *   `window.parent.postMessage(...)` arrive at the host with `event.origin === 'null'` and are
 *   authenticated by `event.source === iframe.contentWindow` (`sourceMatched: true`) + exact
 *   `runId` + constant-time per-run `channelToken`. Alternatively, both directions may run over a
 *   transferred `MessageChannel` `MessagePort` (`transport: 'message_port'`, `event.origin === ''`)
 *   bound to the dedicated port + `runId` + constant-time `channelToken`.
 *
 * Guarantees:
 * - Both `appOrigin` and `sandboxOrigin` are valid canonical origins (never `'null'`).
 * - `sandboxOrigin !== appOrigin` (strictly cross-origin execution, including port separation on loopback dev).
 * - `iframeSandbox` is strictly `'allow-scripts'` ONLY (forbids `allow-same-origin`, etc.).
 * - Returns canonical origins plus pre-built validated Document & Worker CSP headers.
 */
export function validateWasmSandboxOrigins(input: unknown): ValidatedWasmSandboxOriginPolicy {
  if (!isPlainObject(input)) {
    throw new LearnInputValidationError('WASM sandbox origin policy input must be a plain object')
  }

  const allowedKeys = new Set(['appOrigin', 'sandboxOrigin', 'iframeSandbox', 'allowLoopbackDev'])
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      throw new LearnInputValidationError(`Unknown WASM sandbox origin policy key "${key}"`)
    }
  }

  const allowLoopbackDev = input.allowLoopbackDev === undefined ? false : input.allowLoopbackDev
  if (typeof allowLoopbackDev !== 'boolean') {
    throw new LearnInputValidationError('allowLoopbackDev must be a boolean')
  }

  const appOrigin = validateWasmSandboxOrigin(input.appOrigin, 'appOrigin', { allowLoopbackDev })
  const sandboxOrigin = validateWasmSandboxOrigin(input.sandboxOrigin, 'sandboxOrigin', { allowLoopbackDev })

  if (sandboxOrigin === appOrigin) {
    throw new LearnInputValidationError(
      `WASM sandbox must run on a dedicated cross-origin host: sandboxOrigin ("${sandboxOrigin}") cannot equal appOrigin`,
    )
  }

  // RFC 6265 cookies are host-scoped (not port-scoped). Outside explicit loopback dev
  // with both origins on loopback hosts, require distinct hostnames so non-loopback
  // origins cannot share cookies across ports.
  const appHost = new URL(appOrigin).hostname.toLowerCase()
  const sandboxHost = new URL(sandboxOrigin).hostname.toLowerCase()
  const bothLoopbackDevHosts = allowLoopbackDev && isLoopbackDevHost(appHost) && isLoopbackDevHost(sandboxHost)
  if (!bothLoopbackDevHosts && appHost === sandboxHost) {
    throw new LearnInputValidationError(
      `WASM sandbox must use a distinct hostname from appOrigin ("${appHost}") to prevent cross-port cookie sharing`,
    )
  }

  const iframePolicy = validateWasmSandboxIframePolicy(
    input.iframeSandbox === undefined ? WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE : input.iframeSandbox,
  )

  const documentCsp = buildWasmSandboxDocumentCsp(appOrigin, { allowLoopbackDev })
  const workerCsp = buildWasmSandboxWorkerCsp()

  return Object.freeze({
    appOrigin,
    sandboxOrigin,
    allowLoopbackDev,
    iframeSandbox: iframePolicy.sandboxAttribute,
    iframeTokens: iframePolicy.tokens,
    documentCsp,
    workerCsp,
  })
}

// ============================================================================
// 2. Strict Document & Worker CSP Builders & Validator
// ============================================================================

export type WasmSandboxCspTarget = 'document' | 'worker'

export interface ValidateWasmSandboxCspOptions {
  readonly target: WasmSandboxCspTarget
  readonly expectedAppOrigin?: string
  readonly allowLoopbackDev?: boolean
}

export interface ValidatedWasmSandboxCsp {
  readonly target: WasmSandboxCspTarget
  readonly headerValue: string
  readonly directives: Readonly<Record<string, readonly string[]>>
  readonly frameAncestorsOrigin: string | null
}

const FORBIDDEN_CSP_TOKENS: ReadonlySet<string> = new Set([
  '\'unsafe-eval\'',
  '\'unsafe-inline\'',
  '\'unsafe-hashes\'',
  '\'strict-dynamic\'',
  '*',
  'http:',
  'https:',
  'data:',
  'ws:',
  'wss:',
  'filesystem:',
  'mediastream:',
  'javascript:',
])

const ALLOWED_DOCUMENT_CSP_DIRECTIVES: ReadonlySet<string> = new Set([
  'default-src',
  'script-src',
  'worker-src',
  'connect-src',
  'img-src',
  'frame-ancestors',
  'base-uri',
  'form-action',
])

const ALLOWED_WORKER_CSP_DIRECTIVES: ReadonlySet<string> = new Set([
  'default-src',
  'script-src',
  'connect-src',
])

/**
 * Builds the minimal strict Document Content-Security-Policy for the dedicated
 * credential-free WASM sandbox iframe document.
 */
export function buildWasmSandboxDocumentCsp(
  appOrigin: string,
  options: WasmSandboxOriginValidationOptions = {},
): string {
  const canonicalAppOrigin = validateWasmSandboxOrigin(appOrigin, 'appOrigin', options)
  const csp = [
    'default-src \'none\'',
    'script-src \'self\' \'wasm-unsafe-eval\'',
    'worker-src \'self\' blob:',
    'connect-src \'none\'',
    'img-src \'none\'',
    `frame-ancestors ${canonicalAppOrigin}`,
    'base-uri \'none\'',
    'form-action \'none\'',
  ].join('; ')

  validateWasmSandboxCsp(csp, {
    target: 'document',
    expectedAppOrigin: canonicalAppOrigin,
    allowLoopbackDev: options.allowLoopbackDev,
  })
  return csp
}

/**
 * Builds the minimal strict Worker Content-Security-Policy for disposable WASM workers.
 */
export function buildWasmSandboxWorkerCsp(): string {
  const csp = [
    'default-src \'none\'',
    'script-src \'self\' \'wasm-unsafe-eval\'',
    'connect-src \'none\'',
  ].join('; ')

  validateWasmSandboxCsp(csp, { target: 'worker' })
  return csp
}

function assertExactDirectiveTokens(
  directives: ReadonlyMap<string, readonly string[]>,
  name: string,
  expected: readonly string[],
): void {
  const actual = directives.get(name)
  if (!actual) {
    throw new LearnInputValidationError(`CSP missing mandatory directive "${name}"`)
  }
  const actualSet = new Set(actual)
  if (actual.length !== actualSet.size) {
    throw new LearnInputValidationError(`CSP directive "${name}" contains duplicate source tokens`)
  }
  if (actual.length !== expected.length || expected.some(token => !actualSet.has(token))) {
    throw new LearnInputValidationError(
      `CSP directive "${name}" must strictly equal "${expected.join(' ')}", got "${actual.join(' ')}"`,
    )
  }
}

/**
 * Parses and validates a WASM sandbox Document or Worker CSP header fail-closed.
 * Rejects duplicate directives, control/header-injection chars, missing `connect-src 'none'`,
 * forbidden `'unsafe-eval'` / `'unsafe-inline'` / `*` / scheme wildcards, unexpected directives,
 * and wildcard or mismatched `frame-ancestors`.
 */
export function validateWasmSandboxCsp(
  cspHeader: unknown,
  options: ValidateWasmSandboxCspOptions,
): ValidatedWasmSandboxCsp {
  if (typeof cspHeader !== 'string') {
    throw new LearnInputValidationError('CSP header value must be a string')
  }
  if (options.target !== 'document' && options.target !== 'worker') {
    throw new LearnInputValidationError('CSP validation target must be "document" or "worker"')
  }
  if (options.allowLoopbackDev !== undefined && typeof options.allowLoopbackDev !== 'boolean') {
    throw new LearnInputValidationError('allowLoopbackDev must be a boolean')
  }
  if (cspHeader.length === 0 || cspHeader.length > WASM_SANDBOX_LIMITS.maxCspHeaderLength) {
    throw new LearnInputValidationError(
      `CSP header length must be between 1 and ${WASM_SANDBOX_LIMITS.maxCspHeaderLength} characters`,
    )
  }
  if (hasUnpairedSurrogate(cspHeader) || PROHIBITED_CONTROL_OR_FORMAT_RE.test(cspHeader)) {
    throw new LearnInputValidationError('CSP header contains prohibited control, CR/LF, format, or surrogate characters')
  }
  if (!/^[\x20-\x7E]+$/.test(cspHeader)) {
    throw new LearnInputValidationError('CSP header must contain printable ASCII characters only (no non-ASCII whitespace or octets)')
  }
  if (cspHeader.includes(',')) {
    throw new LearnInputValidationError('CSP header must represent a single policy (no comma-delimited multi-policy headers)')
  }

  const trimmedHeader = cspHeader.trim()
  const rawSegments = trimmedHeader.endsWith(';')
    ? trimmedHeader.slice(0, -1).split(';')
    : trimmedHeader.split(';')

  const directives = new Map<string, readonly string[]>()
  const allowedDirectiveSet = options.target === 'document'
    ? ALLOWED_DOCUMENT_CSP_DIRECTIVES
    : ALLOWED_WORKER_CSP_DIRECTIVES

  for (const segment of rawSegments) {
    const clean = segment.trim()
    if (clean.length === 0) {
      throw new LearnInputValidationError('CSP header contains an empty directive segment')
    }
    const parts = clean.split(/ +/)
    const rawName = parts[0]!
    const directiveName = rawName.toLowerCase()
    const rawValues = parts.slice(1)

    if (directives.has(directiveName)) {
      throw new LearnInputValidationError(`CSP header contains duplicate directive "${directiveName}"`)
    }
    if (!allowedDirectiveSet.has(directiveName)) {
      throw new LearnInputValidationError(
        `CSP directive "${directiveName}" is not permitted in ${options.target} sandbox policy`,
      )
    }
    if (rawValues.length === 0) {
      throw new LearnInputValidationError(`CSP directive "${directiveName}" must declare explicit source values`)
    }

    const normalizedValues: string[] = []
    for (const token of rawValues) {
      const lowerToken = token.toLowerCase()
      if (FORBIDDEN_CSP_TOKENS.has(lowerToken) || token.includes('*')) {
        throw new LearnInputValidationError(
          `CSP directive "${directiveName}" contains forbidden unsafe or wildcard token "${token}"`,
        )
      }
      if (lowerToken === 'blob:' && !(options.target === 'document' && directiveName === 'worker-src')) {
        throw new LearnInputValidationError(
          `CSP token "blob:" is prohibited in "${directiveName}" (only allowed in document worker-src)`,
        )
      }
      normalizedValues.push(directiveName === 'frame-ancestors' ? token : lowerToken)
    }

    directives.set(directiveName, Object.freeze(normalizedValues))
  }

  assertExactDirectiveTokens(directives, 'default-src', ['\'none\''])
  assertExactDirectiveTokens(directives, 'script-src', ['\'self\'', '\'wasm-unsafe-eval\''])
  assertExactDirectiveTokens(directives, 'connect-src', ['\'none\''])

  let frameAncestorsOrigin: string | null = null

  if (options.target === 'document') {
    assertExactDirectiveTokens(directives, 'worker-src', ['\'self\'', 'blob:'])
    assertExactDirectiveTokens(directives, 'img-src', ['\'none\''])
    assertExactDirectiveTokens(directives, 'base-uri', ['\'none\''])
    assertExactDirectiveTokens(directives, 'form-action', ['\'none\''])

    const frameAncestors = directives.get('frame-ancestors')
    if (!frameAncestors || frameAncestors.length !== 1) {
      throw new LearnInputValidationError(
        'Document CSP directive "frame-ancestors" must specify exact single appOrigin',
      )
    }
    const rawFrameOrigin = frameAncestors[0]!
    if (rawFrameOrigin.startsWith('\'') || rawFrameOrigin.endsWith('\'')) {
      throw new LearnInputValidationError(
        `Document CSP "frame-ancestors" must be an exact origin, not keyword "${rawFrameOrigin}"`,
      )
    }
    frameAncestorsOrigin = validateWasmSandboxOrigin(rawFrameOrigin, 'frame-ancestors', {
      allowLoopbackDev: options.allowLoopbackDev,
    })

    if (options.expectedAppOrigin !== undefined) {
      const expectedCanonical = validateWasmSandboxOrigin(options.expectedAppOrigin, 'expectedAppOrigin', {
        allowLoopbackDev: options.allowLoopbackDev,
      })
      if (frameAncestorsOrigin !== expectedCanonical) {
        throw new LearnInputValidationError(
          `Document CSP frame-ancestors "${frameAncestorsOrigin}" does not match expected appOrigin "${expectedCanonical}"`,
        )
      }
    }
  }

  const record: Record<string, readonly string[]> = {}
  for (const [k, v] of directives.entries()) {
    record[k] = v
  }

  return Object.freeze({
    target: options.target,
    headerValue: trimmedHeader,
    directives: Object.freeze(record),
    frameAncestorsOrigin,
  })
}

// ============================================================================
// 3. Resource Cap Contract, Deterministic UTF-8 Truncation & Worker Lifecycle
// ============================================================================

export const wasmSandboxResourceLimitsSchema = z.object({
  maxCodeInputBytes: safeIntSchema(1, WASM_SANDBOX_LIMITS.maxCodeInputBytes, 'maxCodeInputBytes'),
  timeoutMs: safeIntSchema(WASM_SANDBOX_LIMITS.minTimeoutMs, WASM_SANDBOX_LIMITS.maxTimeoutMs, 'timeoutMs'),
  memoryLimitBytes: safeIntSchema(
    WASM_SANDBOX_LIMITS.minMemoryLimitBytes,
    WASM_SANDBOX_LIMITS.maxMemoryLimitBytes,
    'memoryLimitBytes',
  ),
  maxOutputBytes: safeIntSchema(1, WASM_SANDBOX_LIMITS.maxOutputBytes, 'maxOutputBytes'),
  maxTableRows: safeIntSchema(1, WASM_SANDBOX_LIMITS.maxTableRows, 'maxTableRows'),
  maxTableColumns: safeIntSchema(1, WASM_SANDBOX_LIMITS.maxTableColumns, 'maxTableColumns'),
  maxTableCellChars: safeIntSchema(1, WASM_SANDBOX_LIMITS.maxTableCellChars, 'maxTableCellChars'),
  workerLifetime: z.enum(WASM_SANDBOX_WORKER_LIFETIMES),
  maxFaultsBeforeRecycle: safeIntSchema(
    1,
    WASM_SANDBOX_LIMITS.maxFaultsBeforeWorkerRecycle,
    'maxFaultsBeforeRecycle',
  ),
}).strict()

export type WasmSandboxResourceLimits = z.infer<typeof wasmSandboxResourceLimitsSchema>

export const DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS: WasmSandboxResourceLimits = Object.freeze({
  maxCodeInputBytes: WASM_SANDBOX_LIMITS.maxCodeInputBytes,
  timeoutMs: WASM_SANDBOX_LIMITS.defaultTimeoutMs,
  memoryLimitBytes: WASM_SANDBOX_LIMITS.defaultMemoryLimitBytes,
  maxOutputBytes: WASM_SANDBOX_LIMITS.maxOutputBytes,
  maxTableRows: WASM_SANDBOX_LIMITS.maxTableRows,
  maxTableColumns: WASM_SANDBOX_LIMITS.maxTableColumns,
  maxTableCellChars: WASM_SANDBOX_LIMITS.maxTableCellChars,
  workerLifetime: 'single_run' as const,
  maxFaultsBeforeRecycle: WASM_SANDBOX_LIMITS.maxFaultsBeforeWorkerRecycle,
})

export function validateWasmSandboxResourceLimits(input?: unknown): WasmSandboxResourceLimits {
  if (input === undefined) {
    return { ...DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS }
  }
  if (!isPlainObject(input)) {
    throw new LearnInputValidationError('Resource limits must be a plain object')
  }
  const merged = {
    ...DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
    ...input,
  }
  const parsed = wasmSandboxResourceLimitsSchema.safeParse(merged)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid WASM sandbox resource limits: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  return parsed.data
}

/**
 * Pure worker disposal decision.
 * Enforces `single_run` disposal OR hard worker recycle after `<= 1` run on
 * error, timeout, memory breach, or output truncation.
 */
export function shouldRecycleSandboxWorker(params: {
  readonly workerLifetime: WasmSandboxWorkerLifetime
  readonly outcome: WasmSandboxExecutionStatus | 'execution_fault'
  readonly faultCountInWorker: number
}): boolean {
  if (!Number.isSafeInteger(params.faultCountInWorker) || params.faultCountInWorker < 0) {
    throw new LearnInputValidationError('faultCountInWorker must be a non-negative safe integer')
  }
  if (params.workerLifetime === 'single_run') {
    return true
  }
  if (params.outcome !== 'completed') {
    return true
  }
  return params.faultCountInWorker >= WASM_SANDBOX_LIMITS.maxFaultsBeforeWorkerRecycle
}

export interface TruncatedUtf8Text {
  readonly text: string
  readonly byteLength: number
  readonly truncated: boolean
}

/**
 * Deterministically truncates a string to at most `maxBytes` UTF-8 bytes
 * without ever splitting a multi-byte UTF-8 sequence or UTF-16 surrogate pair.
 */
export function truncateUtf8Safe(rawText: string, maxBytes: number): TruncatedUtf8Text {
  if (typeof rawText !== 'string') {
    throw new LearnInputValidationError('Text to truncate must be a string')
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new LearnInputValidationError('maxBytes must be a non-negative safe integer')
  }

  const sanitized = replaceUnpairedSurrogates(rawText).split('\u0000').join('')
  const originalBytes = utf8ByteLength(sanitized)
  if (originalBytes <= maxBytes) {
    return {
      text: sanitized,
      byteLength: originalBytes,
      truncated: false,
    }
  }
  if (maxBytes === 0) {
    return {
      text: '',
      byteLength: 0,
      truncated: true,
    }
  }

  let usedBytes = 0
  let cutIndex = 0
  for (let i = 0; i < sanitized.length;) {
    const cp = sanitized.codePointAt(i)!
    const charUnits = cp > 0xFFFF ? 2 : 1
    const cpBytes = cp <= 0x7F ? 1 : cp <= 0x7FF ? 2 : cp <= 0xFFFF ? 3 : 4
    if (usedBytes + cpBytes > maxBytes) {
      break
    }
    usedBytes += cpBytes
    cutIndex = i + charUnits
    i = cutIndex
  }

  const truncatedText = sanitized.slice(0, cutIndex)
  const verifiedBytes = utf8ByteLength(truncatedText)
  return {
    text: truncatedText,
    byteLength: verifiedBytes,
    truncated: true,
  }
}

export interface TruncatedSandboxStreams {
  readonly stdout: string
  readonly stderr: string
  readonly stdoutBytes: number
  readonly stderrBytes: number
  readonly totalBytes: number
  readonly truncated: boolean
}

/**
 * Deterministically enforces the combined `stdout + stderr <= maxTotalBytes`
 * ceiling (default `16_384` bytes) with UTF-8 code-point-safe boundaries.
 */
export function truncateSandboxOutputStreams(
  stdout: string,
  stderr: string,
  maxTotalBytes: number = WASM_SANDBOX_LIMITS.maxOutputBytes,
): TruncatedSandboxStreams {
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 || maxTotalBytes > WASM_SANDBOX_LIMITS.maxOutputBytes) {
    throw new LearnInputValidationError(
      `maxTotalBytes must be a safe integer in [1, ${WASM_SANDBOX_LIMITS.maxOutputBytes}]`,
    )
  }

  const truncatedStdout = truncateUtf8Safe(stdout, maxTotalBytes)
  const remainingBytes = truncatedStdout.truncated
    ? 0
    : Math.max(0, maxTotalBytes - truncatedStdout.byteLength)
  const truncatedStderr = truncateUtf8Safe(stderr, remainingBytes)

  return {
    stdout: truncatedStdout.text,
    stderr: truncatedStderr.text,
    stdoutBytes: truncatedStdout.byteLength,
    stderrBytes: truncatedStderr.byteLength,
    totalBytes: truncatedStdout.byteLength + truncatedStderr.byteLength,
    truncated: truncatedStdout.truncated || truncatedStderr.truncated,
  }
}

// ============================================================================
// 4. Structured Tables, Read-Only Seed Fixtures & Learn Standard #20 Guard
// ============================================================================

const tableCellValueSchema = z.union([
  z
    .string()
    .refine(value => !hasUnpairedSurrogate(value), 'Table cell contains unpaired UTF-16 surrogates')
    .refine(value => !hasProhibitedCodeControl(value), 'Table cell contains prohibited control or format characters')
    .refine(
      value => value.length <= WASM_SANDBOX_LIMITS.maxTableCellChars,
      `Table cell exceeds ${WASM_SANDBOX_LIMITS.maxTableCellChars} characters`,
    ),
  z.number().refine(Number.isFinite, 'Table cell number must be finite'),
  z.boolean(),
  z.null(),
])

export type WasmTableCellValue = z.infer<typeof tableCellValueSchema>

export const wasmStructuredTableSchema = z.object({
  name: safeTextSchema(1, 64),
  columns: z
    .array(safeTextSchema(1, 64))
    .min(1, 'Table must declare at least 1 column')
    .max(WASM_SANDBOX_LIMITS.maxTableColumns, `Table cannot exceed ${WASM_SANDBOX_LIMITS.maxTableColumns} columns`),
  rows: z
    .array(z.array(tableCellValueSchema))
    .max(WASM_SANDBOX_LIMITS.maxTableRows, `Table cannot exceed ${WASM_SANDBOX_LIMITS.maxTableRows} rows`),
}).strict().superRefine((table, ctx) => {
  const seenCols = new Set<string>()
  for (let c = 0; c < table.columns.length; c++) {
    const col = table.columns[c]!
    if (seenCols.has(col)) {
      ctx.addIssue({
        code: 'custom',
        path: ['columns', c],
        message: `Duplicate table column "${col}"`,
      })
    }
    seenCols.add(col)
  }
  for (let r = 0; r < table.rows.length; r++) {
    if (table.rows[r]!.length !== table.columns.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows', r],
        message: `Row ${r} has ${table.rows[r]!.length} cells but table defines ${table.columns.length} columns`,
      })
    }
  }
})

export type WasmStructuredTable = z.infer<typeof wasmStructuredTableSchema>

export const wasmSeedFixtureFileSchema = z.object({
  filename: z
    .string()
    .regex(SAFE_FILENAME_RE, 'Seed fixture filename must be a simple relative filename without path separators')
    .refine(name => !name.includes('..'), 'Seed fixture filename must not contain parent traversal segments'),
  content: z
    .string()
    .refine(isSafeExecutableCodeText, 'Seed fixture file content contains prohibited control/format characters or surrogates')
    .refine(
      value => utf8ByteLength(value) <= WASM_SANDBOX_LIMITS.maxSeedFixtureFileBytes,
      `Seed fixture file exceeds ${WASM_SANDBOX_LIMITS.maxSeedFixtureFileBytes} UTF-8 bytes`,
    ),
}).strict()

export type WasmSeedFixtureFile = z.infer<typeof wasmSeedFixtureFileSchema>

export const wasmSeedFixtureSchema = z.object({
  readOnly: z.literal(true),
  tables: z
    .array(wasmStructuredTableSchema)
    .max(WASM_SANDBOX_LIMITS.maxSeedFixtureTables, `Seed fixture cannot exceed ${WASM_SANDBOX_LIMITS.maxSeedFixtureTables} tables`)
    .optional(),
  files: z
    .array(wasmSeedFixtureFileSchema)
    .max(WASM_SANDBOX_LIMITS.maxSeedFixtureFiles, `Seed fixture cannot exceed ${WASM_SANDBOX_LIMITS.maxSeedFixtureFiles} files`)
    .optional(),
}).strict().superRefine((fixture, ctx) => {
  const tableCount = fixture.tables?.length ?? 0
  const fileCount = fixture.files?.length ?? 0
  if (tableCount === 0 && fileCount === 0) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: 'Seed fixture must provide at least one read-only table or file',
    })
  }
  if (fixture.tables) {
    const seenTables = new Set<string>()
    for (let i = 0; i < fixture.tables.length; i++) {
      const name = fixture.tables[i]!.name
      if (seenTables.has(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['tables', i, 'name'],
          message: `Duplicate seed fixture table name "${name}"`,
        })
      }
      seenTables.add(name)
    }
  }
  if (fixture.files) {
    const seenFiles = new Set<string>()
    for (let i = 0; i < fixture.files.length; i++) {
      const filename = fixture.files[i]!.filename
      if (seenFiles.has(filename)) {
        ctx.addIssue({
          code: 'custom',
          path: ['files', i, 'filename'],
          message: `Duplicate seed fixture filename "${filename}"`,
        })
      }
      seenFiles.add(filename)
    }
  }
  const serializedBytes = utf8ByteLength(JSON.stringify(fixture))
  if (serializedBytes > WASM_SANDBOX_LIMITS.maxSeedFixtureBytes) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `Seed fixture serialized size (${serializedBytes} bytes) exceeds max ${WASM_SANDBOX_LIMITS.maxSeedFixtureBytes} bytes`,
    })
  }
})

export type WasmSeedFixture = z.infer<typeof wasmSeedFixtureSchema>

// Detects structured code literals like `{ criteria: ["..."] }`, `weights: [100]`,
// or `tolerances: 0.05` inside starter code / seed fixtures while allowing benign
// educational comments like `Filter rows by criteria: age > 20`.
const CODE_LITERAL_AMBIGUOUS_KEY_RE = /\b(criteria|weights|tolerances)\s*:\s*(?:\[|\{|["'`]|-?\d+(?:\.\d+)?\b|true\b|false\b)/giu

function collectStringsForCombinedScan(
  value: unknown,
  out: string[],
  ancestors: WeakSet<object>,
  depth: number,
  maxDepth: number,
): void {
  if (value === null || value === undefined || depth > maxDepth) return
  if (typeof value === 'string') {
    if (value.length > 0) out.push(value)
    return
  }
  if (typeof value !== 'object') return
  if (ancestors.has(value)) return
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (const item of value) {
        collectStringsForCombinedScan(item, out, ancestors, depth + 1, maxDepth)
      }
      return
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStringsForCombinedScan(entry, out, ancestors, depth + 1, maxDepth)
    }
  }
  finally {
    ancestors.delete(value)
  }
}

/**
 * Validates any WASM lab template, starter code, seed fixture, or prompt payload
 * against Learn Standard `#20` disclosure invariants:
 * 1. Reuses `detectMicroLabForbiddenDisclosureKeys` from `shared/learn-m4-microlabs.ts`
 *    (covering forbidden keys, quoted/escaped/equals assignments, embedded JSON, prose,
 *    zero-width obfuscation, cycles, and depth limits).
 * 2. Flags structured code literals (`criteria: [...]`, `weights: {...}`, `tolerances: 0.05`)
 *    without blocking benign prose (`criteria: age > 20`).
 * 3. Scans combined concatenated payload text across all fields (`G-03`) to prevent
 *    split-across-field disclosures.
 */
export function validateWasmSandboxStandard20(
  payload: unknown,
  options: { readonly maxDepth?: number } = {},
): readonly MicroLabDisclosureViolation[] {
  const maxDepth = options.maxDepth ?? 24
  const violations: MicroLabDisclosureViolation[] = [
    ...detectMicroLabForbiddenDisclosureKeys(payload, { maxDepth }),
  ]

  const strings: string[] = []
  collectStringsForCombinedScan(payload, strings, new WeakSet<object>(), 0, maxDepth)

  for (let i = 0; i < strings.length; i++) {
    const sanitized = strings[i]!.replace(/\p{Cf}/gu, '')
    CODE_LITERAL_AMBIGUOUS_KEY_RE.lastIndex = 0
    let match: RegExpExecArray | null = CODE_LITERAL_AMBIGUOUS_KEY_RE.exec(sanitized)
    while (match !== null) {
      const matchedKey = match[1]!
      violations.push({
        path: `$<string:${i}>`,
        kind: 'forbidden_embedded_key',
        key: matchedKey,
        detail: `Forbidden Learn #20 structured code literal "${matchedKey}:" detected`,
      })
      match = CODE_LITERAL_AMBIGUOUS_KEY_RE.exec(sanitized)
    }
  }

  if (strings.length > 1) {
    const joinedWithSpace = strings.join(' ')
    const joinedViolations = detectMicroLabForbiddenDisclosureKeys(joinedWithSpace, { maxDepth: 4 })
    for (const v of joinedViolations) {
      const alreadyReported = violations.some(
        existing => existing.kind === v.kind && existing.key === v.key,
      )
      if (!alreadyReported) {
        violations.push({
          ...v,
          path: '$<combined>',
        })
      }
    }

    const sanitizedJoined = joinedWithSpace.replace(/\p{Cf}/gu, '')
    CODE_LITERAL_AMBIGUOUS_KEY_RE.lastIndex = 0
    let combinedMatch: RegExpExecArray | null = CODE_LITERAL_AMBIGUOUS_KEY_RE.exec(sanitizedJoined)
    while (combinedMatch !== null) {
      const matchedKey = combinedMatch[1]!
      const alreadyReported = violations.some(
        existing => existing.kind === 'forbidden_embedded_key' && existing.key === matchedKey,
      )
      if (!alreadyReported) {
        violations.push({
          path: '$<combined>',
          kind: 'forbidden_embedded_key',
          key: matchedKey,
          detail: `Forbidden Learn #20 structured code literal "${matchedKey}:" detected across combined fields`,
        })
      }
      combinedMatch = CODE_LITERAL_AMBIGUOUS_KEY_RE.exec(sanitizedJoined)
    }
  }

  return violations
}

export function assertWasmSandboxStandard20Clean(
  payload: unknown,
  label = 'WASM sandbox payload',
): void {
  const violations = validateWasmSandboxStandard20(payload)
  if (violations.length > 0) {
    const first = violations[0]!
    throw new LearnInputValidationError(
      `${label} failed Learn Standard #20 structural isolation at ${first.path}: ${first.detail}`,
    )
  }
}

// ============================================================================
// 5. Strict `postMessage` Typed Envelope Schemas & Pre-Parse Verifier
// ============================================================================

export const hostInitSessionMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('host_to_sandbox'),
  type: z.literal('init_session'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  runtime: z.enum(WASM_SANDBOX_RUNTIMES),
  resourceLimits: wasmSandboxResourceLimitsSchema,
}).strict()

export const hostExecuteCodeMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('host_to_sandbox'),
  type: z.literal('execute_code'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  code: executableCodeSchema,
  seedFixture: wasmSeedFixtureSchema.optional(),
}).strict()

export const hostTerminateRunMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('host_to_sandbox'),
  type: z.literal('terminate_run'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  reason: z.enum(WASM_SANDBOX_TERMINATE_REASONS).optional(),
}).strict()

export const hostToSandboxMessageSchema = z.discriminatedUnion('type', [
  hostInitSessionMessageSchema,
  hostExecuteCodeMessageSchema,
  hostTerminateRunMessageSchema,
])

export type HostInitSessionMessage = z.infer<typeof hostInitSessionMessageSchema>
export type HostExecuteCodeMessage = z.infer<typeof hostExecuteCodeMessageSchema>
export type HostTerminateRunMessage = z.infer<typeof hostTerminateRunMessageSchema>
export type HostToSandboxMessage = z.infer<typeof hostToSandboxMessageSchema>

export const sandboxReadyMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('sandbox_to_host'),
  type: z.literal('sandbox_ready'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  runtime: z.enum(WASM_SANDBOX_RUNTIMES),
}).strict()

export const sandboxExecutionResultMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('sandbox_to_host'),
  type: z.literal('execution_result'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  status: z.enum(WASM_SANDBOX_EXECUTION_STATUSES),
  stdout: sandboxOutputTextSchema,
  stderr: sandboxOutputTextSchema,
  truncated: z.boolean(),
  tables: z
    .array(wasmStructuredTableSchema)
    .max(WASM_SANDBOX_LIMITS.maxTableCount, `Result cannot exceed ${WASM_SANDBOX_LIMITS.maxTableCount} tables`),
  elapsedMs: safeIntSchema(0, WASM_SANDBOX_LIMITS.maxTimeoutMs, 'elapsedMs'),
  awardsMastery: z.literal(false),
  graded: z.literal(false),
  provenanceTier: z.literal('T2'),
}).strict().superRefine((msg, ctx) => {
  const combinedBytes = utf8ByteLength(msg.stdout) + utf8ByteLength(msg.stderr)
  if (combinedBytes > WASM_SANDBOX_LIMITS.maxOutputBytes) {
    ctx.addIssue({
      code: 'custom',
      path: ['stdout'],
      message: `Combined stdout + stderr (${combinedBytes} bytes) exceeds max ${WASM_SANDBOX_LIMITS.maxOutputBytes} bytes`,
    })
  }
  if (msg.status === 'output_truncated' && !msg.truncated) {
    ctx.addIssue({
      code: 'custom',
      path: ['truncated'],
      message: 'status "output_truncated" requires truncated: true',
    })
  }
})

export const sandboxExecutionFaultMessageSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  direction: z.literal('sandbox_to_host'),
  type: z.literal('execution_fault'),
  runId: runIdSchema,
  channelToken: channelTokenSchema,
  faultCode: z.enum(WASM_SANDBOX_FAULT_CODES),
  message: safeTextSchema(1, 240),
  workerRecycled: z.boolean(),
  awardsMastery: z.literal(false),
  graded: z.literal(false),
  provenanceTier: z.literal('T2'),
}).strict()

export const sandboxToHostMessageSchema = z.discriminatedUnion('type', [
  sandboxReadyMessageSchema,
  sandboxExecutionResultMessageSchema,
  sandboxExecutionFaultMessageSchema,
])

export type SandboxReadyMessage = z.infer<typeof sandboxReadyMessageSchema>
export type SandboxExecutionResultMessage = z.infer<typeof sandboxExecutionResultMessageSchema>
export type SandboxExecutionFaultMessage = z.infer<typeof sandboxExecutionFaultMessageSchema>
export type SandboxToHostMessage = z.infer<typeof sandboxToHostMessageSchema>

export type WasmSandboxEnvelope = HostToSandboxMessage | SandboxToHostMessage

function trimExecutionResultStreamToFit(
  working: SandboxExecutionResultMessage,
  field: 'stderr' | 'stdout',
  maxEnvelopeBytes: number,
): void {
  if (utf8ByteLength(JSON.stringify(working)) <= maxEnvelopeBytes) return
  const original = working[field]
  if (original.length === 0) return

  working[field] = ''
  if (utf8ByteLength(JSON.stringify(working)) > maxEnvelopeBytes) {
    return
  }

  let low = 0
  let high = utf8ByteLength(original) - 1
  let bestText = ''
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidateText = truncateUtf8Safe(original, mid).text
    working[field] = candidateText
    if (utf8ByteLength(JSON.stringify(working)) <= maxEnvelopeBytes) {
      bestText = candidateText
      low = mid + 1
    }
    else {
      high = mid - 1
    }
  }
  working[field] = bestText
}

/**
 * Pure builder for ungraded `execution_result` messages.
 * - Deterministically truncates `stdout + stderr <= maxOutputBytes` UTF-8 safely.
 * - Deterministically enforces total serialized envelope UTF-8 size `<= maxEnvelopeBytes`
 *   (default `WASM_SANDBOX_LIMITS.maxEnvelopeBytes = 65_536`) so every built result passes
 *   `verifySandboxMessageEnvelope`: trims trailing rows from the last non-empty table via
 *   binary search, drops empty trailing tables if still over budget, and trims `stderr`/`stdout`
 *   if JSON escaping or tight budgets still push total size over the ceiling.
 * - Sets `truncated: true` whenever any stream OR table row/table was trimmed, promotes
 *   `'completed'` -> `'output_truncated'` when trimmed (preserving `'runtime_error'`, `'timeout'`,
 *   and `'memory_limit_exceeded'`), and enforces `graded: false`, `awardsMastery: false`,
 *   `provenanceTier: 'T2'`.
 */
export function buildSafeWasmExecutionResult(input: {
  readonly runId: string
  readonly channelToken: string
  readonly status: WasmSandboxExecutionStatus
  readonly stdout: string
  readonly stderr: string
  readonly tables?: readonly WasmStructuredTable[]
  readonly elapsedMs: number
  readonly maxOutputBytes?: number
  readonly maxEnvelopeBytes?: number
}): SandboxExecutionResultMessage {
  const effectiveMaxEnvelopeBytes = input.maxEnvelopeBytes ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  if (
    !Number.isSafeInteger(effectiveMaxEnvelopeBytes)
    || effectiveMaxEnvelopeBytes < WASM_SANDBOX_LIMITS.minEnvelopeBytesCap
    || effectiveMaxEnvelopeBytes > WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  ) {
    throw new LearnInputValidationError(
      `maxEnvelopeBytes must be a safe integer in [${WASM_SANDBOX_LIMITS.minEnvelopeBytesCap}, ${WASM_SANDBOX_LIMITS.maxEnvelopeBytes}]`,
    )
  }

  const streams = truncateSandboxOutputStreams(
    input.stdout,
    input.stderr,
    input.maxOutputBytes ?? WASM_SANDBOX_LIMITS.maxOutputBytes,
  )
  const effectiveStatus: WasmSandboxExecutionStatus = streams.truncated && input.status === 'completed'
    ? 'output_truncated'
    : input.status

  const candidate = {
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    direction: 'sandbox_to_host' as const,
    type: 'execution_result' as const,
    runId: input.runId,
    channelToken: input.channelToken,
    status: effectiveStatus,
    stdout: streams.stdout,
    stderr: streams.stderr,
    truncated: streams.truncated || effectiveStatus === 'output_truncated',
    tables: input.tables ? structuredClone(input.tables) : [],
    elapsedMs: input.elapsedMs,
    awardsMastery: false as const,
    graded: false as const,
    provenanceTier: 'T2' as const,
  }

  const parsed = sandboxExecutionResultMessageSchema.safeParse(candidate)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid WASM execution_result message: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }

  const working: SandboxExecutionResultMessage = parsed.data
  if (utf8ByteLength(JSON.stringify(working)) <= effectiveMaxEnvelopeBytes) {
    return working
  }

  // Account for `"status":"output_truncated"` and `"truncated":true` BEFORE measuring the
  // trimming budget so promoting status never pushes the final payload back over the cap.
  working.truncated = true
  if (working.status === 'completed') {
    working.status = 'output_truncated'
  }

  // 1. Deterministically trim rows from the last non-empty table via O(log N) binary search,
  // dropping trailing tables if even their empty header exceeds the envelope cap.
  while (working.tables.length > 0 && utf8ByteLength(JSON.stringify(working)) > effectiveMaxEnvelopeBytes) {
    const lastTable = working.tables[working.tables.length - 1]!
    if (lastTable.rows.length === 0) {
      working.tables.pop()
      continue
    }

    const originalRows = lastTable.rows
    lastTable.rows = []
    if (utf8ByteLength(JSON.stringify(working)) > effectiveMaxEnvelopeBytes) {
      working.tables.pop()
      continue
    }

    let low = 0
    let high = originalRows.length - 1
    let bestRows = 0
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      lastTable.rows = originalRows.slice(0, mid)
      if (utf8ByteLength(JSON.stringify(working)) <= effectiveMaxEnvelopeBytes) {
        bestRows = mid
        low = mid + 1
      }
      else {
        high = mid - 1
      }
    }
    lastTable.rows = originalRows.slice(0, bestRows)
  }

  // 2. If tables are exhausted and serialized stdout/stderr (e.g. heavy JSON escaping) still
  // exceed maxEnvelopeBytes, deterministically trim stderr then stdout within budget.
  if (utf8ByteLength(JSON.stringify(working)) > effectiveMaxEnvelopeBytes) {
    trimExecutionResultStreamToFit(working, 'stderr', effectiveMaxEnvelopeBytes)
    trimExecutionResultStreamToFit(working, 'stdout', effectiveMaxEnvelopeBytes)
  }

  const finalParsed = sandboxExecutionResultMessageSchema.safeParse(working)
  if (!finalParsed.success) {
    const issue = finalParsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid truncated WASM execution_result message: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }

  const finalBytes = utf8ByteLength(JSON.stringify(finalParsed.data))
  if (finalBytes > effectiveMaxEnvelopeBytes) {
    throw new LearnInputValidationError(
      `WASM execution_result envelope (${finalBytes} bytes) exceeds maxEnvelopeBytes (${effectiveMaxEnvelopeBytes} bytes) after deterministic truncation`,
    )
  }

  return finalParsed.data
}

/**
 * Pre-parse security scan executed BEFORE Zod parsing or `JSON.stringify`:
 * - Rejects non-plain objects, getters/accessors, symbols, cycles, excessive depth,
 *   and excessive node counts.
 * - Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`) at any depth.
 * - Enforces an incremental byte budget so oversized payloads abort immediately.
 */
function assertRawEnvelopePreParseSafe(
  payload: unknown,
  maxPayloadBytes: number,
): Record<string, unknown> {
  if (!isPlainObject(payload)) {
    throw new LearnInputValidationError('Sandbox message payload must be a plain object')
  }

  let estimatedBytes = 0
  let visitedNodes = 0
  const activeAncestors = new WeakSet<object>()

  function chargeBytes(bytes: number): void {
    estimatedBytes += bytes
    if (estimatedBytes > maxPayloadBytes) {
      throw new LearnInputValidationError(
        `Sandbox message payload exceeds max pre-parse byte cap (${maxPayloadBytes} bytes)`,
      )
    }
  }

  function walk(node: unknown, path: string, depth: number): void {
    visitedNodes += 1
    if (visitedNodes > WASM_SANDBOX_LIMITS.maxEnvelopeWalkNodes) {
      throw new LearnInputValidationError(
        `Sandbox message payload exceeded max node count (${WASM_SANDBOX_LIMITS.maxEnvelopeWalkNodes})`,
      )
    }
    if (depth > WASM_SANDBOX_LIMITS.maxEnvelopeDepth) {
      throw new LearnInputValidationError(
        `Sandbox message payload exceeded max nesting depth (${WASM_SANDBOX_LIMITS.maxEnvelopeDepth}) at ${path}`,
      )
    }

    if (node === null) {
      chargeBytes(4)
      return
    }
    if (node === undefined) {
      return
    }
    if (typeof node === 'boolean') {
      chargeBytes(node ? 4 : 5)
      return
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        throw new LearnInputValidationError(`Non-finite number rejected at ${path}`)
      }
      chargeBytes(String(node).length)
      return
    }
    if (typeof node === 'string') {
      // Fast upper-bound short-circuit before encoding multi-megabyte strings.
      if (node.length > maxPayloadBytes) {
        throw new LearnInputValidationError(
          `Sandbox message string at ${path} exceeds max pre-parse byte cap (${maxPayloadBytes} bytes)`,
        )
      }
      chargeBytes(utf8ByteLength(node) + 2)
      return
    }
    if (typeof node !== 'object') {
      throw new LearnInputValidationError(`Unsupported value type "${typeof node}" rejected at ${path}`)
    }

    if (activeAncestors.has(node)) {
      throw new LearnInputValidationError(`Circular reference rejected at ${path}`)
    }

    const isArr = Array.isArray(node)
    if (!isArr && !isPlainObject(node)) {
      throw new LearnInputValidationError(`Non-plain object prototype rejected at ${path}`)
    }

    if (Object.getOwnPropertySymbols(node).length > 0) {
      throw new LearnInputValidationError(`Symbol property rejected at ${path}`)
    }

    activeAncestors.add(node)
    try {
      if (isArr) {
        if (node.length > WASM_SANDBOX_LIMITS.maxEnvelopeWalkNodes) {
          throw new LearnInputValidationError(
            `Sandbox message array length (${node.length}) exceeds max node count (${WASM_SANDBOX_LIMITS.maxEnvelopeWalkNodes}) at ${path}`,
          )
        }
        chargeBytes(2)
        // Check own property names on arrays too to catch poisoned array properties.
        for (const prop of Object.getOwnPropertyNames(node)) {
          if (PROTOTYPE_POLLUTION_KEYS.has(prop)) {
            throw new LearnInputValidationError(
              `Prototype-pollution key "${prop}" rejected before parsing at ${path}`,
            )
          }
          if (prop !== 'length') {
            const desc = Object.getOwnPropertyDescriptor(node, prop)
            if (desc && (desc.get !== undefined || desc.set !== undefined)) {
              throw new LearnInputValidationError(`Accessor property "${prop}" rejected at ${path}`)
            }
          }
        }
        for (let i = 0; i < node.length; i++) {
          if (i > 0) chargeBytes(1)
          walk(node[i], `${path}[${i}]`, depth + 1)
        }
        return
      }

      chargeBytes(2)
      const ownKeys = Object.getOwnPropertyNames(node)
      for (let i = 0; i < ownKeys.length; i++) {
        const key = ownKeys[i]!
        if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
          throw new LearnInputValidationError(
            `Prototype-pollution key "${key}" rejected before parsing at ${path}`,
          )
        }
        const desc = Object.getOwnPropertyDescriptor(node, key)
        if (!desc || desc.get !== undefined || desc.set !== undefined) {
          throw new LearnInputValidationError(`Accessor property "${key}" rejected before parsing at ${path}`)
        }
        if (i > 0) chargeBytes(1)
        chargeBytes(utf8ByteLength(key) + 3)
        walk(desc.value, `${path}.${key}`, depth + 1)
      }
    }
    finally {
      activeAncestors.delete(node)
    }
  }

  walk(payload, '$', 0)

  const exactSerializedBytes = utf8ByteLength(JSON.stringify(payload))
  if (exactSerializedBytes > maxPayloadBytes) {
    throw new LearnInputValidationError(
      `Sandbox message serialized payload (${exactSerializedBytes} bytes) exceeds max cap (${maxPayloadBytes} bytes)`,
    )
  }

  return payload
}

interface VerifySandboxMessageEnvelopeBaseInput {
  readonly eventOrigin: string
  readonly expectedRunId: string
  readonly expectedChannelToken: string
  readonly payload: unknown
  readonly maxPayloadBytes?: number
  readonly allowLoopbackDev?: boolean
  readonly resourceLimits?: WasmSandboxResourceLimits
}

/**
 * Host receiving a message from `<iframe sandbox="allow-scripts">` over `window.parent.postMessage`.
 * Per WHATWG HTML, an opaque-origin sandboxed iframe ALWAYS emits `MessageEvent.origin === 'null'`,
 * so the host MUST verify `event.source === iframe.contentWindow` (`sourceMatched: true`) alongside
 * exact `runId` and constant-time `channelToken`.
 */
export interface VerifySandboxToHostOpaquePostMessageInput extends VerifySandboxMessageEnvelopeBaseInput {
  readonly direction?: 'sandbox_to_host'
  readonly transport?: 'opaque_iframe_post_message'
  readonly sourceMatched: boolean
}

/**
 * Host receiving a message from the sandboxed iframe over a transferred `MessageChannel` `MessagePort`.
 * Per WHATWG HTML, `MessagePort` `MessageEvent.origin` is always `""` (empty string), bound
 * exclusively to the dedicated port + exact `runId` + constant-time `channelToken`.
 */
export interface VerifySandboxToHostMessagePortInput extends VerifySandboxMessageEnvelopeBaseInput {
  readonly direction?: 'sandbox_to_host'
  readonly transport: 'message_port'
}

/**
 * Sandboxed iframe receiving a message from the host over `iframe.contentWindow.postMessage(..., '*')`.
 * Inside the iframe, `MessageEvent.origin` is ALWAYS the host's exact canonical `expectedAppOrigin`
 * (never `'null'` and never a third-party origin).
 */
export interface VerifyHostToSandboxOpaquePostMessageInput extends VerifySandboxMessageEnvelopeBaseInput {
  readonly direction: 'host_to_sandbox'
  readonly transport?: 'opaque_iframe_post_message'
  readonly expectedAppOrigin: string
}

/**
 * Sandboxed iframe receiving a message from the host over a transferred `MessageChannel` `MessagePort`.
 * Per WHATWG HTML, `MessagePort` `MessageEvent.origin` is always `""` (empty string).
 */
export interface VerifyHostToSandboxMessagePortInput extends VerifySandboxMessageEnvelopeBaseInput {
  readonly direction: 'host_to_sandbox'
  readonly transport: 'message_port'
}

export type VerifySandboxToHostEnvelopeInput =
  | VerifySandboxToHostOpaquePostMessageInput
  | VerifySandboxToHostMessagePortInput

export type VerifyHostToSandboxEnvelopeInput =
  | VerifyHostToSandboxOpaquePostMessageInput
  | VerifyHostToSandboxMessagePortInput

export type VerifySandboxMessageEnvelopeInput =
  | VerifySandboxToHostEnvelopeInput
  | VerifyHostToSandboxEnvelopeInput

const VERIFY_ENVELOPE_BASE_KEYS: ReadonlySet<string> = new Set([
  'eventOrigin',
  'expectedRunId',
  'expectedChannelToken',
  'payload',
  'direction',
  'transport',
  'maxPayloadBytes',
  'allowLoopbackDev',
  'resourceLimits',
])

/**
 * Verifies a `postMessage` or `MessagePort` envelope between the host app and the
 * `<iframe sandbox="allow-scripts">` WASM execution frame, fail-closed:
 *
 * - `direction: 'sandbox_to_host'`, `transport: 'opaque_iframe_post_message'` (default):
 *   requires exact opaque `eventOrigin === 'null'` AND `sourceMatched === true`
 *   (proving host checked `event.source === iframe.contentWindow`).
 * - `direction: 'sandbox_to_host'`, `transport: 'message_port'`:
 *   requires `eventOrigin === ''` (standard `MessagePort` `MessageEvent.origin`).
 * - `direction: 'host_to_sandbox'`, `transport: 'opaque_iframe_post_message'` (default):
 *   validates canonical `expectedAppOrigin` (never `'null'`) and requires
 *   `eventOrigin === expectedAppOrigin` (rejects `'null'` and third-party origins).
 * - `direction: 'host_to_sandbox'`, `transport: 'message_port'`:
 *   requires `eventOrigin === ''` (standard `MessagePort` `MessageEvent.origin`).
 * - Always runs pre-parse prototype-pollution / accessor / depth / byte-cap checks,
 *   constant-time `runId` & `channelToken` verification, and strict Zod schema parsing.
 */
export function verifySandboxMessageEnvelope(
  input: VerifyHostToSandboxEnvelopeInput,
): HostToSandboxMessage
export function verifySandboxMessageEnvelope(
  input: VerifySandboxToHostEnvelopeInput,
): SandboxToHostMessage
export function verifySandboxMessageEnvelope(
  input: VerifySandboxMessageEnvelopeInput,
): WasmSandboxEnvelope {
  if (!isPlainObject(input)) {
    throw new LearnInputValidationError('verifySandboxMessageEnvelope input must be a plain object')
  }

  const direction = input.direction ?? 'sandbox_to_host'
  if (direction !== 'sandbox_to_host' && direction !== 'host_to_sandbox') {
    throw new LearnInputValidationError('Envelope direction must be "sandbox_to_host" or "host_to_sandbox"')
  }

  const transport: WasmSandboxMessageTransport = input.transport ?? 'opaque_iframe_post_message'
  if (transport !== 'opaque_iframe_post_message' && transport !== 'message_port') {
    throw new LearnInputValidationError(
      'Envelope transport must be "opaque_iframe_post_message" or "message_port"',
    )
  }

  for (const key of Object.keys(input)) {
    if (VERIFY_ENVELOPE_BASE_KEYS.has(key)) continue
    if (direction === 'sandbox_to_host' && transport === 'opaque_iframe_post_message' && key === 'sourceMatched') {
      continue
    }
    if (direction === 'host_to_sandbox' && transport === 'opaque_iframe_post_message' && key === 'expectedAppOrigin') {
      continue
    }
    throw new LearnInputValidationError(
      `Unsupported verifySandboxMessageEnvelope option "${key}" for ${direction} over ${transport}`,
    )
  }

  const maxPayloadBytes = input.maxPayloadBytes ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  if (
    !Number.isSafeInteger(maxPayloadBytes)
    || maxPayloadBytes < WASM_SANDBOX_LIMITS.minEnvelopeBytesCap
    || maxPayloadBytes > WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  ) {
    throw new LearnInputValidationError(
      `maxPayloadBytes must be a safe integer in [${WASM_SANDBOX_LIMITS.minEnvelopeBytesCap}, ${WASM_SANDBOX_LIMITS.maxEnvelopeBytes}]`,
    )
  }

  if (typeof input.eventOrigin !== 'string') {
    throw new LearnInputValidationError('Rejected sandbox message with non-string eventOrigin')
  }

  // 1. Transport-aware WHATWG HTML origin & source verification.
  if (transport === 'message_port') {
    if (input.eventOrigin !== '') {
      throw new LearnInputValidationError(
        `Rejected message_port envelope: MessagePort eventOrigin must be "", received "${input.eventOrigin}"`,
      )
    }
  }
  else if (direction === 'sandbox_to_host') {
    // Under <iframe sandbox="allow-scripts"> (without allow-same-origin), WHATWG HTML always
    // delivers MessageEvent.origin === "null"; authenticity requires event.source === iframe.contentWindow
    // (sourceMatched: true) plus runId + constant-time channelToken below.
    if (input.eventOrigin !== 'null') {
      throw new LearnInputValidationError(
        `Rejected sandbox_to_host opaque postMessage: expected eventOrigin "null", received "${input.eventOrigin}"`,
      )
    }
    const sourceMatched = (input as { sourceMatched?: unknown }).sourceMatched
    if (sourceMatched !== true) {
      throw new LearnInputValidationError(
        'Rejected sandbox_to_host opaque postMessage: host must verify event.source === iframe.contentWindow (sourceMatched: true)',
      )
    }
  }
  else {
    // Inside the sandboxed iframe, host_to_sandbox messages delivered over postMessage MUST
    // arrive with the host's exact canonical expectedAppOrigin (never "null" or third-party).
    const rawExpectedAppOrigin = (input as { expectedAppOrigin?: unknown }).expectedAppOrigin
    const validatedExpectedAppOrigin = validateWasmSandboxOrigin(
      rawExpectedAppOrigin,
      'expectedAppOrigin',
      { allowLoopbackDev: input.allowLoopbackDev },
    )
    if (input.eventOrigin.toLowerCase() === 'null') {
      throw new LearnInputValidationError('Rejected host_to_sandbox postMessage from opaque "null" origin')
    }
    if (input.eventOrigin !== validatedExpectedAppOrigin) {
      throw new LearnInputValidationError(
        `Rejected host_to_sandbox postMessage origin mismatch: received "${input.eventOrigin}", expected "${validatedExpectedAppOrigin}"`,
      )
    }
  }

  // 2. Validate expected session binding identifiers.
  if (!runIdSchema.safeParse(input.expectedRunId).success) {
    throw new LearnInputValidationError('expectedRunId is invalid')
  }
  if (!channelTokenSchema.safeParse(input.expectedChannelToken).success) {
    throw new LearnInputValidationError('expectedChannelToken is invalid')
  }

  // 3. Pre-parse payload safety checks (prototype-pollution keys, accessors, depth, byte cap).
  const safeRawPayload = assertRawEnvelopePreParseSafe(input.payload, maxPayloadBytes)

  // 4. Constant-time pre-parse runId & channelToken binding verification.
  const rawRunId = safeRawPayload.runId
  const rawChannelToken = safeRawPayload.channelToken
  if (typeof rawRunId !== 'string' || typeof rawChannelToken !== 'string') {
    throw new LearnInputValidationError('Sandbox message missing string runId or channelToken')
  }
  const runIdMatches = timingSafeEqualWasmTokens(rawRunId, input.expectedRunId)
  const tokenMatches = timingSafeEqualWasmTokens(rawChannelToken, input.expectedChannelToken)
  if (!runIdMatches || !tokenMatches) {
    throw new LearnInputValidationError('Sandbox message failed runId or channelToken binding verification')
  }

  const activeLimits = input.resourceLimits !== undefined
    ? validateWasmSandboxResourceLimits(input.resourceLimits)
    : null

  // 5. Strict Zod discriminated union parse.
  if (direction === 'host_to_sandbox') {
    const parsed = hostToSandboxMessageSchema.safeParse(safeRawPayload)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
      throw new LearnInputValidationError(
        `Invalid host_to_sandbox envelope: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
      )
    }
    if (parsed.data.type === 'execute_code') {
      if (activeLimits && utf8ByteLength(parsed.data.code) > activeLimits.maxCodeInputBytes) {
        throw new LearnInputValidationError(
          `execute_code payload exceeds session maxCodeInputBytes (${activeLimits.maxCodeInputBytes} bytes)`,
        )
      }
      if (parsed.data.seedFixture !== undefined) {
        assertWasmSandboxStandard20Clean(parsed.data.seedFixture, 'execute_code seedFixture')
      }
    }
    return parsed.data
  }

  const parsed = sandboxToHostMessageSchema.safeParse(safeRawPayload)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid sandbox_to_host envelope: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  if (parsed.data.type === 'execution_result' && activeLimits) {
    if (parsed.data.elapsedMs > activeLimits.timeoutMs) {
      throw new LearnInputValidationError(
        `execution_result elapsedMs (${parsed.data.elapsedMs}) exceeds session timeoutMs (${activeLimits.timeoutMs})`,
      )
    }
    const outputBytes = utf8ByteLength(parsed.data.stdout) + utf8ByteLength(parsed.data.stderr)
    if (outputBytes > activeLimits.maxOutputBytes) {
      throw new LearnInputValidationError(
        `execution_result stdout+stderr (${outputBytes} bytes) exceeds session maxOutputBytes (${activeLimits.maxOutputBytes} bytes)`,
      )
    }
    for (const table of parsed.data.tables) {
      if (table.columns.length > activeLimits.maxTableColumns) {
        throw new LearnInputValidationError(
          `execution_result table "${table.name}" columns (${table.columns.length}) exceed session maxTableColumns (${activeLimits.maxTableColumns})`,
        )
      }
      if (table.rows.length > activeLimits.maxTableRows) {
        throw new LearnInputValidationError(
          `execution_result table "${table.name}" rows (${table.rows.length}) exceed session maxTableRows (${activeLimits.maxTableRows})`,
        )
      }
      for (const row of table.rows) {
        for (const cell of row) {
          if (typeof cell === 'string' && cell.length > activeLimits.maxTableCellChars) {
            throw new LearnInputValidationError(
              `execution_result table "${table.name}" cell length (${cell.length}) exceeds session maxTableCellChars (${activeLimits.maxTableCellChars})`,
            )
          }
        }
      }
    }
  }
  return parsed.data
}

// ============================================================================
// 6. WASM Lab Template Envelope, Canonical Rights-Withdrawal & Safe Projection
// ============================================================================

function normalizeWasmCanonicalUrlForMatching(rawUrl: string): {
  readonly normalizedWithSortedQuery: string
  readonly querylessPathUrl: string | null
  readonly hasQuery: boolean
} {
  const trimmed = rawUrl.trim()
  try {
    const parsed = new URL(trimmed)
    const normalizedPath = parsed.pathname.replace(/\/+$/u, '') || '/'
    const querylessPathUrl = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${normalizedPath}`
    if (!parsed.search) {
      return { normalizedWithSortedQuery: querylessPathUrl, querylessPathUrl, hasQuery: false }
    }
    const sortedParams = new URLSearchParams(parsed.searchParams)
    sortedParams.sort()
    const serializedQuery = sortedParams.toString()
    return {
      normalizedWithSortedQuery: serializedQuery ? `${querylessPathUrl}?${serializedQuery}` : querylessPathUrl,
      querylessPathUrl,
      hasQuery: serializedQuery.length > 0,
    }
  }
  catch {
    const lower = trimmed.toLowerCase()
    return { normalizedWithSortedQuery: lower, querylessPathUrl: null, hasQuery: false }
  }
}

export const wasmLabTemplateEnvelopeSchema = z.object({
  contractVersion: z.literal(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION),
  labId: stableIdSchema,
  objectiveKey: stableIdSchema,
  runtime: z.enum(WASM_SANDBOX_RUNTIMES),
  title: safeTextSchema(3, 160),
  summary: safeTextSchema(8, 400),
  prompt: safeTextSchema(8, 1_200),
  starterCode: executableCodeSchema,
  seedFixture: wasmSeedFixtureSchema.optional(),
  resourceLimits: wasmSandboxResourceLimitsSchema.optional(),
  provenanceTier: z.enum(LEARN_M4_MICROLAB_PROVENANCE_TIERS),
  provenanceLabel: safeTextSchema(4, 120).optional(),
  graded: z.literal(false),
  awardsMastery: z.literal(false),
  rightsDependent: z.boolean(),
  sourceDependencies: z
    .array(microLabSourceDependencySchema)
    .max(WASM_SANDBOX_LIMITS.maxSourceDependencies),
}).strict().superRefine((envelope, ctx) => {
  const expectedLabel = MICROLAB_PROVENANCE_LABELS[envelope.provenanceTier]
  if (envelope.provenanceLabel !== undefined && envelope.provenanceLabel !== expectedLabel) {
    ctx.addIssue({
      code: 'custom',
      path: ['provenanceLabel'],
      message: `provenanceLabel for ${envelope.provenanceTier} must be "${expectedLabel}"`,
    })
  }

  if ((envelope.provenanceTier === 'T0' || envelope.provenanceTier === 'T1') && !envelope.rightsDependent) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: `${envelope.provenanceTier} WASM labs must declare rightsDependent: true`,
    })
  }

  if (envelope.rightsDependent && envelope.sourceDependencies.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['sourceDependencies'],
      message: 'rightsDependent WASM labs must declare at least one sourceDependency',
    })
  }

  if (!envelope.rightsDependent && envelope.sourceDependencies.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['rightsDependent'],
      message: 'WASM labs with sourceDependencies must declare rightsDependent: true',
    })
  }

  const effectiveMaxCodeBytes = envelope.resourceLimits?.maxCodeInputBytes ?? WASM_SANDBOX_LIMITS.maxCodeInputBytes
  const starterBytes = utf8ByteLength(envelope.starterCode)
  if (starterBytes > effectiveMaxCodeBytes) {
    ctx.addIssue({
      code: 'custom',
      path: ['starterCode'],
      message: `starterCode (${starterBytes} bytes) exceeds template maxCodeInputBytes (${effectiveMaxCodeBytes} bytes)`,
    })
  }

  const seenNormalizedUrls = new Set<string>()
  for (let i = 0; i < envelope.sourceDependencies.length; i++) {
    const dep = envelope.sourceDependencies[i]!
    const normalized = normalizeMicroLabCanonicalUrl(dep.canonicalUrl)
    if (seenNormalizedUrls.has(normalized)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sourceDependencies', i, 'canonicalUrl'],
        message: `Duplicate sourceDependency canonicalUrl "${dep.canonicalUrl}"`,
      })
    }
    seenNormalizedUrls.add(normalized)
  }
})

export type WasmLabTemplateEnvelope = z.infer<typeof wasmLabTemplateEnvelopeSchema>

export interface WasmLabOfflineCachePolicy {
  readonly eligible: boolean
  readonly cacheControl: typeof WASM_SANDBOX_NO_STORE_CACHE_CONTROL | null
  readonly reason: 'rights_dependent_source' | 'source_withdrawn_suppressed' | 'self_contained_t2'
}

export interface SafeWasmLabTemplateProjection {
  readonly contractVersion: typeof LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION
  readonly labId: string
  readonly objectiveKey: string
  readonly runtime: WasmSandboxRuntime
  readonly title: string
  readonly summary: string | null
  readonly prompt: string | null
  readonly starterCode: string | null
  readonly seedFixture: WasmSeedFixture | null
  readonly resourceLimits: WasmSandboxResourceLimits
  readonly provenanceTier: MicroLabProvenanceTier
  readonly provenanceLabel: string
  readonly graded: false
  readonly awardsMastery: false
  readonly rightsDependent: boolean
  readonly availability: MicroLabAvailability
  readonly executable: boolean
  readonly withdrawnSourceCount: number
  readonly suppressionNotice: string | null
  readonly sourceDependencies: readonly MicroLabSourceDependency[]
  readonly cacheControl: typeof WASM_SANDBOX_NO_STORE_CACHE_CONTROL | null
  readonly offlineCacheExcluded: boolean
  readonly offlineCachePolicy: WasmLabOfflineCachePolicy
}

export function validateWasmLabTemplateEnvelope(input: unknown): WasmLabTemplateEnvelope {
  assertWasmSandboxStandard20Clean(input, 'WASM lab template envelope')
  const parsed = wasmLabTemplateEnvelopeSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const issuePath = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    throw new LearnInputValidationError(
      `Invalid WASM lab template envelope: ${issuePath}${issue?.message ?? 'schema validation failed'}`,
    )
  }
  assertWasmSandboxStandard20Clean(parsed.data, 'Validated WASM lab template envelope')
  return parsed.data
}

/**
 * Pure projection of a validated WASM lab template into a learner-safe DTO.
 *
 * Enforces:
 * - Learn Standard `#20` structural isolation on starter code, seed fixtures, prompts,
 *   and combined payload text (`G-03`).
 * - Ungraded execution invariant (`graded: false`, `awardsMastery: false`).
 * - ADR-0009 `T0`/`T1`/`T2` provenance disclosure labels.
 * - Canonical rights-withdrawal fail-closed check (`G-01`): if ANY dependency matches
 *   a withdrawn canonical URL (including normalized case, trailing slashes, queryless
 *   tombstones, sorted query params, explicit `:443`, and stripped `#fragments`), fails
 *   closed with `availability: 'source_withdrawn_suppressed'`, `executable: false`,
 *   and nullified `summary`, `prompt`, `starterCode`, `seedFixture`, and `sourceDependencies`.
 * - `Cache-Control: no-store` offline exclusion signal whenever `rightsDependent: true`
 *   or suppressed.
 */
export function projectSafeWasmLabTemplate(
  envelopeInput: unknown,
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): SafeWasmLabTemplateProjection {
  const envelope = validateWasmLabTemplateEnvelope(envelopeInput)

  const normalizedWithdrawn = new Set<string>()
  const normalizedWithdrawnQueryless = new Set<string>()
  if (withdrawnCanonicalUrls) {
    for (const rawUrl of withdrawnCanonicalUrls) {
      if (typeof rawUrl !== 'string') continue
      const trimmed = rawUrl.trim()
      if (!trimmed) continue
      const matched = normalizeWasmCanonicalUrlForMatching(trimmed)
      normalizedWithdrawn.add(normalizeMicroLabCanonicalUrl(trimmed))
      normalizedWithdrawn.add(matched.normalizedWithSortedQuery)
      normalizedWithdrawn.add(trimmed.toLowerCase())
      if (!matched.hasQuery && matched.querylessPathUrl !== null) {
        normalizedWithdrawnQueryless.add(matched.querylessPathUrl)
      }
    }
  }

  let withdrawnSourceCount = 0
  for (const dep of envelope.sourceDependencies) {
    const normalized = normalizeMicroLabCanonicalUrl(dep.canonicalUrl)
    const depMatched = normalizeWasmCanonicalUrlForMatching(dep.canonicalUrl)
    const isWithdrawn = normalizedWithdrawn.has(normalized)
      || normalizedWithdrawn.has(depMatched.normalizedWithSortedQuery)
      || normalizedWithdrawn.has(dep.canonicalUrl.trim().toLowerCase())
      || (depMatched.querylessPathUrl !== null && normalizedWithdrawnQueryless.has(depMatched.querylessPathUrl))
    if (isWithdrawn) {
      withdrawnSourceCount += 1
    }
  }

  const provenanceLabel = MICROLAB_PROVENANCE_LABELS[envelope.provenanceTier]
  const resolvedLimits = validateWasmSandboxResourceLimits(envelope.resourceLimits)

  if (withdrawnSourceCount > 0) {
    const suppressed: SafeWasmLabTemplateProjection = {
      contractVersion: envelope.contractVersion,
      labId: envelope.labId,
      objectiveKey: envelope.objectiveKey,
      runtime: envelope.runtime,
      title: envelope.title,
      summary: null,
      prompt: null,
      starterCode: null,
      seedFixture: null,
      resourceLimits: resolvedLimits,
      provenanceTier: envelope.provenanceTier,
      provenanceLabel,
      graded: false,
      awardsMastery: false,
      rightsDependent: envelope.rightsDependent,
      availability: 'source_withdrawn_suppressed',
      executable: false,
      withdrawnSourceCount,
      suppressionNotice: WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
      sourceDependencies: [],
      cacheControl: WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
      offlineCacheExcluded: true,
      offlineCachePolicy: {
        eligible: false,
        cacheControl: WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
        reason: 'source_withdrawn_suppressed',
      },
    }
    assertWasmSandboxStandard20Clean(suppressed, 'Suppressed WASM lab projection')
    return suppressed
  }

  const offlineCachePolicy: WasmLabOfflineCachePolicy = envelope.rightsDependent
    ? {
        eligible: false,
        cacheControl: WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
        reason: 'rights_dependent_source',
      }
    : {
        eligible: true,
        cacheControl: null,
        reason: 'self_contained_t2',
      }

  const projected: SafeWasmLabTemplateProjection = {
    contractVersion: envelope.contractVersion,
    labId: envelope.labId,
    objectiveKey: envelope.objectiveKey,
    runtime: envelope.runtime,
    title: envelope.title,
    summary: envelope.summary,
    prompt: envelope.prompt,
    starterCode: envelope.starterCode,
    seedFixture: envelope.seedFixture ? structuredClone(envelope.seedFixture) : null,
    resourceLimits: resolvedLimits,
    provenanceTier: envelope.provenanceTier,
    provenanceLabel,
    graded: false,
    awardsMastery: false,
    rightsDependent: envelope.rightsDependent,
    availability: 'available',
    executable: true,
    withdrawnSourceCount: 0,
    suppressionNotice: null,
    sourceDependencies: envelope.sourceDependencies.map(dep => ({
      canonicalUrl: dep.canonicalUrl,
      license: dep.license,
      attribution: dep.attribution,
    })),
    cacheControl: offlineCachePolicy.cacheControl,
    offlineCacheExcluded: !offlineCachePolicy.eligible,
    offlineCachePolicy,
  }

  assertWasmSandboxStandard20Clean(projected, 'Safe WASM lab projection')
  return projected
}

// ============================================================================
// 7. WASM Runtime Registry & Reference T2 Templates
// ============================================================================

const WASM_SANDBOX_RUNTIME_REGISTRY = Object.freeze([
  {
    runtime: 'python_pyodide' as const,
    displayName: 'Python (Pyodide WASM)',
    supportsStructuredTables: false,
    defaultWorkerLifetime: 'single_run' as const,
    graded: false as const,
    awardsMastery: false as const,
  },
  {
    runtime: 'sqlite_wasm' as const,
    displayName: 'SQLite (WASM)',
    supportsStructuredTables: true,
    defaultWorkerLifetime: 'single_run' as const,
    graded: false as const,
    awardsMastery: false as const,
  },
  {
    runtime: 'js_sandbox' as const,
    displayName: 'JavaScript (Isolated WASM Worker)',
    supportsStructuredTables: false,
    defaultWorkerLifetime: 'single_run' as const,
    graded: false as const,
    awardsMastery: false as const,
  },
])

export function getWasmSandboxRegistry() {
  return {
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    runtimes: WASM_SANDBOX_RUNTIME_REGISTRY.map(entry => ({ ...entry })),
    supportedTransports: [...WASM_SANDBOX_MESSAGE_TRANSPORTS],
    iframeSandboxAttribute: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    allowedIframeTokens: [...WASM_SANDBOX_ALLOWED_IFRAME_TOKENS],
    forbiddenIframeTokens: [...WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS],
    limits: { ...WASM_SANDBOX_LIMITS },
    defaultResourceLimits: { ...DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS },
  }
}

const RAW_WASM_LAB_TEMPLATES: readonly WasmLabTemplateEnvelope[] = [
  {
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    labId: 'wasm-python-moving-average',
    objectiveKey: 'python-sliding-window-aggregation',
    runtime: 'python_pyodide',
    title: 'Moving Average Window Explorer (Python)',
    summary: 'Experiment with a 3-point moving average loop in Python and print smoothed readings.',
    prompt: 'Modify the window size and observe how smoothing affects peaks in the temperature list.',
    starterCode: [
      'readings = [18.0, 21.5, 19.0, 24.0, 22.5, 20.0]',
      'window = 3',
      'averages = [round(sum(readings[i:i + window]) / window, 2) for i in range(len(readings) - window + 1)]',
      'print("Smoothed:", averages)',
    ].join('\n'),
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    graded: false,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
  },
  {
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    labId: 'wasm-sqlite-group-by-having',
    objectiveKey: 'sql-group-by-having-filter',
    runtime: 'sqlite_wasm',
    title: 'SQL GROUP BY and HAVING Practice Sandbox',
    summary: 'Query a read-only courses table with GROUP BY and HAVING to inspect aggregate counts.',
    prompt: 'Adjust the HAVING threshold to filter departments by enrollment counts.',
    starterCode: [
      'SELECT department, COUNT(*) AS course_count, SUM(enrolled) AS total_enrolled',
      'FROM courses',
      'GROUP BY department',
      'HAVING SUM(enrolled) >= 40',
      'ORDER BY total_enrolled DESC;',
    ].join('\n'),
    seedFixture: {
      readOnly: true,
      tables: [
        {
          name: 'courses',
          columns: ['course_id', 'department', 'enrolled'],
          rows: [
            ['CS101', 'Computer Science', 45],
            ['CS204', 'Computer Science', 32],
            ['MATH110', 'Mathematics', 28],
            ['HIST105', 'History', 19],
          ],
        },
      ],
    },
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    graded: false,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
  },
  {
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    labId: 'wasm-js-recursion-trace',
    objectiveKey: 'js-recursive-call-stack-trace',
    runtime: 'js_sandbox',
    title: 'Recursive Call Stack Tracer (JavaScript)',
    summary: 'Trace entry and return frames for a small recursive factorial function.',
    prompt: 'Change n between 1 and 6 to inspect how frames push and unwind on the call stack.',
    starterCode: [
      'function factorial(n, depth = 0) {',
      '  const pad = "  ".repeat(depth);',
      '  console.log(`${pad}enter n=${n}`);',
      '  if (n <= 1) return 1;',
      '  const out = n * factorial(n - 1, depth + 1);',
      '  console.log(`${pad}return ${out}`);',
      '  return out;',
      '}',
      'console.log("Result:", factorial(4));',
    ].join('\n'),
    provenanceTier: 'T2',
    provenanceLabel: MICROLAB_T2_PROVENANCE_LABEL,
    graded: false,
    awardsMastery: false,
    rightsDependent: false,
    sourceDependencies: [],
  },
]

export function validateWasmLabTemplateCatalog(
  templates: readonly unknown[],
): readonly WasmLabTemplateEnvelope[] {
  const validated: WasmLabTemplateEnvelope[] = []
  const seenLabIds = new Set<string>()

  for (let i = 0; i < templates.length; i++) {
    const envelope = validateWasmLabTemplateEnvelope(templates[i])
    if (seenLabIds.has(envelope.labId)) {
      throw new LearnInputValidationError(`Duplicate WASM lab template labId "${envelope.labId}" at index ${i}`)
    }
    seenLabIds.add(envelope.labId)
    validated.push(envelope)
  }

  return deepFreeze(validated)
}

export const WASM_SANDBOX_REFERENCE_TEMPLATES: readonly WasmLabTemplateEnvelope[] = validateWasmLabTemplateCatalog(
  RAW_WASM_LAB_TEMPLATES,
)

const WASM_LABS_BY_ID: ReadonlyMap<string, WasmLabTemplateEnvelope> = new Map(
  WASM_SANDBOX_REFERENCE_TEMPLATES.map(template => [template.labId, template]),
)

export function getWasmLabTemplateById(labId: string): WasmLabTemplateEnvelope | null {
  return WASM_LABS_BY_ID.get(labId) ?? null
}

export function listSafeWasmLabTemplates(
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string>,
): readonly SafeWasmLabTemplateProjection[] {
  return Object.freeze(
    WASM_SANDBOX_REFERENCE_TEMPLATES.map(template => projectSafeWasmLabTemplate(template, withdrawnCanonicalUrls)),
  )
}
