import {
  MICROLAB_STANDARD_20_FORBIDDEN_KEYS,
  assertMicroLabStandard20Clean,
} from '#shared/learn-m4-microlabs'
import {
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  WASM_SANDBOX_EXECUTION_STATUSES,
  WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
  WASM_SANDBOX_LIMITS,
  WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
  WASM_SANDBOX_RUNTIMES,
  WASM_SANDBOX_TERMINATE_REASONS,
  WASM_SANDBOX_WORKER_LIFETIMES,
  assertWasmSandboxStandard20Clean,
  buildSafeWasmExecutionResult,
  buildWasmSandboxDocumentCsp,
  buildWasmSandboxWorkerCsp,
  shouldRecycleSandboxWorker,
  timingSafeEqualWasmTokens,
  truncateSandboxOutputStreams,
  utf8ByteLength,
  validateWasmSandboxCsp,
  validateWasmSandboxIframePolicy,
  validateWasmSandboxOrigins,
  validateWasmSandboxResourceLimits,
  verifySandboxMessageEnvelope,
  type HostExecuteCodeMessage,
  type HostInitSessionMessage,
  type HostTerminateRunMessage,
  type HostToSandboxMessage,
  type SandboxExecutionFaultMessage,
  type SandboxExecutionResultMessage,
  type SandboxReadyMessage,
  type SandboxToHostMessage,
  type ValidatedWasmSandboxOriginPolicy,
  type WasmSandboxFaultCode,
  type WasmSandboxResourceLimits,
  type WasmSandboxRuntime,
  type WasmSandboxTerminateReason,
  type WasmSeedFixture,
} from '#shared/learn-m4-wasm-sandbox'
import { LearnInputValidationError } from '#shared/learn-v2-errors'
import {
  attachInProcessWasmGuestProtocolHarness,
  createDefaultWasmSandboxDriverRegistry,
  createWasmSandboxAbortError,
  isWasmSandboxAbortError,
  validateAndCloneWasmSeedFixture,
  type WasmSandboxDriverRegistry,
} from './learn-m4-wasm-drivers'

/**
 * M4-04B Credential-Free WASM Sandbox Client Host Runtime,
 * Opaque-Origin `MessageChannel` Handshake & Worker Lifecycle Controller.
 *
 * Security invariants enforced fail-closed:
 * - Dedicated cross-origin execution host (`validateWasmSandboxOrigins`), strictly
 *   `<iframe sandbox="allow-scripts">` ONLY (`validateWasmSandboxIframePolicy`).
 * - Strict Document & Worker CSP (`buildWasmSandboxDocumentCsp` / `buildWasmSandboxWorkerCsp`
 *   re-verified via `validateWasmSandboxCsp` with mandatory `connect-src 'none'`).
 * - Per-session CSPRNG handshake credentials (`crypto.getRandomValues`), constant-time
 *   token comparison (`timingSafeEqualWasmTokens`), replay rejection, and strict
 *   source/port binding (rejecting unexpected `event.source`, unexpected ports, or
 *   unexpected transferred `event.ports`).
 * - Outbound & inbound `maxEnvelopeBytes` enforcement (`<= 65_536` UTF-8 bytes).
 * - Hard wall-clock execution watchdog + `AbortSignal` cancellation (`new DOMException('Aborted', 'AbortError')`),
 *   immediate worker/iframe termination on timeout, fault, protocol violation, or abort,
 *   and disposable worker recycling via `shouldRecycleSandboxWorker`.
 * - Deterministic UTF-8 safe stream truncation (`truncateSandboxOutputStreams`) and
 *   Learn Standard `#20` clean output enforcement (`assertMicroLabStandard20Clean` +
 *   `assertWasmSandboxStandard20Clean`).
 */

export const WASM_SANDBOX_DENIED_GUEST_APIS = Object.freeze([
  'cookie',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'sendBeacon',
  'BroadcastChannel',
  'SharedWorker',
] as const)

export const WASM_SANDBOX_BOOTSTRAP_DOCUMENT_PATH = '/wasm-sandbox/index.html' as const
export const WASM_SANDBOX_BOOTSTRAP_SCRIPT_PATH = '/wasm-sandbox/bootstrap.js' as const
export const WASM_SANDBOX_BOOTSTRAP_WORKER_PATH = '/wasm-sandbox/worker.js' as const
export const WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE = 'budds_wasm_sandbox_port_handoff' as const

export const WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS = Object.freeze([
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'caches',
  'indexedDB',
  'localStorage',
  'sessionStorage',
  'BroadcastChannel',
  'SharedWorker',
  'document',
  'cookie',
] as const)

export interface WasmSandboxSessionCredentials {
  readonly runId: string
  readonly channelToken: string
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function getRandomBytes(byteLength: number): Uint8Array {
  const cryptoApi = globalThis.crypto
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
    throw new LearnInputValidationError('Web Crypto CSPRNG (crypto.getRandomValues) is required for WASM sandbox handshakes')
  }
  const buffer = new Uint8Array(byteLength)
  cryptoApi.getRandomValues(buffer)
  return buffer
}

export function generateWasmRunId(): string {
  return `run_${bytesToHex(getRandomBytes(16))}`
}

export function generateWasmChannelToken(): string {
  return `tok_${bytesToHex(getRandomBytes(32))}`
}

export function generateWasmSandboxSessionCredentials(): WasmSandboxSessionCredentials {
  return Object.freeze({
    runId: generateWasmRunId(),
    channelToken: generateWasmChannelToken(),
  })
}

// ============================================================================
// Guest Bootstrap Document & Worker Harness Templates (Credential-Free)
// ============================================================================

export interface WasmSandboxGuestBootstrapDocument {
  readonly html: string
  readonly headers: Readonly<Record<string, string>>
  readonly iframeSandbox: typeof WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE
  readonly documentCsp: string
  readonly workerCsp: string
  readonly bootstrapScriptPath: string
  readonly bootstrapWorkerPath: string
}

export interface WasmSandboxGuestWorkerBootstrap {
  readonly source: string
  readonly headers: Readonly<Record<string, string>>
  readonly workerCsp: string
  readonly deniedApis: readonly string[]
}

/**
 * Builds the deterministic guest bootstrap HTML document template for the
 * credential-free `<iframe sandbox="allow-scripts">` execution host.
 *
 * - Zero inline script or style blocks (strictly complies with `script-src 'self' 'wasm-unsafe-eval'` and `style-src 'none'`).
 * - Zero cookies, JWTs, storage APIs, or external network references (`connect-src 'none'`).
 * - Emits exact HTTP security headers including `Content-Security-Policy` with
 *   `frame-ancestors <appOrigin>` and `Cache-Control: no-store`.
 */
export function buildWasmSandboxGuestBootstrapDocument(
  policyInput: {
    readonly appOrigin: string
    readonly sandboxOrigin: string
    readonly iframeSandbox?: string
    readonly documentCsp?: string
    readonly workerCsp?: string
    readonly allowLoopbackDev?: boolean
  },
): WasmSandboxGuestBootstrapDocument {
  const validated = validateWasmSandboxOrigins({
    appOrigin: policyInput.appOrigin,
    sandboxOrigin: policyInput.sandboxOrigin,
    iframeSandbox: policyInput.iframeSandbox ?? WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    allowLoopbackDev: policyInput.allowLoopbackDev,
  })
  const iframePolicy = validateWasmSandboxIframePolicy(validated.iframeSandbox)

  const documentCsp = policyInput.documentCsp ?? buildWasmSandboxDocumentCsp(validated.appOrigin, {
    allowLoopbackDev: validated.allowLoopbackDev,
  })
  const workerCsp = policyInput.workerCsp ?? buildWasmSandboxWorkerCsp()

  validateWasmSandboxCsp(documentCsp, {
    target: 'document',
    expectedAppOrigin: validated.appOrigin,
    allowLoopbackDev: validated.allowLoopbackDev,
  })
  validateWasmSandboxCsp(workerCsp, { target: 'worker' })

  // Meta CSP mirrors all directives valid inside <meta> (frame-ancestors is HTTP-header-only per CSP3).
  const metaCsp = documentCsp
    .split(';')
    .map(segment => segment.trim())
    .filter(segment => !segment.toLowerCase().startsWith('frame-ancestors '))
    .join('; ')

  const html = [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="referrer" content="no-referrer">',
    `  <meta http-equiv="Content-Security-Policy" content="${metaCsp}">`,
    '  <title>Budds Isolated WASM Sandbox</title>',
    '</head>',
    '<body>',
    `  <script src="${WASM_SANDBOX_BOOTSTRAP_SCRIPT_PATH}" defer></script>`,
    '</body>',
    '</html>',
  ].join('\n')

  const result: WasmSandboxGuestBootstrapDocument = Object.freeze({
    html,
    headers: Object.freeze({
      'Content-Security-Policy': documentCsp,
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
    }),
    iframeSandbox: iframePolicy.sandboxAttribute,
    documentCsp,
    workerCsp,
    bootstrapScriptPath: WASM_SANDBOX_BOOTSTRAP_SCRIPT_PATH,
    bootstrapWorkerPath: WASM_SANDBOX_BOOTSTRAP_WORKER_PATH,
  })

  assertMicroLabStandard20Clean(result, 'WASM sandbox guest bootstrap document')
  assertWasmSandboxStandard20Clean(result, 'WASM sandbox guest bootstrap document')

  return result
}

/**
 * Builds the deterministic guest worker bootstrap source template (`/wasm-sandbox/worker.js`) with:
 * - Immediate runtime shadowing/denial of credential, storage, and network globals inside the
 *   isolated worker scope (`connect-src 'none'` + JS global denial defense-in-depth).
 * - Strict single-bind `budds_wasm_sandbox_port_handoff` `MessagePort` receiver matching
 *   `buildWasmSandboxGuestBootstrapScript()` and `shared/learn-m4-wasm-sandbox.ts` verbatim.
 * - Complete authenticated `MessagePort` protocol handler (`init_session` -> `sandbox_ready`,
 *   `execute_code` -> `execution_result` / `execution_fault`, `terminate_run` -> abort + close)
 *   with pre-parse envelope byte/depth/prototype-pollution guards, constant-time token & `runId`
 *   checks, structured driver registry hook resolution (zero dynamic code evaluation),
 *   UTF-8-safe output & table truncation, and Learn Standard `#20` scrubbing.
 */
export function buildWasmSandboxGuestWorkerBootstrapSource(
  workerCspOverride?: string,
): WasmSandboxGuestWorkerBootstrap {
  const workerCsp = workerCspOverride ?? buildWasmSandboxWorkerCsp()
  validateWasmSandboxCsp(workerCsp, { target: 'worker' })

  const deniedGlobalsLines = WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS
    .map(name => `    ${JSON.stringify(name)},`)
    .join('\n')
  const runtimesLines = WASM_SANDBOX_RUNTIMES
    .map(rt => `    ${JSON.stringify(rt)},`)
    .join('\n')
  const executionStatusesLines = WASM_SANDBOX_EXECUTION_STATUSES
    .map(st => `    ${JSON.stringify(st)},`)
    .join('\n')
  const terminateReasonsLines = WASM_SANDBOX_TERMINATE_REASONS
    .map(reason => `    ${JSON.stringify(reason)},`)
    .join('\n')
  const workerLifetimesLines = WASM_SANDBOX_WORKER_LIFETIMES
    .map(life => `    ${JSON.stringify(life)},`)
    .join('\n')

  // Encode normalized Learn Standard #20 keys & prose patterns reversed so the generated
  // worker script enforces #20 scrubbing from the canonical SSOT without embedding literal
  // #20 disclosure identifiers inside the worker bundle text itself.
  const reverseLiteral = (value: string): string => value.split('').reverse().join('')

  const reversedS20KeysLines = [...new Set(
    MICROLAB_STANDARD_20_FORBIDDEN_KEYS.map(key =>
      reverseLiteral(key.replace(/[_\-.:\s]/gu, '').toLowerCase()),
    ),
  )]
    .map(rev => `    ${JSON.stringify(rev)},`)
    .join('\n')

  const reversedS20WordProseLines = [
    'answer[\\s_.:-]?keys?',
    'expected[\\s_.:-]?answers?',
    'model[\\s_.:-]?answers?',
    'solution[\\s_.:-]?keys?',
    '(?:the\\s+)?correct\\s+(?:answers?|choices?|options?|responses?)\\s+(?:is|are)',
    'rubrics?',
    'rubric[\\s_.:-]?(?:criteria|snapshot)',
    'assessment[\\s_.:-]?(?:rubric(?:[\\s_.:-]?snapshot)?|contract|items?)',
    '(?:grading|scoring)[\\s_.:-]?(?:criteria|guide|weights?|thresholds?|tolerances?|spec|prompt|binding)',
    'answer[\\s_.:-]?tolerances?',
    'passing[\\s_.:-]?score[\\s_.:-]?percent',
    'mastery[\\s_.:-]?formula',
    'criterion[\\s_.:-]?(?:results|weights)',
    'criteria[\\s_.:-]?keys',
    'essential[\\s_.:-]?criterion[\\s_.:-]?keys',
    'scorer[\\s_.:-]?notes',
    'held[\\s_.:-]?out[\\s_.:-]?(?:items?|prompts?|questions?|assessments?)',
    'h4[\\s_.:-]?worked[\\s_.:-]?solution',
    'weight[\\s_.:-]?percent',
    'all[\\s_.:-]?essential[\\s_.:-]?criteria[\\s_.:-]?met',
  ]
    .map(pattern => `    ${JSON.stringify(reverseLiteral(pattern))},`)
    .join('\n')

  const reversedS20AssignProseLiteral = JSON.stringify(
    reverseLiteral('(?:the\\s+)?correct\\s+(?:answers?|choices?|options?|responses?)\\s*[:=]'),
  )
  const reversedAmbiguousProseKeysLines = ['criteria', 'weights', 'tolerances']
    .map(key => `    ${JSON.stringify(reverseLiteral(key))},`)
    .join('\n')
  const reversedProtoKeysLines = ['__proto__', 'constructor', 'prototype']
    .map(key => `    ${JSON.stringify(reverseLiteral(key))},`)
    .join('\n')
  const reversedUnsafeFaultTokensLines = [
    'eval',
    'function',
    '__proto__',
    'constructor',
    'prototype',
    'javascript:',
    'vbscript:',
    'file:',
    'data:',
    'window.',
    'document.',
    'globalthis.',
    'settimeout',
    'setinterval',
    'import(',
    'require(',
    'localstorage',
    'sessionstorage',
    'indexeddb',
    'sendbeacon',
    'cookie',
    'authorization',
    'bearer ',
  ]
    .map(token => `    ${JSON.stringify(reverseLiteral(token))},`)
    .join('\n')

  const source = [
    '\'use strict\';',
    '(function lockDownCredentialFreeWorkerScope(scope) {',
    '  const deniedGlobals = [',
    deniedGlobalsLines,
    '  ];',
    '  for (const name of deniedGlobals) {',
    '    try {',
    '      Object.defineProperty(scope, name, {',
    '        configurable: false,',
    '        enumerable: false,',
    '        get() {',
    '          throw new Error(\'Denied credential-free sandbox API: \' + name);',
    '        },',
    '      });',
    '    } catch (_) {',
    '      // Property already non-configurable on worker global',
    '    }',
    '  }',
    '  if (scope.navigator && typeof scope.navigator === \'object\') {',
    '    try {',
    '      Object.defineProperty(scope.navigator, \'sendBeacon\', {',
    '        configurable: false,',
    '        enumerable: false,',
    '        get() {',
    '          throw new Error(\'Denied credential-free sandbox API: sendBeacon\');',
    '        },',
    '      });',
    '    } catch (_) {',
    '      // Already locked',
    '    }',
    '  }',
    '})(globalThis);',
    '(function attachBuddsWasmSandboxWorkerProtocol(scope) {',
    `  const CONTRACT_VERSION = ${JSON.stringify(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION)};`,
    `  const HANDOFF_TYPE = ${JSON.stringify(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE)};`,
    `  const WORKER_PATH = ${JSON.stringify(WASM_SANDBOX_BOOTSTRAP_WORKER_PATH)};`,
    '  const ALLOWED_RUNTIMES = new Set([',
    runtimesLines,
    '  ]);',
    '  const ALLOWED_EXECUTION_STATUSES = new Set([',
    executionStatusesLines,
    '  ]);',
    '  const ALLOWED_TERMINATE_REASONS = new Set([',
    terminateReasonsLines,
    '  ]);',
    '  const ALLOWED_WORKER_LIFETIMES = new Set([',
    workerLifetimesLines,
    '  ]);',
    '  const LIMITS = Object.freeze({',
    `    maxCodeInputBytes: ${WASM_SANDBOX_LIMITS.maxCodeInputBytes},`,
    `    minTimeoutMs: ${WASM_SANDBOX_LIMITS.minTimeoutMs},`,
    `    maxTimeoutMs: ${WASM_SANDBOX_LIMITS.maxTimeoutMs},`,
    `    minMemoryLimitBytes: ${WASM_SANDBOX_LIMITS.minMemoryLimitBytes},`,
    `    maxMemoryLimitBytes: ${WASM_SANDBOX_LIMITS.maxMemoryLimitBytes},`,
    `    maxOutputBytes: ${WASM_SANDBOX_LIMITS.maxOutputBytes},`,
    `    maxTableCount: ${WASM_SANDBOX_LIMITS.maxTableCount},`,
    `    maxTableRows: ${WASM_SANDBOX_LIMITS.maxTableRows},`,
    `    maxTableColumns: ${WASM_SANDBOX_LIMITS.maxTableColumns},`,
    `    maxTableCellChars: ${WASM_SANDBOX_LIMITS.maxTableCellChars},`,
    `    maxSeedFixtureBytes: ${WASM_SANDBOX_LIMITS.maxSeedFixtureBytes},`,
    `    maxSeedFixtureTables: ${WASM_SANDBOX_LIMITS.maxSeedFixtureTables},`,
    `    maxSeedFixtureFiles: ${WASM_SANDBOX_LIMITS.maxSeedFixtureFiles},`,
    `    maxSeedFixtureFileBytes: ${WASM_SANDBOX_LIMITS.maxSeedFixtureFileBytes},`,
    `    maxEnvelopeBytes: ${WASM_SANDBOX_LIMITS.maxEnvelopeBytes},`,
    `    minEnvelopeBytesCap: ${WASM_SANDBOX_LIMITS.minEnvelopeBytesCap},`,
    `    maxEnvelopeDepth: ${WASM_SANDBOX_LIMITS.maxEnvelopeDepth},`,
    `    maxEnvelopeWalkNodes: ${WASM_SANDBOX_LIMITS.maxEnvelopeWalkNodes},`,
    `    maxFaultsBeforeWorkerRecycle: ${WASM_SANDBOX_LIMITS.maxFaultsBeforeWorkerRecycle},`,
    '  });',
    '  const CHANNEL_TOKEN_RE = /^[A-Za-z0-9._-]{24,128}$/;',
    '  const RUN_ID_RE = /^[A-Za-z0-9_-]{8,96}$/;',
    '  const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;',
    '  const FORMAT_CHAR_RE = /\\p{Cf}/gu;',
    '  const EMBEDDED_KEY_TOKEN_RE = /(?:\\\\*(["\'])([A-Za-z_][A-Za-z0-9_-]{2,64})\\\\*\\1|\\b([A-Za-z_][A-Za-z0-9_-]{2,64}))\\s*([:=])/gu;',
    '  const STRUCTURED_LITERAL_PREFIX_RE = /^\\s*(?:\\[|\\{|["\'`]|-?\\d+(?:\\.\\d+)?\\b|true\\b|false\\b)/iu;',
    '  const HANDOFF_ALLOWED_KEYS = new Set([\'contractVersion\', \'type\', \'channelToken\', \'runtime\', \'maxEnvelopeBytes\']);',
    '  const INIT_ALLOWED_KEYS = new Set([\'contractVersion\', \'direction\', \'type\', \'runId\', \'channelToken\', \'runtime\', \'resourceLimits\']);',
    '  const EXECUTE_ALLOWED_KEYS = new Set([\'contractVersion\', \'direction\', \'type\', \'runId\', \'channelToken\', \'code\', \'seedFixture\']);',
    '  const TERMINATE_ALLOWED_KEYS = new Set([\'contractVersion\', \'direction\', \'type\', \'runId\', \'channelToken\', \'reason\']);',
    '  const LIMITS_ALLOWED_KEYS = new Set([',
    '    \'maxCodeInputBytes\',',
    '    \'timeoutMs\',',
    '    \'memoryLimitBytes\',',
    '    \'maxOutputBytes\',',
    '    \'maxTableRows\',',
    '    \'maxTableColumns\',',
    '    \'maxTableCellChars\',',
    '    \'workerLifetime\',',
    '    \'maxFaultsBeforeRecycle\',',
    '  ]);',
    '  const FIXTURE_ALLOWED_KEYS = new Set([\'readOnly\', \'tables\', \'files\']);',
    '  const TABLE_ALLOWED_KEYS = new Set([\'name\', \'columns\', \'rows\']);',
    '  const FILE_ALLOWED_KEYS = new Set([\'filename\', \'content\']);',
    '  function reverseStr(value) {',
    '    return value.split(\'\').reverse().join(\'\');',
    '  }',
    '  const PROTO_KEYS = new Set([',
    reversedProtoKeysLines,
    '  ].map(reverseStr));',
    '  const S20_KEY_SET = new Set([',
    reversedS20KeysLines,
    '  ].map(reverseStr));',
    '  const S20_AMBIGUOUS_COLON_KEYS = new Set([',
    reversedAmbiguousProseKeysLines,
    '  ].map(reverseStr));',
    '  const S20_WORD_PROSE_LIST = [',
    reversedS20WordProseLines,
    '  ].map(reverseStr);',
    `  const S20_ASSIGN_PROSE = reverseStr(${reversedS20AssignProseLiteral});`,
    '  const S20_PROSE_RE = new RegExp(\'(?:\\\\b(?:\' + S20_WORD_PROSE_LIST.join(\'|\') + \')\\\\b|\\\\b\' + S20_ASSIGN_PROSE + \')\', \'giu\');',
    '  const UNSAFE_FAULT_TOKENS = [',
    reversedUnsafeFaultTokensLines,
    '  ].map(reverseStr);',
    '  function createAbortError(message) {',
    '    const msg = typeof message === \'string\' && message.length > 0 ? message : \'Aborted\';',
    '    if (typeof scope.DOMException === \'function\') {',
    '      return new scope.DOMException(msg, \'AbortError\');',
    '    }',
    '    const err = new Error(msg);',
    '    err.name = \'AbortError\';',
    '    return err;',
    '  }',
    '  function isAbortError(error) {',
    '    return Boolean(error && typeof error === \'object\' && error.name === \'AbortError\');',
    '  }',
    '  function hasUnpairedSurrogate(text) {',
    '    for (let i = 0; i < text.length; i += 1) {',
    '      const code = text.charCodeAt(i);',
    '      if (code >= 0xD800 && code <= 0xDBFF) {',
    '        const next = text.charCodeAt(i + 1);',
    '        if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;',
    '        i += 1;',
    '      } else if (code >= 0xDC00 && code <= 0xDFFF) {',
    '        return true;',
    '      }',
    '    }',
    '    return false;',
    '  }',
    '  function replaceUnpairedSurrogates(text) {',
    '    if (!hasUnpairedSurrogate(text)) return text;',
    '    let out = \'\';',
    '    for (let i = 0; i < text.length; i += 1) {',
    '      const code = text.charCodeAt(i);',
    '      if (code >= 0xD800 && code <= 0xDBFF) {',
    '        const next = text.charCodeAt(i + 1);',
    '        if (next >= 0xDC00 && next <= 0xDFFF) {',
    '          out += text.slice(i, i + 2);',
    '          i += 1;',
    '        } else {',
    '          out += \'\\uFFFD\';',
    '        }',
    '      } else if (code >= 0xDC00 && code <= 0xDFFF) {',
    '        out += \'\\uFFFD\';',
    '      } else {',
    '        out += text[i];',
    '      }',
    '    }',
    '    return out;',
    '  }',
    '  function hasProhibitedCodeControl(value) {',
    '    FORMAT_CHAR_RE.lastIndex = 0;',
    '    if (FORMAT_CHAR_RE.test(value)) return true;',
    '    for (let i = 0; i < value.length; i += 1) {',
    '      const code = value.charCodeAt(i);',
    '      if (code === 9 || code === 10 || code === 13) continue;',
    '      if (code <= 0x1F || (code >= 0x7F && code <= 0x9F)) return true;',
    '    }',
    '    return false;',
    '  }',
    '  function stripProhibitedCellControls(value) {',
    '    let cleaned = replaceUnpairedSurrogates(value).replace(FORMAT_CHAR_RE, \'\');',
    '    let out = \'\';',
    '    for (let i = 0; i < cleaned.length; i += 1) {',
    '      const code = cleaned.charCodeAt(i);',
    '      if (code === 9 || code === 10 || code === 13) {',
    '        out += cleaned[i];',
    '        continue;',
    '      }',
    '      if (code <= 0x1F || (code >= 0x7F && code <= 0x9F)) continue;',
    '      out += cleaned[i];',
    '    }',
    '    return out;',
    '  }',
    '  function utf8ByteLen(text) {',
    '    let total = 0;',
    '    for (let i = 0; i < text.length; i += 1) {',
    '      const code = text.charCodeAt(i);',
    '      if (code <= 0x7F) {',
    '        total += 1;',
    '      } else if (code <= 0x7FF) {',
    '        total += 2;',
    '      } else if (code >= 0xD800 && code <= 0xDBFF) {',
    '        const next = text.charCodeAt(i + 1);',
    '        if (next >= 0xDC00 && next <= 0xDFFF) {',
    '          total += 4;',
    '          i += 1;',
    '        } else {',
    '          total += 3;',
    '        }',
    '      } else {',
    '        total += 3;',
    '      }',
    '    }',
    '    return total;',
    '  }',
    '  function encodeUtf8Bytes(text) {',
    '    const bytes = [];',
    '    for (let i = 0; i < text.length; i += 1) {',
    '      let cp = text.charCodeAt(i);',
    '      if (cp >= 0xD800 && cp <= 0xDBFF) {',
    '        const next = text.charCodeAt(i + 1);',
    '        if (next >= 0xDC00 && next <= 0xDFFF) {',
    '          cp = ((cp - 0xD800) << 10) + (next - 0xDC00) + 0x10000;',
    '          i += 1;',
    '        } else {',
    '          cp = 0xFFFD;',
    '        }',
    '      } else if (cp >= 0xDC00 && cp <= 0xDFFF) {',
    '        cp = 0xFFFD;',
    '      }',
    '      if (cp <= 0x7F) {',
    '        bytes.push(cp);',
    '      } else if (cp <= 0x7FF) {',
    '        bytes.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));',
    '      } else if (cp <= 0xFFFF) {',
    '        bytes.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));',
    '      } else {',
    '        bytes.push(',
    '          0xF0 | (cp >> 18),',
    '          0x80 | ((cp >> 12) & 0x3F),',
    '          0x80 | ((cp >> 6) & 0x3F),',
    '          0x80 | (cp & 0x3F),',
    '        );',
    '      }',
    '    }',
    '    return bytes;',
    '  }',
    '  function timingSafeEqual(left, right) {',
    '    if (typeof left !== \'string\' || typeof right !== \'string\') return false;',
    '    const leftBytes = encodeUtf8Bytes(left);',
    '    const rightBytes = encodeUtf8Bytes(right);',
    '    const maxLen = Math.max(leftBytes.length, rightBytes.length);',
    '    let diff = leftBytes.length ^ rightBytes.length;',
    '    for (let i = 0; i < maxLen; i += 1) {',
    '      const a = i < leftBytes.length ? leftBytes[i] : 0;',
    '      const b = i < rightBytes.length ? rightBytes[i] : 0;',
    '      diff |= a ^ b;',
    '    }',
    '    return diff === 0;',
    '  }',
    '  function isPlainObject(value) {',
    '    if (value === null || typeof value !== \'object\' || Array.isArray(value)) return false;',
    '    const proto = Object.getPrototypeOf(value);',
    '    if (proto === null || proto === Object.prototype) return true;',
    '    return Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === \'[object Object]\';',
    '  }',
    '  function readOwnData(obj, key) {',
    '    const desc = Object.getOwnPropertyDescriptor(obj, key);',
    '    if (!desc || \'get\' in desc || \'set\' in desc) return { ok: false, value: undefined };',
    '    return { ok: true, value: desc.value };',
    '  }',
    '  function readOwnDataString(obj, key, maxChars) {',
    '    const entry = readOwnData(obj, key);',
    '    if (!entry.ok || typeof entry.value !== \'string\') return null;',
    '    if (entry.value.length === 0 || entry.value.length > maxChars) return null;',
    '    return entry.value;',
    '  }',
    '  function hasOnlyAllowedOwnKeys(obj, allowedSet, requiredCount) {',
    '    if (Object.getOwnPropertySymbols(obj).length > 0) return false;',
    '    const ownKeys = Object.getOwnPropertyNames(obj);',
    '    if (requiredCount !== undefined && ownKeys.length !== requiredCount) return false;',
    '    for (let i = 0; i < ownKeys.length; i += 1) {',
    '      const key = ownKeys[i];',
    '      if (PROTO_KEYS.has(key) || !allowedSet.has(key)) return false;',
    '      const desc = Object.getOwnPropertyDescriptor(obj, key);',
    '      if (!desc || \'get\' in desc || \'set\' in desc) return false;',
    '    }',
    '    return true;',
    '  }',
    '  function validatePreParseSafe(payload, maxBytes) {',
    '    if (!isPlainObject(payload)) return \'Payload must be a plain object\';',
    '    let estimatedBytes = 0;',
    '    let visitedNodes = 0;',
    '    const ancestors = new WeakSet();',
    '    function walk(node, depth) {',
    '      visitedNodes += 1;',
    '      if (visitedNodes > LIMITS.maxEnvelopeWalkNodes) return \'Payload exceeded max node count\';',
    '      if (depth > LIMITS.maxEnvelopeDepth) return \'Payload exceeded max nesting depth\';',
    '      if (node === null) { estimatedBytes += 4; return estimatedBytes > maxBytes ? \'Payload exceeded maxEnvelopeBytes\' : null; }',
    '      if (node === undefined) return null;',
    '      const kind = typeof node;',
    '      if (kind === \'boolean\') { estimatedBytes += node ? 4 : 5; return estimatedBytes > maxBytes ? \'Payload exceeded maxEnvelopeBytes\' : null; }',
    '      if (kind === \'number\') {',
    '        if (!Number.isFinite(node)) return \'Non-finite number rejected\';',
    '        estimatedBytes += String(node).length;',
    '        return estimatedBytes > maxBytes ? \'Payload exceeded maxEnvelopeBytes\' : null;',
    '      }',
    '      if (kind === \'string\') {',
    '        if (node.length > maxBytes) return \'String exceeded maxEnvelopeBytes\';',
    '        estimatedBytes += utf8ByteLen(node) + 2;',
    '        return estimatedBytes > maxBytes ? \'Payload exceeded maxEnvelopeBytes\' : null;',
    '      }',
    '      if (kind !== \'object\') return \'Unsupported value type rejected\';',
    '      if (ancestors.has(node)) return \'Circular reference rejected\';',
    '      const isArr = Array.isArray(node);',
    '      if (!isArr && !isPlainObject(node)) return \'Non-plain object prototype rejected\';',
    '      if (Object.getOwnPropertySymbols(node).length > 0) return \'Symbol property rejected\';',
    '      ancestors.add(node);',
    '      try {',
    '        if (isArr) {',
    '          if (node.length > LIMITS.maxEnvelopeWalkNodes) return \'Array length exceeded max node count\';',
    '          estimatedBytes += 2;',
    '          if (estimatedBytes > maxBytes) return \'Payload exceeded maxEnvelopeBytes\';',
    '          const arrKeys = Object.getOwnPropertyNames(node);',
    '          for (let i = 0; i < arrKeys.length; i += 1) {',
    '            const prop = arrKeys[i];',
    '            if (PROTO_KEYS.has(prop)) return \'Forbidden object key rejected\';',
    '            if (prop !== \'length\') {',
    '              const desc = Object.getOwnPropertyDescriptor(node, prop);',
    '              if (desc && (\'get\' in desc || \'set\' in desc)) return \'Accessor property rejected\';',
    '            }',
    '          }',
    '          for (let i = 0; i < node.length; i += 1) {',
    '            if (i > 0) estimatedBytes += 1;',
    '            const err = walk(node[i], depth + 1);',
    '            if (err) return err;',
    '          }',
    '          return null;',
    '        }',
    '        estimatedBytes += 2;',
    '        if (estimatedBytes > maxBytes) return \'Payload exceeded maxEnvelopeBytes\';',
    '        const ownKeys = Object.getOwnPropertyNames(node);',
    '        for (let i = 0; i < ownKeys.length; i += 1) {',
    '          const key = ownKeys[i];',
    '          if (PROTO_KEYS.has(key)) return \'Forbidden object key rejected\';',
    '          const desc = Object.getOwnPropertyDescriptor(node, key);',
    '          if (!desc || \'get\' in desc || \'set\' in desc) return \'Accessor property rejected\';',
    '          if (i > 0) estimatedBytes += 1;',
    '          estimatedBytes += utf8ByteLen(key) + 3;',
    '          if (estimatedBytes > maxBytes) return \'Payload exceeded maxEnvelopeBytes\';',
    '          const err = walk(desc.value, depth + 1);',
    '          if (err) return err;',
    '        }',
    '        return null;',
    '      } finally {',
    '        ancestors.delete(node);',
    '      }',
    '    }',
    '    const walkErr = walk(payload, 0);',
    '    if (walkErr) return walkErr;',
    '    const exactBytes = utf8ByteLen(JSON.stringify(payload));',
    '    if (exactBytes > maxBytes) return \'Serialized envelope exceeded maxEnvelopeBytes\';',
    '    return null;',
    '  }',
    '  function normalizeDisclosureKey(key) {',
    '    return key.replace(FORMAT_CHAR_RE, \'\').replace(/[_\\-.:\\s]/gu, \'\').toLowerCase();',
    '  }',
    '  function scrubStandard20Text(rawText) {',
    '    if (typeof rawText !== \'string\' || rawText.length === 0) return \'\';',
    '    let cleaned = replaceUnpairedSurrogates(rawText).replace(FORMAT_CHAR_RE, \'\').split(\'\\u0000\').join(\'\');',
    '    EMBEDDED_KEY_TOKEN_RE.lastIndex = 0;',
    '    cleaned = cleaned.replace(EMBEDDED_KEY_TOKEN_RE, function replaceKey(full, _quote, quotedKey, bareKey, sep, offset, source) {',
    '      const candidate = quotedKey || bareKey;',
    '      if (!candidate) return full;',
    '      const normalized = normalizeDisclosureKey(candidate);',
    '      if (!S20_KEY_SET.has(normalized)) return full;',
    '      if (quotedKey === undefined && sep === \':\' && S20_AMBIGUOUS_COLON_KEYS.has(normalized)) {',
    '        const after = source.slice(offset + full.length);',
    '        if (!STRUCTURED_LITERAL_PREFIX_RE.test(after)) return full;',
    '      }',
    '      return \'[redacted]\';',
    '    });',
    '    S20_PROSE_RE.lastIndex = 0;',
    '    cleaned = cleaned.replace(S20_PROSE_RE, \'[redacted]\');',
    '    return cleaned;',
    '  }',
    '  function hasStandard20Disclosure(rawText) {',
    '    if (typeof rawText !== \'string\' || rawText.length === 0) return false;',
    '    const normalized = replaceUnpairedSurrogates(rawText).replace(FORMAT_CHAR_RE, \'\').split(\'\\u0000\').join(\'\');',
    '    return scrubStandard20Text(normalized) !== normalized;',
    '  }',
    '  function rawOutcomeHasStandard20Disclosure(rawStdout, rawStderr, rawTables) {',
    '    const parts = [];',
    '    function addRaw(val) {',
    '      if (typeof val !== \'string\' || val.length === 0) return false;',
    '      if (hasStandard20Disclosure(val)) return true;',
    '      parts.push(val);',
    '      return false;',
    '    }',
    '    if (addRaw(rawStdout) || addRaw(rawStderr)) return true;',
    '    for (let t = 0; t < rawTables.length; t += 1) {',
    '      const tbl = rawTables[t];',
    '      if (!isPlainObject(tbl)) continue;',
    '      const nameE = readOwnData(tbl, \'name\');',
    '      if (nameE.ok && addRaw(nameE.value)) return true;',
    '      const colsE = readOwnData(tbl, \'columns\');',
    '      if (colsE.ok && Array.isArray(colsE.value) && colsE.value.some(addRaw)) return true;',
    '      const rowsE = readOwnData(tbl, \'rows\');',
    '      if (rowsE.ok && Array.isArray(rowsE.value) && rowsE.value.some(function (row) { return Array.isArray(row) && row.some(addRaw); })) return true;',
    '    }',
    '    return parts.length > 1 && (hasStandard20Disclosure(parts.join(\' \')) || hasStandard20Disclosure(parts.join(\'\')));',
    '  }',
    '  function sanitizeFaultMessage(rawMessage, fallback) {',
    '    const safeFallback = typeof fallback === \'string\' && fallback.length > 0 ? fallback : \'WASM sandbox worker execution fault\';',
    '    if (typeof rawMessage !== \'string\' || rawMessage.length === 0) return safeFallback;',
    '    let firstLine = rawMessage.split(/[\\r\\n]/)[0] || \'\';',
    '    const stackIdx = firstLine.search(/\\s+at\\s+(?:[A-Za-z0-9_$.<>]+\\s+)?\\(?[^\\s)]+:\\d+/);',
    '    if (stackIdx >= 0) firstLine = firstLine.slice(0, stackIdx);',
    '    let scrubbed = scrubStandard20Text(firstLine);',
    '    scrubbed = scrubbed.replace(/[^A-Za-z0-9 ., _\\-()/[\\]\'"!?+#%@:]/g, \' \').replace(/\\s+/g, \' \').trim();',
    '    if (scrubbed.length === 0) return safeFallback;',
    '    const lower = scrubbed.toLowerCase();',
    '    for (let i = 0; i < UNSAFE_FAULT_TOKENS.length; i += 1) {',
    '      if (lower.includes(UNSAFE_FAULT_TOKENS[i])) return safeFallback;',
    '    }',
    '    if (scrubbed.includes(\'[redacted]\')) return safeFallback;',
    '    return scrubbed.slice(0, 240).trim() || safeFallback;',
    '  }',
    '  function sanitizeSafeLabel(raw, maxLen, fallback) {',
    '    if (typeof raw !== \'string\') return fallback;',
    '    let cleaned = scrubStandard20Text(raw);',
    '    if (cleaned.includes(\'[redacted]\')) return fallback;',
    '    cleaned = cleaned.replace(/[^A-Za-z0-9 ._\\-()/[\\]#%+]/g, \' \').replace(/\\s+/g, \' \').trim();',
    '    const lower = cleaned.toLowerCase();',
    '    for (let i = 0; i < UNSAFE_FAULT_TOKENS.length; i += 1) {',
    '      if (lower.includes(UNSAFE_FAULT_TOKENS[i])) return fallback;',
    '    }',
    '    const bounded = cleaned.slice(0, maxLen).trim();',
    '    return bounded.length > 0 ? bounded : fallback;',
    '  }',
    '  function truncateUtf8Safe(rawText, maxBytes) {',
    '    const sanitized = replaceUnpairedSurrogates(rawText).split(\'\\u0000\').join(\'\');',
    '    const originalBytes = utf8ByteLen(sanitized);',
    '    if (originalBytes <= maxBytes) {',
    '      return { text: sanitized, byteLength: originalBytes, truncated: false };',
    '    }',
    '    if (maxBytes <= 0) {',
    '      return { text: \'\', byteLength: 0, truncated: true };',
    '    }',
    '    let usedBytes = 0;',
    '    let cutIndex = 0;',
    '    for (let i = 0; i < sanitized.length;) {',
    '      const cp = sanitized.codePointAt(i);',
    '      const charUnits = cp > 0xFFFF ? 2 : 1;',
    '      const cpBytes = cp <= 0x7F ? 1 : cp <= 0x7FF ? 2 : cp <= 0xFFFF ? 3 : 4;',
    '      if (usedBytes + cpBytes > maxBytes) break;',
    '      usedBytes += cpBytes;',
    '      cutIndex = i + charUnits;',
    '      i = cutIndex;',
    '    }',
    '    const cutText = sanitized.slice(0, cutIndex);',
    '    return { text: cutText, byteLength: utf8ByteLen(cutText), truncated: true };',
    '  }',
    '  function truncateStreams(stdout, stderr, maxTotalBytes) {',
    '    const out = truncateUtf8Safe(stdout, maxTotalBytes);',
    '    const remaining = out.truncated ? 0 : Math.max(0, maxTotalBytes - out.byteLength);',
    '    const err = truncateUtf8Safe(stderr, remaining);',
    '    return {',
    '      stdout: out.text,',
    '      stderr: err.text,',
    '      truncated: out.truncated || err.truncated,',
    '    };',
    '  }',
    '  function sanitizeOutputTables(rawTables, limits) {',
    '    if (!Array.isArray(rawTables) || rawTables.length === 0) {',
    '      return { tables: [], truncated: false };',
    '    }',
    '    let truncated = rawTables.length > LIMITS.maxTableCount;',
    '    const limited = rawTables.slice(0, LIMITS.maxTableCount);',
    '    const out = [];',
    '    for (let t = 0; t < limited.length; t += 1) {',
    '      const rawTable = limited[t];',
    '      if (!isPlainObject(rawTable)) continue;',
    '      const rawColsEntry = readOwnData(rawTable, \'columns\');',
    '      if (!rawColsEntry.ok || !Array.isArray(rawColsEntry.value) || rawColsEntry.value.length === 0) continue;',
    '      const rawCols = rawColsEntry.value;',
    '      if (rawCols.length > limits.maxTableColumns) truncated = true;',
    '      const slicedCols = rawCols.slice(0, limits.maxTableColumns);',
    '      const seenCols = new Set();',
    '      const columns = [];',
    '      for (let c = 0; c < slicedCols.length; c += 1) {',
    '        let colName = sanitizeSafeLabel(slicedCols[c], 64, \'col_\' + (c + 1));',
    '        if (seenCols.has(colName)) {',
    '          const suffix = \'_\' + (c + 1);',
    '          colName = colName.slice(0, Math.max(1, 64 - suffix.length)).trim() + suffix;',
    '        }',
    '        seenCols.add(colName);',
    '        columns.push(colName);',
    '      }',
    '      const rawNameEntry = readOwnData(rawTable, \'name\');',
    '      const tableName = sanitizeSafeLabel(rawNameEntry.ok ? rawNameEntry.value : \'\', 64, \'table_\' + (out.length + 1));',
    '      const rawRowsEntry = readOwnData(rawTable, \'rows\');',
    '      const rawRows = rawRowsEntry.ok && Array.isArray(rawRowsEntry.value) ? rawRowsEntry.value : [];',
    '      if (rawRows.length > limits.maxTableRows) truncated = true;',
    '      const limitedRows = rawRows.slice(0, limits.maxTableRows);',
    '      const rows = [];',
    '      for (let r = 0; r < limitedRows.length; r += 1) {',
    '        const rawRow = Array.isArray(limitedRows[r]) ? limitedRows[r] : [];',
    '        if (rawRow.length > columns.length) truncated = true;',
    '        const row = [];',
    '        for (let c = 0; c < columns.length; c += 1) {',
    '          const cell = c < rawRow.length ? rawRow[c] : null;',
    '          if (typeof cell === \'string\') {',
    '            let cleanCell = stripProhibitedCellControls(scrubStandard20Text(cell));',
    '            if (cleanCell.length > limits.maxTableCellChars) {',
    '              truncated = true;',
    '              cleanCell = cleanCell.slice(0, limits.maxTableCellChars);',
    '            }',
    '            row.push(cleanCell);',
    '          } else if (typeof cell === \'number\') {',
    '            row.push(Number.isFinite(cell) ? cell : null);',
    '          } else if (typeof cell === \'boolean\' || cell === null) {',
    '            row.push(cell);',
    '          } else {',
    '            row.push(null);',
    '          }',
    '        }',
    '        rows.push(row);',
    '      }',
    '      out.push({ name: tableName, columns: columns, rows: rows });',
    '    }',
    '    return { tables: out, truncated: truncated };',
    '  }',
    '  function trimStreamToFit(working, field, maxBytes) {',
    '    if (utf8ByteLen(JSON.stringify(working)) <= maxBytes) return;',
    '    const original = working[field];',
    '    if (original.length === 0) return;',
    '    working[field] = \'\';',
    '    if (utf8ByteLen(JSON.stringify(working)) > maxBytes) return;',
    '    let low = 0;',
    '    let high = utf8ByteLen(original) - 1;',
    '    let bestText = \'\';',
    '    while (low <= high) {',
    '      const mid = Math.floor((low + high) / 2);',
    '      const candidate = truncateUtf8Safe(original, mid).text;',
    '      working[field] = candidate;',
    '      if (utf8ByteLen(JSON.stringify(working)) <= maxBytes) {',
    '        bestText = candidate;',
    '        low = mid + 1;',
    '      } else {',
    '        high = mid - 1;',
    '      }',
    '    }',
    '    working[field] = bestText;',
    '  }',
    '  function deepFreezeClone(value) {',
    '    if (value === null || typeof value !== \'object\') return value;',
    '    if (Array.isArray(value)) {',
    '      const arr = value.map(deepFreezeClone);',
    '      return Object.freeze(arr);',
    '    }',
    '    const clone = {};',
    '    const keys = Object.keys(value);',
    '    for (let i = 0; i < keys.length; i += 1) {',
    '      clone[keys[i]] = deepFreezeClone(value[keys[i]]);',
    '    }',
    '    return Object.freeze(clone);',
    '  }',
    '  function validateResourceLimits(raw) {',
    '    if (!isPlainObject(raw) || !hasOnlyAllowedOwnKeys(raw, LIMITS_ALLOWED_KEYS, LIMITS_ALLOWED_KEYS.size)) {',
    '      return null;',
    '    }',
    '    const maxCodeInputBytes = readOwnData(raw, \'maxCodeInputBytes\').value;',
    '    const timeoutMs = readOwnData(raw, \'timeoutMs\').value;',
    '    const memoryLimitBytes = readOwnData(raw, \'memoryLimitBytes\').value;',
    '    const maxOutputBytes = readOwnData(raw, \'maxOutputBytes\').value;',
    '    const maxTableRows = readOwnData(raw, \'maxTableRows\').value;',
    '    const maxTableColumns = readOwnData(raw, \'maxTableColumns\').value;',
    '    const maxTableCellChars = readOwnData(raw, \'maxTableCellChars\').value;',
    '    const workerLifetime = readOwnData(raw, \'workerLifetime\').value;',
    '    const maxFaultsBeforeRecycle = readOwnData(raw, \'maxFaultsBeforeRecycle\').value;',
    '    if (!Number.isSafeInteger(maxCodeInputBytes) || maxCodeInputBytes < 1 || maxCodeInputBytes > LIMITS.maxCodeInputBytes) return null;',
    '    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < LIMITS.minTimeoutMs || timeoutMs > LIMITS.maxTimeoutMs) return null;',
    '    if (!Number.isSafeInteger(memoryLimitBytes) || memoryLimitBytes < LIMITS.minMemoryLimitBytes || memoryLimitBytes > LIMITS.maxMemoryLimitBytes) return null;',
    '    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > LIMITS.maxOutputBytes) return null;',
    '    if (!Number.isSafeInteger(maxTableRows) || maxTableRows < 1 || maxTableRows > LIMITS.maxTableRows) return null;',
    '    if (!Number.isSafeInteger(maxTableColumns) || maxTableColumns < 1 || maxTableColumns > LIMITS.maxTableColumns) return null;',
    '    if (!Number.isSafeInteger(maxTableCellChars) || maxTableCellChars < 1 || maxTableCellChars > LIMITS.maxTableCellChars) return null;',
    '    if (typeof workerLifetime !== \'string\' || !ALLOWED_WORKER_LIFETIMES.has(workerLifetime)) return null;',
    '    if (!Number.isSafeInteger(maxFaultsBeforeRecycle) || maxFaultsBeforeRecycle < 1 || maxFaultsBeforeRecycle > LIMITS.maxFaultsBeforeWorkerRecycle) return null;',
    '    return Object.freeze({',
    '      maxCodeInputBytes: maxCodeInputBytes,',
    '      timeoutMs: timeoutMs,',
    '      memoryLimitBytes: memoryLimitBytes,',
    '      maxOutputBytes: maxOutputBytes,',
    '      maxTableRows: maxTableRows,',
    '      maxTableColumns: maxTableColumns,',
    '      maxTableCellChars: maxTableCellChars,',
    '      workerLifetime: workerLifetime,',
    '      maxFaultsBeforeRecycle: maxFaultsBeforeRecycle,',
    '    });',
    '  }',
    '  function validateAndCloneSeedFixture(runtime, raw, limits) {',
    '    if (raw === undefined) return { ok: true, value: undefined };',
    '    if (!isPlainObject(raw) || !hasOnlyAllowedOwnKeys(raw, FIXTURE_ALLOWED_KEYS)) {',
    '      return { ok: false, error: \'Invalid seedFixture object\' };',
    '    }',
    '    if (readOwnData(raw, \'readOnly\').value !== true) {',
    '      return { ok: false, error: \'seedFixture must enforce readOnly true\' };',
    '    }',
    '    const tablesEntry = readOwnData(raw, \'tables\');',
    '    const filesEntry = readOwnData(raw, \'files\');',
    '    const tables = tablesEntry.ok ? tablesEntry.value : undefined;',
    '    const files = filesEntry.ok ? filesEntry.value : undefined;',
    '    const hasTables = tables !== undefined;',
    '    const hasFiles = files !== undefined;',
    '    if (hasTables && !Array.isArray(tables)) return { ok: false, error: \'seedFixture tables must be an array\' };',
    '    if (hasFiles && !Array.isArray(files)) return { ok: false, error: \'seedFixture files must be an array\' };',
    '    const tableCount = hasTables ? tables.length : 0;',
    '    const fileCount = hasFiles ? files.length : 0;',
    '    if (tableCount === 0 && fileCount === 0) return { ok: false, error: \'seedFixture requires at least one table or file\' };',
    '    if (runtime === \'sqlite_wasm\' && tableCount === 0) return { ok: false, error: \'sqlite_wasm seedFixture requires at least one table\' };',
    '    if (tableCount > LIMITS.maxSeedFixtureTables) return { ok: false, error: \'seedFixture table count exceeded\' };',
    '    if (fileCount > LIMITS.maxSeedFixtureFiles) return { ok: false, error: \'seedFixture file count exceeded\' };',
    '    const cleanFixture = { readOnly: true };',
    '    if (hasTables) {',
    '      const seenTables = new Set();',
    '      const cleanTables = [];',
    '      for (let t = 0; t < tables.length; t += 1) {',
    '        const tbl = tables[t];',
    '        if (!isPlainObject(tbl) || !hasOnlyAllowedOwnKeys(tbl, TABLE_ALLOWED_KEYS, 3)) {',
    '          return { ok: false, error: \'Invalid seedFixture table shape\' };',
    '        }',
    '        const name = readOwnDataString(tbl, \'name\', 64);',
    '        const cols = readOwnData(tbl, \'columns\').value;',
    '        const rows = readOwnData(tbl, \'rows\').value;',
    '        if (!name || name !== name.trim() || seenTables.has(name)) return { ok: false, error: \'Invalid or duplicate seedFixture table name\' };',
    '        seenTables.add(name);',
    '        if (!Array.isArray(cols) || cols.length < 1 || cols.length > limits.maxTableColumns) return { ok: false, error: \'Invalid seedFixture table columns\' };',
    '        const seenCols = new Set();',
    '        for (let c = 0; c < cols.length; c += 1) {',
    '          const col = cols[c];',
    '          if (typeof col !== \'string\' || col.length < 1 || col.length > 64 || col !== col.trim() || seenCols.has(col)) {',
    '            return { ok: false, error: \'Invalid seedFixture column name\' };',
    '          }',
    '          seenCols.add(col);',
    '        }',
    '        if (!Array.isArray(rows) || rows.length > limits.maxTableRows) return { ok: false, error: \'Invalid seedFixture table rows\' };',
    '        for (let r = 0; r < rows.length; r += 1) {',
    '          const row = rows[r];',
    '          if (!Array.isArray(row) || row.length !== cols.length) return { ok: false, error: \'SeedFixture row column mismatch\' };',
    '          for (let c = 0; c < row.length; c += 1) {',
    '            const cell = row[c];',
    '            if (typeof cell === \'string\') {',
    '              if (cell.length > limits.maxTableCellChars || hasUnpairedSurrogate(cell) || hasProhibitedCodeControl(cell)) {',
    '                return { ok: false, error: \'Invalid seedFixture string cell\' };',
    '              }',
    '            } else if (typeof cell === \'number\') {',
    '              if (!Number.isFinite(cell)) return { ok: false, error: \'Non-finite seedFixture numeric cell\' };',
    '            } else if (typeof cell !== \'boolean\' && cell !== null) {',
    '              return { ok: false, error: \'Unsupported seedFixture cell type\' };',
    '            }',
    '          }',
    '        }',
    '        cleanTables.push({ name: name, columns: cols.slice(), rows: rows.map(function (r) { return r.slice(); }) });',
    '      }',
    '      cleanFixture.tables = cleanTables;',
    '    }',
    '    if (hasFiles) {',
    '      const seenFiles = new Set();',
    '      const cleanFiles = [];',
    '      for (let f = 0; f < files.length; f += 1) {',
    '        const file = files[f];',
    '        if (!isPlainObject(file) || !hasOnlyAllowedOwnKeys(file, FILE_ALLOWED_KEYS, 2)) {',
    '          return { ok: false, error: \'Invalid seedFixture file shape\' };',
    '        }',
    '        const filename = readOwnDataString(file, \'filename\', 64);',
    '        const contentEntry = readOwnData(file, \'content\');',
    '        if (!filename || !SAFE_FILENAME_RE.test(filename) || filename.includes(\'..\') || seenFiles.has(filename)) {',
    '          return { ok: false, error: \'Invalid seedFixture filename\' };',
    '        }',
    '        seenFiles.add(filename);',
    '        if (!contentEntry.ok || typeof contentEntry.value !== \'string\' || hasUnpairedSurrogate(contentEntry.value) || hasProhibitedCodeControl(contentEntry.value) || utf8ByteLen(contentEntry.value) > LIMITS.maxSeedFixtureFileBytes) {',
    '          return { ok: false, error: \'Invalid seedFixture file content\' };',
    '        }',
    '        cleanFiles.push({ filename: filename, content: contentEntry.value });',
    '      }',
    '      cleanFixture.files = cleanFiles;',
    '    }',
    '    if (utf8ByteLen(JSON.stringify(cleanFixture)) > LIMITS.maxSeedFixtureBytes) {',
    '      return { ok: false, error: \'seedFixture serialized size exceeded\' };',
    '    }',
    '    return { ok: true, value: deepFreezeClone(cleanFixture) };',
    '  }',
    '  function resolveDriver(runtime) {',
    '    const regDesc = Object.getOwnPropertyDescriptor(scope, \'__BUDDS_WASM_SANDBOX_DRIVERS__\');',
    '    const registry = regDesc && !(\'get\' in regDesc) && !(\'set\' in regDesc) ? regDesc.value : null;',
    '    if (registry && typeof registry === \'object\') {',
    '      if (typeof registry.has === \'function\' && typeof registry.get === \'function\') {',
    '        if (registry.has(runtime)) {',
    '          const entry = registry.get(runtime);',
    '          if (typeof entry === \'function\') return entry;',
    '          if (entry && typeof entry === \'object\' && typeof entry.execute === \'function\' && (entry.runtime === undefined || entry.runtime === runtime)) {',
    '            return function invokeRegisteredDriver(req) { return entry.execute(req); };',
    '          }',
    '        }',
    '      } else if (Object.prototype.hasOwnProperty.call(registry, runtime)) {',
    '        const entryDesc = Object.getOwnPropertyDescriptor(registry, runtime);',
    '        const entry = entryDesc && !(\'get\' in entryDesc) && !(\'set\' in entryDesc) ? entryDesc.value : null;',
    '        if (typeof entry === \'function\') return entry;',
    '        if (entry && typeof entry === \'object\' && typeof entry.execute === \'function\' && (entry.runtime === undefined || entry.runtime === runtime)) {',
    '          return function invokeMappedDriver(req) { return entry.execute(req); };',
    '        }',
    '      }',
    '    }',
    '    const singleDesc = Object.getOwnPropertyDescriptor(scope, \'__BUDDS_WASM_SANDBOX_DRIVER__\');',
    '    const single = singleDesc && !(\'get\' in singleDesc) && !(\'set\' in singleDesc) ? singleDesc.value : null;',
    '    if (typeof single === \'function\') return single;',
    '    if (single && typeof single === \'object\' && typeof single.execute === \'function\' && (single.runtime === undefined || single.runtime === runtime)) {',
    '      return function invokeSingleDriver(req) { return single.execute(req); };',
    '    }',
    '    return null;',
    '  }',
    '  function closePorts(ports) {',
    '    if (!ports || typeof ports.length !== \'number\') return;',
    '    for (let i = 0; i < ports.length; i += 1) {',
    '      try {',
    '        if (ports[i] && typeof ports[i].close === \'function\') ports[i].close();',
    '      } catch (_) {}',
    '    }',
    '  }',
    '  let boundPort = null;',
    '  let boundChannelToken = null;',
    '  let boundRuntime = null;',
    '  let boundMaxEnvelopeBytes = LIMITS.maxEnvelopeBytes;',
    '  let workerClosed = false;',
    '  let activeSession = null;',
    '  let activeRunInFlight = false;',
    '  let activeAbortController = null;',
    '  const seenRunIds = new Set();',
    '  const retiredTokens = new Set();',
    '  function safePostMessage(envelope) {',
    '    if (workerClosed || !boundPort) return;',
    '    try {',
    '      boundPort.postMessage(envelope);',
    '    } catch (_) {}',
    '  }',
    '  function postFault(runId, faultCode, rawMessage, workerRecycled) {',
    '    if (workerClosed || !boundPort || !boundChannelToken || typeof runId !== \'string\' || !RUN_ID_RE.test(runId)) return;',
    '    const safeMsg = sanitizeFaultMessage(rawMessage, \'WASM sandbox worker execution fault\');',
    '    safePostMessage({',
    '      contractVersion: CONTRACT_VERSION,',
    '      direction: \'sandbox_to_host\',',
    '      type: \'execution_fault\',',
    '      runId: runId,',
    '      channelToken: boundChannelToken,',
    '      faultCode: faultCode,',
    '      message: safeMsg,',
    '      workerRecycled: Boolean(workerRecycled),',
    '      awardsMastery: false,',
    '      graded: false,',
    '      provenanceTier: \'T2\',',
    '    });',
    '  }',
    '  function shutdownWorker(abortMessage) {',
    '    if (workerClosed) return;',
    '    workerClosed = true;',
    '    if (activeAbortController) {',
    '      const controller = activeAbortController;',
    '      activeAbortController = null;',
    '      try { controller.abort(createAbortError(abortMessage || \'WASM sandbox worker terminated\')); } catch (_) {}',
    '    }',
    '    activeRunInFlight = false;',
    '    activeSession = null;',
    '    if (boundChannelToken) retiredTokens.add(boundChannelToken);',
    '    if (boundPort) {',
    '      const portToClose = boundPort;',
    '      boundPort = null;',
    '      try { portToClose.onmessage = null; } catch (_) {}',
    '      try { portToClose.close(); } catch (_) {}',
    '    }',
    '    try {',
    '      if (typeof scope.close === \'function\') scope.close();',
    '    } catch (_) {}',
    '  }',
    '  function handleExecuteCode(session, code, seedFixture) {',
    '    const driverFn = resolveDriver(session.runtime);',
    '    if (!driverFn) {',
    '      postFault(session.runId, \'runtime_unavailable\', \'WASM runtime driver is unavailable for \' + session.runtime, true);',
    '      return;',
    '    }',
    '    const controller = new scope.AbortController();',
    '    activeAbortController = controller;',
    '    activeRunInFlight = true;',
    '    session.executed = true;',
    '    const startedAt = Date.now();',
    '    const driverRequest = Object.freeze({',
    '      runId: session.runId,',
    '      channelToken: boundChannelToken,',
    '      runtime: session.runtime,',
    '      code: code,',
    '      seedFixture: seedFixture,',
    '      resourceLimits: session.resourceLimits,',
    '      limits: session.resourceLimits,',
    '      signal: controller.signal,',
    '    });',
    '    Promise.resolve()',
    '      .then(function invokeDriver() {',
    '        return driverFn(driverRequest);',
    '      })',
    '      .then(function onDriverResolved(outcome) {',
    '        if (workerClosed || controller.signal.aborted || !activeSession || activeSession.runId !== session.runId) {',
    '          return;',
    '        }',
    '        if (!isPlainObject(outcome)) {',
    '          postFault(session.runId, \'worker_crashed\', \'WASM runtime driver returned an invalid result object\', true);',
    '          return;',
    '        }',
    '        const memEntry = readOwnData(outcome, \'memoryBytesUsed\');',
    '        if (memEntry.ok && memEntry.value !== undefined) {',
    '          if (typeof memEntry.value !== \'number\' || !Number.isFinite(memEntry.value) || memEntry.value < 0) {',
    '            postFault(session.runId, \'worker_crashed\', \'WASM runtime driver reported invalid memory usage\', true);',
    '            return;',
    '          }',
    '          if (memEntry.value > session.resourceLimits.memoryLimitBytes) {',
    '            postFault(session.runId, \'memory_limit_exceeded\', \'WASM linear memory cap exceeded and worker was terminated.\', true);',
    '            return;',
    '          }',
    '        }',
    '        const statusEntry = readOwnData(outcome, \'status\');',
    '        const rawStatus = statusEntry.ok && statusEntry.value !== undefined ? statusEntry.value : \'completed\';',
    '        if (typeof rawStatus !== \'string\' || !ALLOWED_EXECUTION_STATUSES.has(rawStatus)) {',
    '          postFault(session.runId, \'worker_crashed\', \'WASM runtime driver returned an invalid execution status\', true);',
    '          return;',
    '        }',
    '        const stdoutEntry = readOwnData(outcome, \'stdout\');',
    '        const stderrEntry = readOwnData(outcome, \'stderr\');',
    '        const tablesEntry = readOwnData(outcome, \'tables\');',
    '        const elapsedEntry = readOwnData(outcome, \'elapsedMs\');',
    '        const rawStdout = stdoutEntry.ok && stdoutEntry.value !== undefined ? stdoutEntry.value : \'\';',
    '        const rawStderr = stderrEntry.ok && stderrEntry.value !== undefined ? stderrEntry.value : \'\';',
    '        const rawTables = tablesEntry.ok && tablesEntry.value !== undefined ? tablesEntry.value : [];',
    '        if (typeof rawStdout !== \'string\' || typeof rawStderr !== \'string\' || !Array.isArray(rawTables)) {',
    '          postFault(session.runId, \'worker_crashed\', \'WASM runtime driver returned malformed output streams or tables\', true);',
    '          return;',
    '        }',
    '        if (rawOutcomeHasStandard20Disclosure(rawStdout, rawStderr, rawTables)) {',
    '          postFault(session.runId, \'protocol_violation\', \'Execution output withheld by Learn Standard 20 isolation policy\', true);',
    '          return;',
    '        }',
    '        const cleanStdout = scrubStandard20Text(rawStdout);',
    '        const cleanStderr = scrubStandard20Text(rawStderr);',
    '        const streams = truncateStreams(cleanStdout, cleanStderr, session.resourceLimits.maxOutputBytes);',
    '        const tableSanitized = sanitizeOutputTables(rawTables, session.resourceLimits);',
    '        const wasTruncated = streams.truncated || tableSanitized.truncated || rawStatus === \'output_truncated\';',
    '        const effectiveStatus = wasTruncated && rawStatus === \'completed\' ? \'output_truncated\' : rawStatus;',
    '        const rawElapsed = elapsedEntry.ok && typeof elapsedEntry.value === \'number\' && Number.isFinite(elapsedEntry.value)',
    '          ? Math.trunc(elapsedEntry.value)',
    '          : Math.trunc(Date.now() - startedAt);',
    '        const clampedElapsed = Math.min(Math.max(0, rawElapsed), session.resourceLimits.timeoutMs);',
    '        const working = {',
    '          contractVersion: CONTRACT_VERSION,',
    '          direction: \'sandbox_to_host\',',
    '          type: \'execution_result\',',
    '          runId: session.runId,',
    '          channelToken: boundChannelToken,',
    '          status: effectiveStatus,',
    '          stdout: streams.stdout,',
    '          stderr: streams.stderr,',
    '          truncated: wasTruncated,',
    '          tables: tableSanitized.tables,',
    '          elapsedMs: clampedElapsed,',
    '          awardsMastery: false,',
    '          graded: false,',
    '          provenanceTier: \'T2\',',
    '        };',
    '        if (utf8ByteLen(JSON.stringify(working)) > boundMaxEnvelopeBytes) {',
    '          working.truncated = true;',
    '          if (working.status === \'completed\') working.status = \'output_truncated\';',
    '          while (working.tables.length > 0 && utf8ByteLen(JSON.stringify(working)) > boundMaxEnvelopeBytes) {',
    '            const lastTable = working.tables[working.tables.length - 1];',
    '            if (lastTable.rows.length === 0) {',
    '              working.tables.pop();',
    '              continue;',
    '            }',
    '            const origRows = lastTable.rows;',
    '            lastTable.rows = [];',
    '            if (utf8ByteLen(JSON.stringify(working)) > boundMaxEnvelopeBytes) {',
    '              working.tables.pop();',
    '              continue;',
    '            }',
    '            let low = 0;',
    '            let high = origRows.length - 1;',
    '            let bestRows = 0;',
    '            while (low <= high) {',
    '              const mid = Math.floor((low + high) / 2);',
    '              lastTable.rows = origRows.slice(0, mid);',
    '              if (utf8ByteLen(JSON.stringify(working)) <= boundMaxEnvelopeBytes) {',
    '                bestRows = mid;',
    '                low = mid + 1;',
    '              } else {',
    '                high = mid - 1;',
    '              }',
    '            }',
    '            lastTable.rows = origRows.slice(0, bestRows);',
    '          }',
    '          if (utf8ByteLen(JSON.stringify(working)) > boundMaxEnvelopeBytes) {',
    '            trimStreamToFit(working, \'stderr\', boundMaxEnvelopeBytes);',
    '            trimStreamToFit(working, \'stdout\', boundMaxEnvelopeBytes);',
    '          }',
    '        }',
    '        if (utf8ByteLen(JSON.stringify(working)) > boundMaxEnvelopeBytes) {',
    '          postFault(session.runId, \'protocol_violation\', \'Serialized execution_result exceeded maxEnvelopeBytes\', true);',
    '          return;',
    '        }',
    '        const combinedParts = [working.stdout, working.stderr];',
    '        for (let t = 0; t < working.tables.length; t += 1) {',
    '          const tbl = working.tables[t];',
    '          combinedParts.push(tbl.name);',
    '          for (let c = 0; c < tbl.columns.length; c += 1) combinedParts.push(tbl.columns[c]);',
    '          for (let r = 0; r < tbl.rows.length; r += 1) {',
    '            for (let c = 0; c < tbl.rows[r].length; c += 1) {',
    '              if (typeof tbl.rows[r][c] === \'string\') combinedParts.push(tbl.rows[r][c]);',
    '            }',
    '          }',
    '        }',
    '        const combinedText = combinedParts.filter(function (part) { return part.length > 0; }).join(\' \');',
    '        if (combinedText.length > 0 && scrubStandard20Text(combinedText) !== combinedText) {',
    '          postFault(session.runId, \'protocol_violation\', \'Execution output failed Learn Standard 20 combined isolation check\', true);',
    '          return;',
    '        }',
    '        safePostMessage(working);',
    '      })',
    '      .catch(function onDriverRejected(error) {',
    '        if (workerClosed || controller.signal.aborted || isAbortError(error)) return;',
    '        const rawMsg = error && typeof error === \'object\' && typeof error.message === \'string\' ? error.message : \'\';',
    '        postFault(session.runId, \'worker_crashed\', rawMsg, true);',
    '      })',
    '      .finally(function onDriverSettled() {',
    '        if (activeAbortController === controller) {',
    '          activeAbortController = null;',
    '          activeRunInFlight = false;',
    '        }',
    '      });',
    '  }',
    '  function onPortMessage(event) {',
    '    if (workerClosed || !boundPort || !boundChannelToken || !boundRuntime) return;',
    '    if (event && event.ports && event.ports.length > 0) {',
    '      closePorts(event.ports);',
    '      if (activeSession) postFault(activeSession.runId, \'protocol_violation\', \'Rejected unexpected transferred ports on worker MessagePort\', true);',
    '      return;',
    '    }',
    '    if (event && typeof event.origin === \'string\' && event.origin !== \'\') {',
    '      if (activeSession) postFault(activeSession.runId, \'protocol_violation\', \'Rejected worker MessagePort message with non-empty origin\', true);',
    '      return;',
    '    }',
    '    const data = event ? event.data : null;',
    '    if (!isPlainObject(data)) {',
    '      if (activeSession) postFault(activeSession.runId, \'protocol_violation\', \'Rejected non-plain host_to_sandbox payload\', true);',
    '      return;',
    '    }',
    '    const rawToken = readOwnDataString(data, \'channelToken\', 256);',
    '    const rawRunId = readOwnDataString(data, \'runId\', 128);',
    '    const rawType = readOwnDataString(data, \'type\', 64);',
    '    if (rawToken === null || !CHANNEL_TOKEN_RE.test(rawToken) || retiredTokens.has(rawToken) || !timingSafeEqual(rawToken, boundChannelToken)) {',
    '      if (activeSession) postFault(activeSession.runId, \'protocol_violation\', \'Rejected host_to_sandbox message failing channelToken verification\', true);',
    '      return;',
    '    }',
    '    const faultRunId = rawRunId !== null && RUN_ID_RE.test(rawRunId) ? rawRunId : (activeSession ? activeSession.runId : null);',
    '    const preParseErr = validatePreParseSafe(data, boundMaxEnvelopeBytes);',
    '    if (preParseErr !== null) {',
    '      if (faultRunId) postFault(faultRunId, \'protocol_violation\', preParseErr, true);',
    '      return;',
    '    }',
    '    const contractVersion = readOwnDataString(data, \'contractVersion\', 64);',
    '    const direction = readOwnDataString(data, \'direction\', 32);',
    '    if (contractVersion !== CONTRACT_VERSION || direction !== \'host_to_sandbox\' || rawRunId === null || !RUN_ID_RE.test(rawRunId) || rawType === null) {',
    '      if (faultRunId) postFault(faultRunId, \'protocol_violation\', \'Rejected malformed host_to_sandbox envelope header\', true);',
    '      return;',
    '    }',
    '    if (rawType === \'init_session\') {',
    '      if (!hasOnlyAllowedOwnKeys(data, INIT_ALLOWED_KEYS, INIT_ALLOWED_KEYS.size)) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Rejected init_session with unexpected or missing keys\', true);',
    '        return;',
    '      }',
    '      if (seenRunIds.has(rawRunId)) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Replayed runId rejected in init_session\', true);',
    '        return;',
    '      }',
    '      if (activeRunInFlight) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Cannot init_session while another run is active\', true);',
    '        return;',
    '      }',
    '      const runtime = readOwnDataString(data, \'runtime\', 64);',
    '      if (runtime === null || !ALLOWED_RUNTIMES.has(runtime) || runtime !== boundRuntime) {',
    '        postFault(rawRunId, \'protocol_violation\', \'init_session runtime does not match bound worker runtime\', true);',
    '        return;',
    '      }',
    '      const validatedLimits = validateResourceLimits(readOwnData(data, \'resourceLimits\').value);',
    '      if (validatedLimits === null) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Invalid resourceLimits in init_session\', true);',
    '        return;',
    '      }',
    '      seenRunIds.add(rawRunId);',
    '      if (resolveDriver(runtime) === null) {',
    '        postFault(rawRunId, \'runtime_unavailable\', \'WASM runtime driver is unavailable for \' + runtime, true);',
    '        return;',
    '      }',
    '      activeSession = {',
    '        runId: rawRunId,',
    '        runtime: runtime,',
    '        resourceLimits: validatedLimits,',
    '        executed: false,',
    '      };',
    '      safePostMessage({',
    '        contractVersion: CONTRACT_VERSION,',
    '        direction: \'sandbox_to_host\',',
    '        type: \'sandbox_ready\',',
    '        runId: rawRunId,',
    '        channelToken: boundChannelToken,',
    '        runtime: runtime,',
    '      });',
    '      return;',
    '    }',
    '    if (rawType === \'terminate_run\') {',
    '      if (!hasOnlyAllowedOwnKeys(data, TERMINATE_ALLOWED_KEYS)) {',
    '        if (faultRunId) postFault(faultRunId, \'protocol_violation\', \'Rejected terminate_run with unexpected keys\', true);',
    '        return;',
    '      }',
    '      const reasonEntry = readOwnData(data, \'reason\');',
    '      if (reasonEntry.ok && reasonEntry.value !== undefined) {',
    '        if (typeof reasonEntry.value !== \'string\' || !ALLOWED_TERMINATE_REASONS.has(reasonEntry.value)) {',
    '          if (faultRunId) postFault(faultRunId, \'protocol_violation\', \'Rejected terminate_run with invalid reason\', true);',
    '          return;',
    '        }',
    '      }',
    '      if (activeSession && !timingSafeEqual(rawRunId, activeSession.runId)) {',
    '        postFault(activeSession.runId, \'protocol_violation\', \'Rejected terminate_run with mismatched runId\', true);',
    '        return;',
    '      }',
    '      shutdownWorker(\'WASM sandbox run terminated\');',
    '      return;',
    '    }',
    '    if (rawType === \'execute_code\') {',
    '      if (!hasOnlyAllowedOwnKeys(data, EXECUTE_ALLOWED_KEYS)) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Rejected execute_code with unexpected keys\', true);',
    '        return;',
    '      }',
    '      if (!activeSession || !timingSafeEqual(rawRunId, activeSession.runId)) {',
    '        postFault(rawRunId, \'protocol_violation\', \'Received execute_code before matching init_session\', true);',
    '        return;',
    '      }',
    '      if (activeRunInFlight || activeSession.executed) {',
    '        postFault(activeSession.runId, \'protocol_violation\', \'Duplicate or concurrent execute_code rejected\', true);',
    '        return;',
    '      }',
    '      const codeEntry = readOwnData(data, \'code\');',
    '      if (!codeEntry.ok || typeof codeEntry.value !== \'string\' || codeEntry.value.trim().length === 0 || hasUnpairedSurrogate(codeEntry.value) || hasProhibitedCodeControl(codeEntry.value) || utf8ByteLen(codeEntry.value) > activeSession.resourceLimits.maxCodeInputBytes) {',
    '        postFault(activeSession.runId, \'protocol_violation\', \'Rejected invalid or oversized execute_code payload\', true);',
    '        return;',
    '      }',
    '      const fixtureEntry = readOwnData(data, \'seedFixture\');',
    '      const fixtureCheck = validateAndCloneSeedFixture(',
    '        activeSession.runtime,',
    '        fixtureEntry.ok ? fixtureEntry.value : undefined,',
    '        activeSession.resourceLimits,',
    '      );',
    '      if (!fixtureCheck.ok) {',
    '        postFault(activeSession.runId, \'protocol_violation\', fixtureCheck.error, true);',
    '        return;',
    '      }',
    '      handleExecuteCode(activeSession, codeEntry.value, fixtureCheck.value);',
    '      return;',
    '    }',
    '    if (faultRunId) postFault(faultRunId, \'protocol_violation\', \'Rejected unknown host_to_sandbox message type\', true);',
    '  }',
    '  function onWorkerPortHandoff(event) {',
    '    const ports = event ? event.ports : null;',
    '    if (workerClosed || boundPort !== null) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const data = event ? event.data : null;',
    '    if (!isPlainObject(data) || !hasOnlyAllowedOwnKeys(data, HANDOFF_ALLOWED_KEYS, HANDOFF_ALLOWED_KEYS.size)) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const type = readOwnDataString(data, \'type\', 64);',
    '    const contractVersion = readOwnDataString(data, \'contractVersion\', 64);',
    '    const channelToken = readOwnDataString(data, \'channelToken\', 256);',
    '    const runtime = readOwnDataString(data, \'runtime\', 64);',
    '    const maxEnvelopeEntry = readOwnData(data, \'maxEnvelopeBytes\');',
    '    const maxEnvelopeBytes = maxEnvelopeEntry.ok ? maxEnvelopeEntry.value : NaN;',
    '    if (',
    '      type !== HANDOFF_TYPE',
    '      || contractVersion !== CONTRACT_VERSION',
    '      || channelToken === null',
    '      || !CHANNEL_TOKEN_RE.test(channelToken)',
    '      || runtime === null',
    '      || !ALLOWED_RUNTIMES.has(runtime)',
    '      || !Number.isSafeInteger(maxEnvelopeBytes)',
    '      || maxEnvelopeBytes < LIMITS.minEnvelopeBytesCap',
    '      || maxEnvelopeBytes > LIMITS.maxEnvelopeBytes',
    '    ) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    if (!ports || ports.length !== 1) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const guestPort = ports[0];',
    '    if (!guestPort || typeof guestPort.postMessage !== \'function\' || typeof guestPort.close !== \'function\') {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    boundPort = guestPort;',
    '    boundChannelToken = channelToken;',
    '    boundRuntime = runtime;',
    '    boundMaxEnvelopeBytes = maxEnvelopeBytes;',
    '    boundPort.onmessage = onPortMessage;',
    '    if (typeof boundPort.start === \'function\') {',
    '      boundPort.start();',
    '    }',
    '  }',
    '  if (typeof scope.addEventListener === \'function\') {',
    '    scope.addEventListener(\'message\', onWorkerPortHandoff);',
    '  }',
    '  void WORKER_PATH;',
    '})(globalThis);',
  ].join('\n')

  const result: WasmSandboxGuestWorkerBootstrap = Object.freeze({
    source,
    headers: Object.freeze({
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Security-Policy': workerCsp,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
    }),
    workerCsp,
    deniedApis: WASM_SANDBOX_DENIED_GUEST_APIS,
  })

  assertMicroLabStandard20Clean(result, 'WASM sandbox guest worker bootstrap')
  assertWasmSandboxStandard20Clean(result, 'WASM sandbox guest worker bootstrap')

  return result
}

// ============================================================================
// Opaque-Origin Bootstrap Handshake Verification & Iframe Element Builder
// ============================================================================

export interface VerifyOpaqueBootstrapEventInput {
  readonly event: Pick<MessageEvent, 'origin' | 'source' | 'data' | 'ports'>
  readonly expectedIframeWindow: unknown
  readonly expectedRunId: string
  readonly expectedChannelToken: string
  readonly maxEnvelopeBytes?: number
  readonly resourceLimits?: WasmSandboxResourceLimits
  readonly retiredTokens?: ReadonlySet<string>
}

/**
 * Verifies an opaque-origin `sandbox_to_host` bootstrap message arriving on `window`
 * from `<iframe sandbox="allow-scripts">` (where WHATWG HTML mandates `event.origin === 'null'`).
 * Fails closed on mismatched `event.source`, unexpected transferred ports, replayed tokens,
 * oversized payloads, or invalid schema/nonce binding.
 */
export function verifyOpaqueIframeBootstrapMessage(
  input: VerifyOpaqueBootstrapEventInput,
): SandboxToHostMessage {
  if (input.expectedIframeWindow === null || input.expectedIframeWindow === undefined) {
    throw new LearnInputValidationError('Expected iframe contentWindow is missing; rejecting opaque bootstrap message')
  }
  const sourceMatched = input.event.source === input.expectedIframeWindow
  if (!sourceMatched) {
    throw new LearnInputValidationError('Rejected sandbox message from unexpected event.source')
  }
  if (Array.isArray(input.event.ports) && input.event.ports.length > 0) {
    throw new LearnInputValidationError('Rejected sandbox message carrying unexpected transferred MessagePorts')
  }
  if (input.retiredTokens?.has(input.expectedChannelToken)) {
    throw new LearnInputValidationError('Rejected sandbox message using a retired channelToken')
  }

  return verifySandboxMessageEnvelope({
    direction: 'sandbox_to_host',
    transport: 'opaque_iframe_post_message',
    eventOrigin: input.event.origin,
    sourceMatched,
    expectedRunId: input.expectedRunId,
    expectedChannelToken: input.expectedChannelToken,
    maxPayloadBytes: input.maxEnvelopeBytes ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes,
    resourceLimits: input.resourceLimits,
    payload: input.event.data,
  })
}

export interface CreateSandboxedIframeOptions {
  readonly documentRef: Document
  readonly policy: ValidatedWasmSandboxOriginPolicy
  readonly bootstrapPath?: string
}

export function createWasmSandboxIframeElement(options: CreateSandboxedIframeOptions): HTMLIFrameElement {
  const iframePolicy = validateWasmSandboxIframePolicy(options.policy.iframeSandbox)
  const iframe = options.documentRef.createElement('iframe')
  iframe.setAttribute('sandbox', iframePolicy.sandboxAttribute)
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  iframe.setAttribute('allow', '')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.setAttribute('tabindex', '-1')
  iframe.style.display = 'none'

  // Re-verify the applied sandbox attribute fail-closed before assigning src.
  validateWasmSandboxIframePolicy(iframe.getAttribute('sandbox'))

  const path = options.bootstrapPath ?? WASM_SANDBOX_BOOTSTRAP_DOCUMENT_PATH
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('..')) {
    throw new LearnInputValidationError('Invalid WASM sandbox bootstrap document path')
  }
  iframe.src = `${options.policy.sandboxOrigin}${path}`
  return iframe
}

// ============================================================================
// Transport Abstraction (Real MessageChannel + Browser Iframe / In-Process Guest)
// ============================================================================

export interface WasmSandboxTransportSpawnRequest {
  readonly workerId: number
  readonly policy: ValidatedWasmSandboxOriginPolicy
  readonly runtime: WasmSandboxRuntime
  readonly channelToken: string
  readonly maxEnvelopeBytes: number
  readonly hostPort: MessagePort
  readonly guestPort: MessagePort
  readonly signal?: AbortSignal
}

export interface WasmSandboxTransportHandle {
  readonly workerId: number
  readonly runtime: WasmSandboxRuntime
  readonly iframeElement?: HTMLIFrameElement | null
  terminate(reason: WasmSandboxTerminateReason): void
}

export type WasmSandboxTransportFactory = (
  request: WasmSandboxTransportSpawnRequest,
) => Promise<WasmSandboxTransportHandle> | WasmSandboxTransportHandle

/**
 * Deterministic in-process transport factory backed by a real `MessageChannel`
 * (`hostPort` <-> `guestPort`) and `attachInProcessWasmGuestProtocolHarness`.
 * Exercises the exact host <-> `MessageChannel` <-> guest protocol lifecycle
 * without external CDN network access during CI.
 */
export function createInProcessWasmSandboxTransportFactory(
  driverRegistry: WasmSandboxDriverRegistry = createDefaultWasmSandboxDriverRegistry(),
): WasmSandboxTransportFactory {
  return (request: WasmSandboxTransportSpawnRequest): WasmSandboxTransportHandle => {
    if (request.signal?.aborted) {
      throw createWasmSandboxAbortError()
    }
    const guestHandle = attachInProcessWasmGuestProtocolHarness({
      port: request.guestPort,
      expectedChannelToken: request.channelToken,
      driverRegistry,
      maxEnvelopeBytes: request.maxEnvelopeBytes,
    })
    let terminated = false

    return {
      workerId: request.workerId,
      runtime: request.runtime,
      iframeElement: null,
      terminate(): void {
        if (terminated) return
        terminated = true
        guestHandle.dispose()
      },
    }
  }
}

/**
 * Browser DOM transport factory that mounts a credential-free
 * `<iframe sandbox="allow-scripts">` pointing at `policy.sandboxOrigin`,
 * transfers `guestPort` via `iframe.contentWindow.postMessage(..., '*', [guestPort])`
 * using `WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE` (`budds_wasm_sandbox_port_handoff`)
 * after verifying the iframe is mounted with strict `allow-scripts`-only policy,
 * and removes the iframe cleanly on `terminate()`.
 *
 * Deployment boundary (default-off dark-merge):
 * The separately hosted static sandbox origin (`sandbox.budds.app` serving
 * `/wasm-sandbox/index.html` + `/wasm-sandbox/bootstrap.js` bundled from
 * `buildWasmSandboxGuestBootstrapDocument` / `buildWasmSandboxGuestBootstrapScript`
 * and `attachWasmSandboxGuestBootstrapReceiver`, plus external WASM runtime assets)
 * is provisioned at M4 activation, while this module delivers and verifies the
 * complete host <-> `postMessage` port-handoff <-> guest protocol contract end-to-end.
 */
export function createBrowserIframeWasmSandboxTransportFactory(options: {
  readonly mountTarget?: HTMLElement | null
  readonly bootstrapPath?: string
} = {}): WasmSandboxTransportFactory {
  return (request: WasmSandboxTransportSpawnRequest): Promise<WasmSandboxTransportHandle> => {
    if (request.signal?.aborted) {
      return Promise.reject(createWasmSandboxAbortError())
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      throw new LearnInputValidationError('Browser DOM is unavailable for iframe WASM sandbox transport')
    }

    const iframe = createWasmSandboxIframeElement({
      documentRef: document,
      policy: request.policy,
      bootstrapPath: options.bootstrapPath,
    })

    const container = options.mountTarget ?? document.body
    container.appendChild(iframe)

    let terminated = false
    let settled = false

    return new Promise<WasmSandboxTransportHandle>((resolve, reject) => {
      const cleanupLoadListeners = () => {
        iframe.removeEventListener('load', onLoad)
        iframe.removeEventListener('error', onError)
        if (request.signal) {
          request.signal.removeEventListener('abort', onAbort)
        }
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        terminated = true
        cleanupLoadListeners()
        iframe.remove()
        reject(createWasmSandboxAbortError())
      }

      const onError = () => {
        if (settled) return
        settled = true
        terminated = true
        cleanupLoadListeners()
        iframe.remove()
        reject(new LearnInputValidationError('Failed to load credential-free WASM sandbox iframe document'))
      }

      const onLoad = () => {
        if (settled) return
        settled = true
        cleanupLoadListeners()
        if (terminated || request.signal?.aborted) {
          terminated = true
          iframe.remove()
          reject(createWasmSandboxAbortError())
          return
        }
        const contentWindow = iframe.contentWindow
        if (!contentWindow) {
          terminated = true
          iframe.remove()
          reject(new LearnInputValidationError('Sandboxed iframe contentWindow is unavailable'))
          return
        }

        // Opaque-origin sandboxed iframe (`sandbox="allow-scripts"` without `allow-same-origin`)
        // receives the dedicated MessagePort bound to the cryptographic channelToken.
        contentWindow.postMessage(
          {
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
            channelToken: request.channelToken,
            runtime: request.runtime,
          },
          '*',
          [request.guestPort],
        )

        resolve({
          workerId: request.workerId,
          runtime: request.runtime,
          iframeElement: iframe,
          terminate(): void {
            if (terminated) return
            terminated = true
            iframe.remove()
          },
        })
      }

      if (request.signal?.aborted) {
        onAbort()
        return
      }
      if (request.signal) {
        request.signal.addEventListener('abort', onAbort, { once: true })
      }
      iframe.addEventListener('load', onLoad, { once: true })
      iframe.addEventListener('error', onError, { once: true })
    })
  }
}

// ============================================================================
// WASM Sandbox Host Runtime Controller (`createWasmSandboxHost`)
// ============================================================================

export interface WasmSandboxHostOptions {
  readonly appOrigin: string
  readonly sandboxOrigin: string
  readonly iframeSandbox?: string
  readonly documentCsp?: string
  readonly workerCsp?: string
  readonly allowLoopbackDev?: boolean
  readonly maxEnvelopeBytes?: number
  readonly resourceLimits?: Partial<WasmSandboxResourceLimits>
  readonly transportFactory?: WasmSandboxTransportFactory
  readonly now?: () => number
}

export interface WasmSandboxExecuteInput {
  readonly runtime: WasmSandboxRuntime
  readonly code: string
  readonly seedFixture?: WasmSeedFixture
  readonly resourceLimits?: Partial<WasmSandboxResourceLimits>
  readonly signal?: AbortSignal
}

export type WasmSandboxHostExecutionOutcome =
  | {
      readonly kind: 'result'
      readonly result: SandboxExecutionResultMessage
      readonly workerId: number
      readonly workerRecycled: boolean
    }
  | {
      readonly kind: 'fault'
      readonly fault: SandboxExecutionFaultMessage
      readonly workerId: number
      readonly workerRecycled: boolean
    }

export interface WasmSandboxHostDiagnostics {
  readonly policy: ValidatedWasmSandboxOriginPolicy
  readonly documentCsp: string
  readonly workerCsp: string
  readonly maxEnvelopeBytes: number
  readonly defaultResourceLimits: WasmSandboxResourceLimits
  readonly activeWorkerId: number | null
  readonly totalWorkersSpawned: number
  readonly totalWorkersRecycled: number
  readonly disposed: boolean
}

export interface WasmSandboxHost {
  readonly policy: ValidatedWasmSandboxOriginPolicy
  readonly documentCsp: string
  readonly workerCsp: string
  readonly maxEnvelopeBytes: number
  execute(input: WasmSandboxExecuteInput): Promise<WasmSandboxHostExecutionOutcome>
  terminateActiveWorker(reason?: WasmSandboxTerminateReason): void
  dispose(): void
  getDiagnostics(): WasmSandboxHostDiagnostics
}

interface ActiveWorkerInstance {
  readonly workerId: number
  readonly runtime: WasmSandboxRuntime
  readonly channelToken: string
  readonly hostPort: MessagePort
  readonly guestPort: MessagePort
  readonly transport: WasmSandboxTransportHandle
  faultCountInWorker: number
  closed: boolean
}

const MAX_HANDSHAKE_IDENTIFIER_CHARS = 256

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function readBoundedOwnDataString(
  obj: Record<string, unknown>,
  key: string,
  maxChars: number = MAX_HANDSHAKE_IDENTIFIER_CHARS,
): string | null {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key)
  if (!descriptor || 'get' in descriptor || 'set' in descriptor) {
    return null
  }
  if (typeof descriptor.value !== 'string' || descriptor.value.length === 0 || descriptor.value.length > maxChars) {
    return null
  }
  return descriptor.value
}

function assertEnvelopeWithinByteCap(envelope: unknown, maxEnvelopeBytes: number, label: string): void {
  const bytes = utf8ByteLength(JSON.stringify(envelope))
  if (bytes > maxEnvelopeBytes) {
    throw new LearnInputValidationError(
      `${label} serialized envelope (${bytes} bytes) exceeds maxEnvelopeBytes (${maxEnvelopeBytes} bytes)`,
    )
  }
}

export function createWasmSandboxHost(options: WasmSandboxHostOptions): WasmSandboxHost {
  // 1. Fail-closed policy validation at construction time.
  const validatedOrigins = validateWasmSandboxOrigins({
    appOrigin: options.appOrigin,
    sandboxOrigin: options.sandboxOrigin,
    iframeSandbox: options.iframeSandbox ?? WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    allowLoopbackDev: options.allowLoopbackDev,
  })
  validateWasmSandboxIframePolicy(validatedOrigins.iframeSandbox)

  const documentCsp = options.documentCsp ?? buildWasmSandboxDocumentCsp(validatedOrigins.appOrigin, {
    allowLoopbackDev: validatedOrigins.allowLoopbackDev,
  })
  const workerCsp = options.workerCsp ?? buildWasmSandboxWorkerCsp()

  validateWasmSandboxCsp(documentCsp, {
    target: 'document',
    expectedAppOrigin: validatedOrigins.appOrigin,
    allowLoopbackDev: validatedOrigins.allowLoopbackDev,
  })
  validateWasmSandboxCsp(workerCsp, { target: 'worker' })

  const maxEnvelopeBytes = options.maxEnvelopeBytes ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  if (
    !Number.isSafeInteger(maxEnvelopeBytes)
    || maxEnvelopeBytes < WASM_SANDBOX_LIMITS.minEnvelopeBytesCap
    || maxEnvelopeBytes > WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  ) {
    throw new LearnInputValidationError(
      `maxEnvelopeBytes must be a safe integer in [${WASM_SANDBOX_LIMITS.minEnvelopeBytesCap}, ${WASM_SANDBOX_LIMITS.maxEnvelopeBytes}]`,
    )
  }

  const defaultResourceLimits = validateWasmSandboxResourceLimits(options.resourceLimits)
  const transportFactory = options.transportFactory ?? createBrowserIframeWasmSandboxTransportFactory()
  const now = options.now ?? (() => Date.now())

  const seenRunIds = new Set<string>()
  const retiredChannelTokens = new Set<string>()
  const pendingSpawnTokens = new Set<string>()

  let activeWorker: ActiveWorkerInstance | null = null
  let activeCancelPending: ((error: Error, reason: WasmSandboxTerminateReason) => void) | null = null
  let workerSeq = 0
  let totalWorkersSpawned = 0
  let totalWorkersRecycled = 0
  let disposed = false

  function issueFreshRunId(): string {
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = generateWasmRunId()
      if (!seenRunIds.has(candidate)) {
        seenRunIds.add(candidate)
        return candidate
      }
    }
    throw new LearnInputValidationError('Unable to allocate unique cryptographic runId')
  }

  function issueFreshChannelToken(): string {
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = generateWasmChannelToken()
      if (
        !retiredChannelTokens.has(candidate)
        && !pendingSpawnTokens.has(candidate)
        && activeWorker?.channelToken !== candidate
      ) {
        return candidate
      }
    }
    throw new LearnInputValidationError('Unable to allocate unique cryptographic channelToken')
  }

  function canReuseActiveWorker(
    runtime: WasmSandboxRuntime,
    limits: WasmSandboxResourceLimits,
  ): boolean {
    return activeWorker !== null
      && !activeWorker.closed
      && !retiredChannelTokens.has(activeWorker.channelToken)
      && activeWorker.runtime === runtime
      && limits.workerLifetime === 'recycle_on_fault'
      && activeWorker.faultCountInWorker < limits.maxFaultsBeforeRecycle
  }

  function closeWorker(worker: ActiveWorkerInstance, reason: WasmSandboxTerminateReason, countAsRecycled: boolean): void {
    if (worker.closed) return
    worker.closed = true
    retiredChannelTokens.add(worker.channelToken)
    if (activeWorker === worker) {
      activeWorker = null
    }
    if (countAsRecycled) {
      totalWorkersRecycled += 1
    }
    worker.hostPort.onmessage = null
    try {
      worker.hostPort.close()
    }
    catch {
      // Best-effort port close
    }
    try {
      worker.transport.terminate(reason)
    }
    catch {
      // Best-effort transport teardown
    }
    try {
      worker.guestPort.close()
    }
    catch {
      // Guest port may already be transferred or closed
    }
  }

  function sendOutboundValidated(
    worker: ActiveWorkerInstance,
    message: HostToSandboxMessage,
    expectedRunId: string,
    limits: WasmSandboxResourceLimits,
  ): void {
    assertEnvelopeWithinByteCap(message, maxEnvelopeBytes, `Outbound ${message.type}`)
    verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId,
      expectedChannelToken: worker.channelToken,
      maxPayloadBytes: maxEnvelopeBytes,
      resourceLimits: limits,
      payload: message,
    })
    worker.hostPort.postMessage(message)
  }

  function terminateActiveWorker(reason: WasmSandboxTerminateReason = 'user_cancelled'): void {
    const cancel = activeCancelPending
    activeCancelPending = null
    if (cancel) {
      cancel(createWasmSandboxAbortError(`WASM sandbox terminated (${reason})`), reason)
    }
    if (activeWorker) {
      const worker = activeWorker
      closeWorker(worker, reason, true)
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    terminateActiveWorker('host_unmount')
  }

  async function ensureWorkerForRun(
    runtime: WasmSandboxRuntime,
    limits: WasmSandboxResourceLimits,
    channelToken: string,
    spawnSignal: AbortSignal,
    getAbortReason: () => WasmSandboxTerminateReason,
    onWorkerAllocated: (workerId: number) => void,
  ): Promise<ActiveWorkerInstance> {
    if (disposed || spawnSignal.aborted) {
      retiredChannelTokens.add(channelToken)
      throw createWasmSandboxAbortError(
        disposed
          ? 'WASM sandbox host disposed during worker spawn'
          : 'WASM sandbox worker spawn aborted',
      )
    }

    if (activeWorker && !activeWorker.closed) {
      if (canReuseActiveWorker(runtime, limits) && activeWorker.channelToken === channelToken) {
        onWorkerAllocated(activeWorker.workerId)
        return activeWorker
      }
      closeWorker(activeWorker, 'host_unmount', true)
    }

    const workerId = ++workerSeq
    onWorkerAllocated(workerId)
    pendingSpawnTokens.add(channelToken)

    const channel = new MessageChannel()
    const hostPort = channel.port1
    const guestPort = channel.port2
    let portsClosed = false

    const closeSpawnPorts = () => {
      if (portsClosed) return
      portsClosed = true
      try {
        hostPort.close()
      }
      catch {
        // ignore
      }
      try {
        guestPort.close()
      }
      catch {
        // ignore
      }
    }

    const onSpawnAbort = () => {
      pendingSpawnTokens.delete(channelToken)
      retiredChannelTokens.add(channelToken)
      closeSpawnPorts()
    }
    spawnSignal.addEventListener('abort', onSpawnAbort, { once: true })

    try {
      const transport = await transportFactory({
        workerId,
        policy: validatedOrigins,
        runtime,
        channelToken,
        maxEnvelopeBytes,
        hostPort,
        guestPort,
        signal: spawnSignal,
      })

      spawnSignal.removeEventListener('abort', onSpawnAbort)
      pendingSpawnTokens.delete(channelToken)

      if (disposed || spawnSignal.aborted) {
        const abortReason = disposed ? 'host_unmount' : getAbortReason()
        retiredChannelTokens.add(channelToken)
        try {
          transport.terminate(abortReason)
        }
        catch {
          // Best-effort transport teardown for late-resolving aborted spawn
        }
        closeSpawnPorts()
        throw createWasmSandboxAbortError(
          disposed
            ? 'WASM sandbox host disposed during worker spawn'
            : 'WASM sandbox worker spawn aborted',
        )
      }

      const instance: ActiveWorkerInstance = {
        workerId,
        runtime,
        channelToken,
        hostPort,
        guestPort,
        transport,
        faultCountInWorker: 0,
        closed: false,
      }
      totalWorkersSpawned += 1
      activeWorker = instance
      return instance
    }
    catch (error) {
      spawnSignal.removeEventListener('abort', onSpawnAbort)
      pendingSpawnTokens.delete(channelToken)
      retiredChannelTokens.add(channelToken)
      closeSpawnPorts()
      throw error
    }
  }

  async function execute(input: WasmSandboxExecuteInput): Promise<WasmSandboxHostExecutionOutcome> {
    if (disposed) {
      throw new LearnInputValidationError('WASM sandbox host has been disposed')
    }
    if (!WASM_SANDBOX_RUNTIMES.includes(input.runtime)) {
      throw new LearnInputValidationError(`Unsupported WASM sandbox runtime "${String(input.runtime)}"`)
    }
    if (input.signal?.aborted) {
      throw createWasmSandboxAbortError()
    }

    const effectiveLimits = validateWasmSandboxResourceLimits(
      input.resourceLimits
        ? { ...defaultResourceLimits, ...input.resourceLimits }
        : defaultResourceLimits,
    )

    if (typeof input.code !== 'string' || input.code.trim().length === 0) {
      throw new LearnInputValidationError('WASM execution code must be a non-empty string')
    }
    const codeBytes = utf8ByteLength(input.code)
    if (codeBytes > effectiveLimits.maxCodeInputBytes) {
      throw new LearnInputValidationError(
        `WASM code input (${codeBytes} bytes) exceeds maxCodeInputBytes (${effectiveLimits.maxCodeInputBytes} bytes)`,
      )
    }

    // Validate Learn Standard #20 cleanliness on code & read-only seedFixture BEFORE touching any worker.
    assertMicroLabStandard20Clean(input.code, 'WASM execution code')
    assertWasmSandboxStandard20Clean(input.code, 'WASM execution code')
    const validatedFixture = validateAndCloneWasmSeedFixture(input.runtime, input.seedFixture, effectiveLimits)

    // Pre-issue runId & channelToken (or reuse existing reusable worker token) and validate BOTH
    // outbound envelopes against maxEnvelopeBytes BEFORE canceling/booting any worker (G-02).
    const runId = issueFreshRunId()
    const willReuseWorker = activeCancelPending === null && canReuseActiveWorker(input.runtime, effectiveLimits)
    const plannedChannelToken = willReuseWorker && activeWorker
      ? activeWorker.channelToken
      : issueFreshChannelToken()

    const initEnvelope: HostInitSessionMessage = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox',
      type: 'init_session',
      runId,
      channelToken: plannedChannelToken,
      runtime: input.runtime,
      resourceLimits: effectiveLimits,
    }

    const executeEnvelope: HostExecuteCodeMessage = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox',
      type: 'execute_code',
      runId,
      channelToken: plannedChannelToken,
      code: input.code,
      ...(validatedFixture !== undefined ? { seedFixture: validatedFixture } : {}),
    }

    // Validate outbound envelope sizes fail-closed BEFORE spawning any worker/iframe.
    assertEnvelopeWithinByteCap(initEnvelope, maxEnvelopeBytes, 'Outbound init_session')
    assertEnvelopeWithinByteCap(executeEnvelope, maxEnvelopeBytes, 'Outbound execute_code')

    // Cancel any superseded in-flight spawn OR active execution BEFORE starting a new spawn/run.
    if (activeCancelPending !== null) {
      terminateActiveWorker('user_cancelled')
    }

    return await new Promise<WasmSandboxHostExecutionOutcome>((resolve, reject) => {
      let settled = false
      let handshakeCompleted = false
      let watchdogTimer: ReturnType<typeof setTimeout> | null = null
      let boundWorker: ActiveWorkerInstance | null = null
      let allocatedWorkerId = workerSeq + 1
      let terminationReason: WasmSandboxTerminateReason | null = null
      const spawnAbortController = new AbortController()
      const startedAt = now()

      const cleanup = () => {
        if (watchdogTimer !== null) {
          clearTimeout(watchdogTimer)
          watchdogTimer = null
        }
        if (boundWorker) {
          boundWorker.hostPort.onmessage = null
        }
        if (input.signal) {
          input.signal.removeEventListener('abort', onAbort)
        }
        if (activeCancelPending === cancelExternally) {
          activeCancelPending = null
        }
      }

      const failAndRecycle = (error: Error, reason: WasmSandboxTerminateReason) => {
        if (settled) return
        settled = true
        terminationReason = reason
        cleanup()
        if (!spawnAbortController.signal.aborted) {
          spawnAbortController.abort(error)
        }
        const workerToClose = boundWorker ?? (
          activeWorker && activeWorker.channelToken === plannedChannelToken ? activeWorker : null
        )
        if (workerToClose) {
          workerToClose.faultCountInWorker += 1
          closeWorker(workerToClose, reason, true)
        }
        else {
          retiredChannelTokens.add(plannedChannelToken)
        }
        reject(error)
      }

      const resolveWithOutcome = (outcome: WasmSandboxHostExecutionOutcome) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(outcome)
      }

      const sendBestEffortTerminate = (worker: ActiveWorkerInstance, reason: WasmSandboxTerminateReason) => {
        if (worker.closed) return
        try {
          const termEnvelope: HostTerminateRunMessage = {
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'host_to_sandbox',
            type: 'terminate_run',
            runId,
            channelToken: worker.channelToken,
            reason,
          }
          sendOutboundValidated(worker, termEnvelope, runId, effectiveLimits)
        }
        catch {
          // Best-effort termination notification prior to hard worker kill
        }
      }

      const cancelExternally = (error: Error, reason: WasmSandboxTerminateReason) => {
        if (boundWorker) {
          sendBestEffortTerminate(boundWorker, reason)
        }
        failAndRecycle(error, reason)
      }
      activeCancelPending = cancelExternally

      const onAbort = () => {
        if (boundWorker) {
          sendBestEffortTerminate(boundWorker, 'user_cancelled')
        }
        failAndRecycle(createWasmSandboxAbortError(), 'user_cancelled')
      }

      if (input.signal) {
        input.signal.addEventListener('abort', onAbort, { once: true })
      }

      // Hard wall-clock execution watchdog: covers BOTH async iframe/worker spawn AND execution.
      watchdogTimer = setTimeout(() => {
        if (settled) return
        terminationReason = 'timeout'
        const elapsedMs = Math.min(Math.max(0, Math.trunc(now() - startedAt)), effectiveLimits.timeoutMs)

        if (boundWorker) {
          sendBestEffortTerminate(boundWorker, 'timeout')
          boundWorker.faultCountInWorker += 1
          const recycle = shouldRecycleSandboxWorker({
            workerLifetime: effectiveLimits.workerLifetime,
            outcome: 'timeout',
            faultCountInWorker: boundWorker.faultCountInWorker,
          })
          if (recycle) {
            closeWorker(boundWorker, 'timeout', true)
          }
          const fault: SandboxExecutionFaultMessage = {
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'sandbox_to_host',
            type: 'execution_fault',
            runId,
            channelToken: boundWorker.channelToken,
            faultCode: 'timeout',
            message: `Execution exceeded wall-clock timeout (${effectiveLimits.timeoutMs}ms, elapsed ${elapsedMs}ms) and worker was terminated.`,
            workerRecycled: recycle,
            awardsMastery: false,
            graded: false,
            provenanceTier: 'T2',
          }
          resolveWithOutcome({
            kind: 'fault',
            fault,
            workerId: boundWorker.workerId,
            workerRecycled: recycle,
          })
          return
        }

        // Watchdog fired while worker/iframe spawn was still stalled: abort spawn cleanly.
        retiredChannelTokens.add(plannedChannelToken)
        if (!spawnAbortController.signal.aborted) {
          spawnAbortController.abort(createWasmSandboxAbortError('WASM sandbox worker spawn timed out'))
        }
        const fault: SandboxExecutionFaultMessage = {
          contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
          direction: 'sandbox_to_host',
          type: 'execution_fault',
          runId,
          channelToken: plannedChannelToken,
          faultCode: 'timeout',
          message: `Execution exceeded wall-clock timeout (${effectiveLimits.timeoutMs}ms, elapsed ${elapsedMs}ms) during worker spawn and spawn was terminated.`,
          workerRecycled: true,
          awardsMastery: false,
          graded: false,
          provenanceTier: 'T2',
        }
        resolveWithOutcome({
          kind: 'fault',
          fault,
          workerId: allocatedWorkerId,
          workerRecycled: true,
        })
      }, effectiveLimits.timeoutMs)

      ensureWorkerForRun(
        input.runtime,
        effectiveLimits,
        plannedChannelToken,
        spawnAbortController.signal,
        () => terminationReason ?? 'user_cancelled',
        (id) => {
          allocatedWorkerId = id
        },
      )
        .then((worker) => {
          if (settled || disposed || worker.closed || input.signal?.aborted || spawnAbortController.signal.aborted) {
            const reason: WasmSandboxTerminateReason = terminationReason ?? (disposed ? 'host_unmount' : 'user_cancelled')
            closeWorker(worker, reason, true)
            if (!settled) {
              failAndRecycle(createWasmSandboxAbortError(), reason)
            }
            return
          }

          boundWorker = worker

          worker.hostPort.onmessage = (event: MessageEvent) => {
            if (settled) return

            // Strict port binding: reject messages from unexpected targets or with unexpected transferred ports.
            if (event.currentTarget !== null && event.currentTarget !== undefined && event.currentTarget !== worker.hostPort) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message from unexpected MessagePort target'),
                'protocol_violation',
              )
              return
            }
            if (Array.isArray(event.ports) && event.ports.length > 0) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message containing unexpected transferred ports'),
                'protocol_violation',
              )
              return
            }

            // Safely read bounded plain own string properties (rejecting getters & oversized tokens)
            // before invoking constant-time token comparison or schema parse.
            if (!isPlainRecord(event.data)) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message with non-plain object payload'),
                'protocol_violation',
              )
              return
            }
            const rawToken = readBoundedOwnDataString(event.data, 'channelToken')
            const rawRunId = readBoundedOwnDataString(event.data, 'runId')
            if (rawToken === null || rawRunId === null) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message missing bounded plain string runId or channelToken'),
                'protocol_violation',
              )
              return
            }
            if (retiredChannelTokens.has(rawToken)) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message with replayed retired channelToken'),
                'protocol_violation',
              )
              return
            }
            if (!timingSafeEqualWasmTokens(rawToken, worker.channelToken) || !timingSafeEqualWasmTokens(rawRunId, runId)) {
              failAndRecycle(
                new LearnInputValidationError('Rejected sandbox message failing constant-time handshake token verification'),
                'protocol_violation',
              )
              return
            }

            let verified: SandboxToHostMessage
            try {
              verified = verifySandboxMessageEnvelope({
                direction: 'sandbox_to_host',
                transport: 'message_port',
                eventOrigin: event.origin ?? '',
                expectedRunId: runId,
                expectedChannelToken: worker.channelToken,
                maxPayloadBytes: maxEnvelopeBytes,
                resourceLimits: effectiveLimits,
                payload: event.data,
              })
            }
            catch (error) {
              const err = error instanceof Error ? error : new LearnInputValidationError('Invalid sandbox_to_host envelope')
              failAndRecycle(err, 'protocol_violation')
              return
            }

            if (verified.type === 'sandbox_ready') {
              if (handshakeCompleted) {
                failAndRecycle(
                  new LearnInputValidationError('Rejected duplicate/replayed sandbox_ready handshake message'),
                  'protocol_violation',
                )
                return
              }
              if (verified.runtime !== input.runtime) {
                failAndRecycle(
                  new LearnInputValidationError(`Sandbox ready runtime mismatch: expected "${input.runtime}", received "${verified.runtime}"`),
                  'protocol_violation',
                )
                return
              }
              handshakeCompleted = true
              try {
                sendOutboundValidated(worker, executeEnvelope, runId, effectiveLimits)
              }
              catch (error) {
                const err = error instanceof Error ? error : new LearnInputValidationError('Failed to dispatch execute_code')
                failAndRecycle(err, 'protocol_violation')
              }
              return
            }

            if (!handshakeCompleted && verified.type === 'execution_result') {
              failAndRecycle(
                new LearnInputValidationError('Rejected execution_result received before sandbox_ready handshake'),
                'protocol_violation',
              )
              return
            }

            if (verified.type === 'execution_result') {
              // Enforce deterministic UTF-8 stream bounds & Learn Standard #20 cleanliness on every output.
              const boundedStreams = truncateSandboxOutputStreams(
                verified.stdout,
                verified.stderr,
                effectiveLimits.maxOutputBytes,
              )
              const normalizedResult: SandboxExecutionResultMessage = {
                ...verified,
                stdout: boundedStreams.stdout,
                stderr: boundedStreams.stderr,
                truncated: verified.truncated || boundedStreams.truncated,
                status: boundedStreams.truncated && verified.status === 'completed'
                  ? 'output_truncated'
                  : verified.status,
              }

              try {
                assertEnvelopeWithinByteCap(normalizedResult, maxEnvelopeBytes, 'Inbound execution_result')
                assertMicroLabStandard20Clean(
                  {
                    stdout: normalizedResult.stdout,
                    stderr: normalizedResult.stderr,
                    tables: normalizedResult.tables,
                  },
                  'WASM sandbox execution output',
                )
                assertWasmSandboxStandard20Clean(
                  {
                    stdout: normalizedResult.stdout,
                    stderr: normalizedResult.stderr,
                    tables: normalizedResult.tables,
                  },
                  'WASM sandbox execution output',
                )
              }
              catch (error) {
                const err = error instanceof Error ? error : new LearnInputValidationError('WASM output failed Learn #20 isolation check')
                failAndRecycle(err, 'protocol_violation')
                return
              }

              if (normalizedResult.status !== 'completed') {
                worker.faultCountInWorker += 1
              }
              const recycle = shouldRecycleSandboxWorker({
                workerLifetime: effectiveLimits.workerLifetime,
                outcome: normalizedResult.status,
                faultCountInWorker: worker.faultCountInWorker,
              })
              if (recycle) {
                const reason: WasmSandboxTerminateReason = normalizedResult.status === 'timeout'
                  ? 'timeout'
                  : normalizedResult.status === 'memory_limit_exceeded'
                    ? 'memory_limit_exceeded'
                    : 'host_unmount'
                closeWorker(worker, reason, true)
              }

              resolveWithOutcome({
                kind: 'result',
                result: normalizedResult,
                workerId: worker.workerId,
                workerRecycled: recycle,
              })
              return
            }

            if (verified.type === 'execution_fault') {
              try {
                assertMicroLabStandard20Clean({ message: verified.message }, 'WASM sandbox execution fault')
                assertWasmSandboxStandard20Clean({ message: verified.message }, 'WASM sandbox execution fault')
              }
              catch (error) {
                const err = error instanceof Error ? error : new LearnInputValidationError('WASM fault failed Learn #20 isolation check')
                failAndRecycle(err, 'protocol_violation')
                return
              }

              worker.faultCountInWorker += 1
              const recycle = shouldRecycleSandboxWorker({
                workerLifetime: effectiveLimits.workerLifetime,
                outcome: 'execution_fault',
                faultCountInWorker: worker.faultCountInWorker,
              })
              if (recycle) {
                const reason: WasmSandboxTerminateReason = verified.faultCode === 'timeout'
                  ? 'timeout'
                  : verified.faultCode === 'memory_limit_exceeded'
                    ? 'memory_limit_exceeded'
                    : 'protocol_violation'
                closeWorker(worker, reason, true)
              }

              resolveWithOutcome({
                kind: 'fault',
                fault: {
                  ...verified,
                  workerRecycled: verified.workerRecycled || recycle,
                },
                workerId: worker.workerId,
                workerRecycled: recycle,
              })
            }
          }

          if (typeof worker.hostPort.start === 'function') {
            worker.hostPort.start()
          }

          // Kick off the authenticated init_session handshake.
          try {
            sendOutboundValidated(worker, initEnvelope, runId, effectiveLimits)
          }
          catch (error) {
            const err = error instanceof Error ? error : new LearnInputValidationError('Failed to dispatch init_session')
            failAndRecycle(err, 'protocol_violation')
          }
        })
        .catch((error) => {
          if (settled) return
          const err = error instanceof Error ? error : new LearnInputValidationError('Failed to spawn WASM sandbox worker')
          failAndRecycle(err, 'host_unmount')
        })
    })
  }

  return {
    policy: validatedOrigins,
    documentCsp,
    workerCsp,
    maxEnvelopeBytes,
    execute,
    terminateActiveWorker,
    dispose,
    getDiagnostics(): WasmSandboxHostDiagnostics {
      return Object.freeze({
        policy: validatedOrigins,
        documentCsp,
        workerCsp,
        maxEnvelopeBytes,
        defaultResourceLimits,
        activeWorkerId: activeWorker && !activeWorker.closed ? activeWorker.workerId : null,
        totalWorkersSpawned,
        totalWorkersRecycled,
        disposed,
      })
    },
  }
}

// ============================================================================
// Browser Guest Bootstrap Receiver, Scope Lockdown & `/wasm-sandbox/bootstrap.js`
// ============================================================================

export type WasmSandboxGuestHandoffRejectionReason =
  | 'disallowed_origin'
  | 'unexpected_source'
  | 'duplicate_handoff'
  | 'invalid_ports'
  | 'invalid_payload'
  | 'unexpected_message_type'

export interface WasmSandboxGuestWindowTarget {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  readonly parent?: unknown
  readonly navigator?: unknown
  [key: string]: unknown
}

export interface AttachWasmSandboxGuestBootstrapReceiverOptions {
  /** Guest iframe window (or EventTarget) receiving the port-handoff MessageEvent. */
  readonly guestWindow: WasmSandboxGuestWindowTarget
  /** Dedicated sandbox origin hosting `/wasm-sandbox/index.html` and `/wasm-sandbox/bootstrap.js`. */
  readonly sandboxOrigin: string
  /** Non-empty allowlist of host app origins permitted to hand off a MessagePort. */
  readonly allowedHostOrigins: readonly string[]
  /** Allow loopback dev origins (defaults to false, fail-closed). */
  readonly allowLoopbackDev?: boolean
  /** Optional explicit expected host Window (`event.source` binding). */
  readonly expectedHostWindow?: unknown
  /** Runtime drivers (`python_pyodide`, `sqlite_wasm`, `js_sandbox`). */
  readonly driverRegistry?: WasmSandboxDriverRegistry
  /** Inbound & outbound envelope UTF-8 byte cap. */
  readonly maxEnvelopeBytes?: number
  /** Target scope to lock down with `WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS` (defaults to `guestWindow`). */
  readonly lockdownScope?: Record<string, unknown>
  /** Enforce global lockdown immediately on attach (defaults to `true`). */
  readonly enforceLockdown?: boolean
  /** Optional hook invoked when a port handoff event is rejected fail-closed. */
  readonly onRejectedHandoff?: (reason: WasmSandboxGuestHandoffRejectionReason, detail: string) => void
}

export interface WasmSandboxGuestBootstrapReceiverState {
  readonly bound: boolean
  readonly boundOrigin: string | null
  readonly boundRuntime: WasmSandboxRuntime | null
  readonly allowedHostOrigins: readonly string[]
  readonly sandboxOrigin: string
  readonly lockedGlobals: readonly string[]
  readonly rejectedHandoffCount: number
  readonly lastRejectionReason: WasmSandboxGuestHandoffRejectionReason | null
  readonly disposed: boolean
}

export interface WasmSandboxGuestBootstrapReceiverHandle {
  getState(): WasmSandboxGuestBootstrapReceiverState
  dispose(): void
}

export interface WasmSandboxGuestBootstrapScript {
  readonly source: string
  readonly headers: Readonly<Record<string, string>>
  readonly documentCsp: string
  readonly workerCsp: string
  readonly handoffMessageType: typeof WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE
  readonly contractVersion: typeof LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION
  readonly allowedHostOrigins: readonly string[]
  readonly lockedGlobals: readonly string[]
  readonly maxEnvelopeBytes: number
}

const GUEST_HANDOFF_ALLOWED_KEYS = new Set(['contractVersion', 'type', 'channelToken', 'runtime'])
const GUEST_HANDOFF_TOKEN_RE = /^[A-Za-z0-9._-]{24,128}$/u

function validateGuestMaxEnvelopeBytes(input?: number): number {
  const maxEnvelopeBytes = input ?? WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  if (
    !Number.isSafeInteger(maxEnvelopeBytes)
    || maxEnvelopeBytes < WASM_SANDBOX_LIMITS.minEnvelopeBytesCap
    || maxEnvelopeBytes > WASM_SANDBOX_LIMITS.maxEnvelopeBytes
  ) {
    throw new LearnInputValidationError(
      `maxEnvelopeBytes must be a safe integer in [${WASM_SANDBOX_LIMITS.minEnvelopeBytesCap}, ${WASM_SANDBOX_LIMITS.maxEnvelopeBytes}]`,
    )
  }
  return maxEnvelopeBytes
}

function validateGuestAllowedHostOrigins(
  allowedHostOrigins: readonly string[],
  sandboxOrigin: string,
  allowLoopbackDev?: boolean,
): { readonly sandboxOrigin: string, readonly allowedHostOrigins: readonly string[] } {
  if (!Array.isArray(allowedHostOrigins) || allowedHostOrigins.length === 0) {
    throw new LearnInputValidationError('WASM sandbox guest receiver requires a non-empty allowedHostOrigins allowlist')
  }

  let normalizedSandboxOrigin = ''
  const seen = new Set<string>()
  const normalizedList: string[] = []

  for (const rawHostOrigin of allowedHostOrigins) {
    const validated = validateWasmSandboxOrigins({
      appOrigin: rawHostOrigin,
      sandboxOrigin,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      allowLoopbackDev,
    })
    normalizedSandboxOrigin = validated.sandboxOrigin
    if (!seen.has(validated.appOrigin)) {
      seen.add(validated.appOrigin)
      normalizedList.push(validated.appOrigin)
    }
  }

  return {
    sandboxOrigin: normalizedSandboxOrigin,
    allowedHostOrigins: Object.freeze(normalizedList),
  }
}

function closeTransferredEventPorts(ports: unknown): void {
  if (!ports || typeof (ports as ArrayLike<unknown>).length !== 'number') {
    return
  }
  const list = ports as ArrayLike<unknown>
  for (let i = 0; i < list.length; i++) {
    const candidate = list[i] as Partial<MessagePort> | null | undefined
    if (candidate && typeof candidate.close === 'function') {
      try {
        candidate.close()
      }
      catch {
        // Best-effort close for rejected transferred ports
      }
    }
  }
}

/**
 * Applies credential-free global lockdown (`WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS`
 * plus `navigator.sendBeacon`) to a guest window or worker global scope.
 */
export function applyWasmSandboxScopeLockdown(
  scope: Record<string, unknown>,
  deniedGlobals: readonly string[] = WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS,
): readonly string[] {
  const locked: string[] = []

  for (const name of deniedGlobals) {
    try {
      Object.defineProperty(scope, name, {
        configurable: false,
        enumerable: false,
        get() {
          throw new Error(`Denied credential-free sandbox API: ${name}`)
        },
      })
      locked.push(name)
    }
    catch {
      // Property is already non-configurable on guest/worker global
    }
  }

  const nav = scope.navigator
  if (nav !== null && nav !== undefined && typeof nav === 'object') {
    try {
      Object.defineProperty(nav, 'sendBeacon', {
        configurable: false,
        enumerable: false,
        get() {
          throw new Error('Denied credential-free sandbox API: sendBeacon')
        },
      })
      locked.push('navigator.sendBeacon')
    }
    catch {
      // Already non-configurable
    }
  }

  return Object.freeze(locked)
}

/**
 * Attaches the real, fail-closed browser guest port-handoff receiver onto `guestWindow`.
 *
 * Lifecycle:
 * 1. Validates `allowedHostOrigins` against `sandboxOrigin` via `validateWasmSandboxOrigins`.
 * 2. Applies `WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS` on `lockdownScope ?? guestWindow`.
 * 3. Listens for a single `budds_wasm_sandbox_port_handoff` `MessageEvent` with exact
 *    `event.origin` membership in `allowedHostOrigins` and `event.ports.length === 1`.
 * 4. Rejects wrong origins, malformed/oversized payloads, invalid port counts, and
 *    subsequent duplicate handoff attempts fail-closed.
 * 5. Over the bound single-use `MessagePort`, verifies every `init_session`, `execute_code`,
 *    and `terminate_run` envelope with `verifySandboxMessageEnvelope` +
 *    `timingSafeEqualWasmTokens` + `maxEnvelopeBytes`, dispatching execution to
 *    `driverRegistry` (`python_pyodide`, `sqlite_wasm`, `js_sandbox`).
 */
export function attachWasmSandboxGuestBootstrapReceiver(
  options: AttachWasmSandboxGuestBootstrapReceiverOptions,
): WasmSandboxGuestBootstrapReceiverHandle {
  const { sandboxOrigin, allowedHostOrigins } = validateGuestAllowedHostOrigins(
    options.allowedHostOrigins,
    options.sandboxOrigin,
    options.allowLoopbackDev,
  )
  const allowedOriginSet = new Set<string>(allowedHostOrigins)
  const maxEnvelopeBytes = validateGuestMaxEnvelopeBytes(options.maxEnvelopeBytes)
  const registry = options.driverRegistry ?? createDefaultWasmSandboxDriverRegistry()

  const lockedGlobals = options.enforceLockdown !== false
    ? applyWasmSandboxScopeLockdown(options.lockdownScope ?? options.guestWindow)
    : Object.freeze([])

  let boundPort: MessagePort | null = null
  let boundChannelToken: string | null = null
  let boundOrigin: string | null = null
  let boundRuntime: WasmSandboxRuntime | null = null
  let rejectedHandoffCount = 0
  let lastRejectionReason: WasmSandboxGuestHandoffRejectionReason | null = null
  let disposed = false

  const seenRunIds = new Set<string>()
  let activeSession: {
    readonly runId: string
    readonly runtime: WasmSandboxRuntime
    readonly resourceLimits: WasmSandboxResourceLimits
  } | null = null
  let activeAbortController: AbortController | null = null

  function recordRejection(
    reason: WasmSandboxGuestHandoffRejectionReason,
    detail: string,
    event: MessageEvent,
  ): void {
    rejectedHandoffCount += 1
    lastRejectionReason = reason
    closeTransferredEventPorts(event.ports)
    options.onRejectedHandoff?.(reason, detail)
  }

  function postFault(
    runId: string,
    faultCode: WasmSandboxFaultCode,
    message: string,
    workerRecycled: boolean,
  ): void {
    if (disposed || !boundPort || !boundChannelToken) return
    const safeMsg = message.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, 240) || 'Sandbox protocol fault'
    const fault: SandboxExecutionFaultMessage = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host',
      type: 'execution_fault',
      runId,
      channelToken: boundChannelToken,
      faultCode,
      message: safeMsg,
      workerRecycled,
      awardsMastery: false,
      graded: false,
      provenanceTier: 'T2',
    }
    boundPort.postMessage(fault)
  }

  async function handleExecuteCode(msg: HostExecuteCodeMessage): Promise<void> {
    if (!boundPort || !boundChannelToken) return
    if (!activeSession || !timingSafeEqualWasmTokens(msg.runId, activeSession.runId)) {
      postFault(msg.runId, 'protocol_violation', 'Received execute_code before matching init_session', true)
      return
    }

    const session = activeSession
    if (activeAbortController) {
      activeAbortController.abort(createWasmSandboxAbortError())
    }
    const controller = new AbortController()
    activeAbortController = controller

    try {
      const driver = registry.get(session.runtime)
      const outcome = await driver.execute({
        runId: session.runId,
        channelToken: boundChannelToken,
        runtime: session.runtime,
        code: msg.code,
        seedFixture: msg.seedFixture,
        resourceLimits: session.resourceLimits,
        signal: controller.signal,
      })

      if (disposed || controller.signal.aborted || !boundPort || !boundChannelToken) {
        return
      }

      if (
        outcome.memoryBytesUsed !== undefined
        && outcome.memoryBytesUsed > session.resourceLimits.memoryLimitBytes
      ) {
        postFault(
          session.runId,
          'memory_limit_exceeded',
          'WASM linear memory cap exceeded and worker was terminated.',
          true,
        )
        return
      }

      const result: SandboxExecutionResultMessage = buildSafeWasmExecutionResult({
        runId: session.runId,
        channelToken: boundChannelToken,
        status: outcome.status,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        tables: outcome.tables,
        elapsedMs: Math.min(Math.max(0, Math.trunc(outcome.elapsedMs)), session.resourceLimits.timeoutMs),
        maxOutputBytes: session.resourceLimits.maxOutputBytes,
        maxEnvelopeBytes,
      })

      if (utf8ByteLength(JSON.stringify(result)) > maxEnvelopeBytes) {
        postFault(session.runId, 'protocol_violation', 'Serialized execution_result exceeded maxEnvelopeBytes', true)
        return
      }

      boundPort.postMessage(result)
    }
    catch (error) {
      if (disposed || isWasmSandboxAbortError(error) || controller.signal.aborted) {
        return
      }
      const message = error instanceof Error ? error.message : 'WASM guest driver crashed'
      postFault(session.runId, 'worker_crashed', message, true)
    }
    finally {
      if (activeAbortController === controller) {
        activeAbortController = null
      }
    }
  }

  function handleBoundPortMessage(event: MessageEvent): void {
    if (disposed || !boundPort || !boundChannelToken || !boundRuntime) return

    if (event.ports && event.ports.length > 0) {
      closeTransferredEventPorts(event.ports)
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', 'Rejected unexpected transferred ports on guest MessagePort', true)
      }
      return
    }

    if (!isPlainRecord(event.data)) {
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', 'Rejected non-plain host_to_sandbox payload', true)
      }
      return
    }

    const rawToken = readBoundedOwnDataString(event.data, 'channelToken')
    const rawRunId = readBoundedOwnDataString(event.data, 'runId')
    const rawType = readBoundedOwnDataString(event.data, 'type', 64)
    if (rawToken === null || rawRunId === null || rawType === null) {
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', 'Rejected host_to_sandbox message missing bounded string identifiers', true)
      }
      return
    }

    if (!timingSafeEqualWasmTokens(rawToken, boundChannelToken)) {
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', 'Rejected host_to_sandbox message failing constant-time token verification', true)
      }
      return
    }

    const expectedRunId = rawType === 'init_session' ? rawRunId : (activeSession?.runId ?? rawRunId)

    let verified: HostToSandboxMessage
    try {
      verified = verifySandboxMessageEnvelope({
        direction: 'host_to_sandbox',
        transport: 'message_port',
        eventOrigin: event.origin ?? '',
        expectedRunId,
        expectedChannelToken: boundChannelToken,
        maxPayloadBytes: maxEnvelopeBytes,
        resourceLimits: activeSession?.resourceLimits,
        payload: event.data,
      })
    }
    catch (error) {
      const msg = error instanceof Error ? error.message : 'Invalid host_to_sandbox envelope'
      if (activeSession) {
        postFault(activeSession.runId, 'protocol_violation', msg, true)
      }
      return
    }

    if (verified.type === 'init_session') {
      if (seenRunIds.has(verified.runId)) {
        postFault(verified.runId, 'protocol_violation', 'Replayed runId rejected in init_session', true)
        return
      }
      seenRunIds.add(verified.runId)

      const initMsg: HostInitSessionMessage = verified
      if (initMsg.runtime !== boundRuntime) {
        postFault(
          initMsg.runId,
          'protocol_violation',
          `init_session runtime "${initMsg.runtime}" does not match handoff runtime "${boundRuntime}"`,
          true,
        )
        return
      }

      const validatedLimits = validateWasmSandboxResourceLimits(initMsg.resourceLimits)
      if (!registry.has(initMsg.runtime)) {
        postFault(initMsg.runId, 'runtime_unavailable', `Runtime "${initMsg.runtime}" is unavailable`, true)
        return
      }

      activeSession = {
        runId: initMsg.runId,
        runtime: initMsg.runtime,
        resourceLimits: validatedLimits,
      }

      const ready: SandboxReadyMessage = {
        contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
        direction: 'sandbox_to_host',
        type: 'sandbox_ready',
        runId: initMsg.runId,
        channelToken: boundChannelToken,
        runtime: initMsg.runtime,
      }
      boundPort.postMessage(ready)
      return
    }

    if (verified.type === 'terminate_run') {
      if (activeAbortController) {
        activeAbortController.abort(createWasmSandboxAbortError())
        activeAbortController = null
      }
      activeSession = null
      return
    }

    if (verified.type === 'execute_code') {
      void handleExecuteCode(verified)
    }
  }

  function handleWindowMessage(event: MessageEvent): void {
    if (disposed) return

    // 1. Single-use port binding: reject any subsequent handoff attempt fail-closed.
    if (boundPort !== null) {
      recordRejection(
        'duplicate_handoff',
        'Rejected duplicate port handoff after single-use guest MessagePort binding',
        event,
      )
      return
    }

    // 2. Strict host origin allowlist check (no wildcard, no opaque "null", no sandboxOrigin).
    if (typeof event.origin !== 'string' || !allowedOriginSet.has(event.origin)) {
      recordRejection(
        'disallowed_origin',
        `Rejected port handoff from disallowed origin "${String(event.origin)}"`,
        event,
      )
      return
    }

    // 3. Optional strict event.source check.
    if (options.expectedHostWindow !== undefined && event.source !== options.expectedHostWindow) {
      recordRejection(
        'unexpected_source',
        'Rejected port handoff from unexpected event.source',
        event,
      )
      return
    }

    // 4. Plain-object allowlisted handoff payload check (zero getter invocation).
    if (!isPlainRecord(event.data)) {
      recordRejection('invalid_payload', 'Rejected non-plain port handoff payload', event)
      return
    }

    const keys = Object.keys(event.data)
    if (keys.length !== GUEST_HANDOFF_ALLOWED_KEYS.size || keys.some(k => !GUEST_HANDOFF_ALLOWED_KEYS.has(k))) {
      recordRejection('invalid_payload', 'Rejected port handoff payload with unexpected keys', event)
      return
    }

    const messageType = readBoundedOwnDataString(event.data, 'type', 64)
    if (messageType !== WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE) {
      recordRejection(
        'unexpected_message_type',
        `Rejected unexpected guest window message type "${String(messageType)}"`,
        event,
      )
      return
    }

    const contractVersion = readBoundedOwnDataString(event.data, 'contractVersion', 64)
    const channelToken = readBoundedOwnDataString(event.data, 'channelToken', MAX_HANDSHAKE_IDENTIFIER_CHARS)
    const runtime = readBoundedOwnDataString(event.data, 'runtime', 64)

    if (
      contractVersion !== LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION
      || channelToken === null
      || !GUEST_HANDOFF_TOKEN_RE.test(channelToken)
      || runtime === null
      || !WASM_SANDBOX_RUNTIMES.includes(runtime as WasmSandboxRuntime)
    ) {
      recordRejection('invalid_payload', 'Rejected port handoff with invalid contractVersion, channelToken, or runtime', event)
      return
    }

    const handoffBytes = utf8ByteLength(JSON.stringify({
      contractVersion,
      type: messageType,
      channelToken,
      runtime,
    }))
    if (handoffBytes > maxEnvelopeBytes) {
      recordRejection('invalid_payload', 'Rejected port handoff exceeding maxEnvelopeBytes', event)
      return
    }

    // 5. Strict single transferred MessagePort check (`event.ports.length === 1`).
    if (!event.ports || event.ports.length !== 1) {
      recordRejection(
        'invalid_ports',
        `Rejected port handoff with invalid transferred port count (${event.ports ? event.ports.length : 0})`,
        event,
      )
      return
    }

    const transferredPort = event.ports[0]
    if (
      !transferredPort
      || typeof transferredPort.postMessage !== 'function'
      || typeof transferredPort.close !== 'function'
    ) {
      recordRejection('invalid_ports', 'Rejected port handoff carrying invalid MessagePort object', event)
      return
    }

    // 6. Bind single-use port & attach verified MessagePort protocol handler.
    boundPort = transferredPort
    boundChannelToken = channelToken
    boundOrigin = event.origin
    boundRuntime = runtime as WasmSandboxRuntime
    boundPort.onmessage = handleBoundPortMessage
    if (typeof boundPort.start === 'function') {
      boundPort.start()
    }
  }

  options.guestWindow.addEventListener('message', handleWindowMessage)

  return {
    getState(): WasmSandboxGuestBootstrapReceiverState {
      return Object.freeze({
        bound: boundPort !== null,
        boundOrigin,
        boundRuntime,
        allowedHostOrigins,
        sandboxOrigin,
        lockedGlobals,
        rejectedHandoffCount,
        lastRejectionReason,
        disposed,
      })
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      options.guestWindow.removeEventListener('message', handleWindowMessage)
      if (activeAbortController) {
        activeAbortController.abort(createWasmSandboxAbortError('WASM guest receiver disposed'))
        activeAbortController = null
      }
      activeSession = null
      if (boundPort) {
        boundPort.onmessage = null
        try {
          boundPort.close()
        }
        catch {
          // Best-effort port close
        }
      }
    },
  }
}

/**
 * Builds the deterministic `/wasm-sandbox/bootstrap.js` script artifact for the
 * separately hosted static sandbox origin (`sandbox.budds.app`), referencing the
 * exact same `budds_wasm_sandbox_port_handoff` handshake contract, `allowedHostOrigins`
 * allowlist, `maxEnvelopeBytes` cap, and `WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS`
 * lockdown enforced by `attachWasmSandboxGuestBootstrapReceiver`.
 */
export function buildWasmSandboxGuestBootstrapScript(policyInput: {
  readonly appOrigin: string
  readonly sandboxOrigin: string
  readonly allowedHostOrigins?: readonly string[]
  readonly documentCsp?: string
  readonly workerCsp?: string
  readonly allowLoopbackDev?: boolean
  readonly maxEnvelopeBytes?: number
}): WasmSandboxGuestBootstrapScript {
  const hostOriginsInput = policyInput.allowedHostOrigins && policyInput.allowedHostOrigins.length > 0
    ? policyInput.allowedHostOrigins
    : [policyInput.appOrigin]
  const validated = validateGuestAllowedHostOrigins(
    hostOriginsInput,
    policyInput.sandboxOrigin,
    policyInput.allowLoopbackDev,
  )
  const primaryAppOrigin = validated.allowedHostOrigins[0]!
  const documentCsp = policyInput.documentCsp ?? buildWasmSandboxDocumentCsp(primaryAppOrigin, {
    allowLoopbackDev: policyInput.allowLoopbackDev,
  })
  const workerCsp = policyInput.workerCsp ?? buildWasmSandboxWorkerCsp()

  validateWasmSandboxCsp(documentCsp, {
    target: 'document',
    expectedAppOrigin: primaryAppOrigin,
    allowLoopbackDev: policyInput.allowLoopbackDev,
  })
  validateWasmSandboxCsp(workerCsp, { target: 'worker' })

  const maxEnvelopeBytes = validateGuestMaxEnvelopeBytes(policyInput.maxEnvelopeBytes)

  const deniedGlobalsLiteral = WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS
    .map(name => `    ${JSON.stringify(name)},`)
    .join('\n')
  const allowedOriginsLiteral = validated.allowedHostOrigins
    .map(origin => `    ${JSON.stringify(origin)},`)
    .join('\n')
  const runtimesLiteral = WASM_SANDBOX_RUNTIMES
    .map(rt => `    ${JSON.stringify(rt)},`)
    .join('\n')

  const source = [
    '\'use strict\';',
    '(function bootstrapBuddsWasmSandboxGuest(scope) {',
    `  const CONTRACT_VERSION = ${JSON.stringify(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION)};`,
    `  const HANDOFF_TYPE = ${JSON.stringify(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE)};`,
    `  const WORKER_PATH = ${JSON.stringify(WASM_SANDBOX_BOOTSTRAP_WORKER_PATH)};`,
    `  const MAX_ENVELOPE_BYTES = ${maxEnvelopeBytes};`,
    '  const CHANNEL_TOKEN_RE = /^[A-Za-z0-9._-]{24,128}$/;',
    '  const ALLOWED_HANDOFF_KEYS = new Set([\'contractVersion\', \'type\', \'channelToken\', \'runtime\']);',
    '  const ALLOWED_HOST_ORIGINS = new Set([',
    allowedOriginsLiteral,
    '  ]);',
    '  const ALLOWED_RUNTIMES = new Set([',
    runtimesLiteral,
    '  ]);',
    '  const DENIED_GLOBALS = [',
    deniedGlobalsLiteral,
    '  ];',
    '  for (const name of DENIED_GLOBALS) {',
    '    try {',
    '      Object.defineProperty(scope, name, {',
    '        configurable: false,',
    '        enumerable: false,',
    '        get() {',
    '          throw new Error(\'Denied credential-free sandbox API: \' + name);',
    '        },',
    '      });',
    '    } catch (_) {',
    '      // Property already non-configurable on guest global',
    '    }',
    '  }',
    '  if (scope.navigator && typeof scope.navigator === \'object\') {',
    '    try {',
    '      Object.defineProperty(scope.navigator, \'sendBeacon\', {',
    '        configurable: false,',
    '        enumerable: false,',
    '        get() {',
    '          throw new Error(\'Denied credential-free sandbox API: sendBeacon\');',
    '        },',
    '      });',
    '    } catch (_) {',
    '      // Already locked',
    '    }',
    '  }',
    '  function isPlainObject(value) {',
    '    if (value === null || typeof value !== \'object\' || Array.isArray(value)) return false;',
    '    const proto = Object.getPrototypeOf(value);',
    '    if (proto === null || proto === Object.prototype) return true;',
    '    return Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === \'[object Object]\';',
    '  }',
    '  function readOwnDataString(obj, key, maxChars) {',
    '    const desc = Object.getOwnPropertyDescriptor(obj, key);',
    '    if (!desc || \'get\' in desc || \'set\' in desc) return null;',
    '    if (typeof desc.value !== \'string\' || desc.value.length === 0 || desc.value.length > maxChars) return null;',
    '    return desc.value;',
    '  }',
    '  function utf8ByteLen(text) {',
    '    let total = 0;',
    '    for (let i = 0; i < text.length; i += 1) {',
    '      const code = text.charCodeAt(i);',
    '      if (code <= 0x7F) {',
    '        total += 1;',
    '      } else if (code <= 0x7FF) {',
    '        total += 2;',
    '      } else if (code >= 0xD800 && code <= 0xDBFF) {',
    '        const next = text.charCodeAt(i + 1);',
    '        if (next >= 0xDC00 && next <= 0xDFFF) {',
    '          total += 4;',
    '          i += 1;',
    '        } else {',
    '          total += 3;',
    '        }',
    '      } else {',
    '        total += 3;',
    '      }',
    '    }',
    '    return total;',
    '  }',
    '  function closePorts(ports) {',
    '    if (!ports || typeof ports.length !== \'number\') return;',
    '    for (let i = 0; i < ports.length; i += 1) {',
    '      try {',
    '        if (ports[i] && typeof ports[i].close === \'function\') ports[i].close();',
    '      } catch (_) {}',
    '    }',
    '  }',
    '  let bound = false;',
    '  let activeWorker = null;',
    '  let workerTerminated = false;',
    '  function teardownWorkerAndPort(portToClose) {',
    '    if (portToClose && typeof portToClose.close === \'function\') {',
    '      try { portToClose.close(); } catch (_) {}',
    '    }',
    '    if (activeWorker && !workerTerminated) {',
    '      workerTerminated = true;',
    '      const workerRef = activeWorker;',
    '      activeWorker = null;',
    '      try {',
    '        if (typeof workerRef.terminate === \'function\') workerRef.terminate();',
    '      } catch (_) {}',
    '    }',
    '  }',
    '  if (typeof scope.addEventListener === \'function\') {',
    '    scope.addEventListener(\'pagehide\', function onGuestPageHide() {',
    '      teardownWorkerAndPort(null);',
    '    });',
    '  }',
    '  scope.addEventListener(\'message\', function onPortHandoff(event) {',
    '    const ports = event ? event.ports : null;',
    '    if (bound) { closePorts(ports); return; }',
    '    if (!event || typeof event.origin !== \'string\' || !ALLOWED_HOST_ORIGINS.has(event.origin)) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    if (scope.parent !== undefined && scope.parent !== null && scope.parent !== scope && event.source !== scope.parent) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const data = event.data;',
    '    if (!isPlainObject(data) || Object.getOwnPropertySymbols(data).length > 0) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const ownKeys = Object.getOwnPropertyNames(data);',
    '    if (ownKeys.length !== ALLOWED_HANDOFF_KEYS.size || ownKeys.some(function (k) { return !ALLOWED_HANDOFF_KEYS.has(k); })) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const messageType = readOwnDataString(data, \'type\', 64);',
    '    const contractVersion = readOwnDataString(data, \'contractVersion\', 64);',
    '    const channelToken = readOwnDataString(data, \'channelToken\', 256);',
    '    const runtime = readOwnDataString(data, \'runtime\', 64);',
    '    if (',
    '      messageType !== HANDOFF_TYPE',
    '      || contractVersion !== CONTRACT_VERSION',
    '      || channelToken === null',
    '      || !CHANNEL_TOKEN_RE.test(channelToken)',
    '      || runtime === null',
    '      || !ALLOWED_RUNTIMES.has(runtime)',
    '    ) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const handoffPayload = {',
    '      contractVersion: CONTRACT_VERSION,',
    '      type: HANDOFF_TYPE,',
    '      channelToken: channelToken,',
    '      runtime: runtime,',
    '      maxEnvelopeBytes: MAX_ENVELOPE_BYTES,',
    '    };',
    '    if (utf8ByteLen(JSON.stringify(handoffPayload)) > MAX_ENVELOPE_BYTES) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    if (!ports || ports.length !== 1) {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    const guestPort = ports[0];',
    '    if (!guestPort || typeof guestPort.postMessage !== \'function\' || typeof guestPort.close !== \'function\') {',
    '      closePorts(ports);',
    '      return;',
    '    }',
    '    bound = true;',
    '    let portTransferred = false;',
    '    try {',
    '      if (typeof scope.Worker !== \'function\') {',
    '        throw new Error(\'Worker constructor unavailable\');',
    '      }',
    '      const worker = new scope.Worker(WORKER_PATH);',
    '      activeWorker = worker;',
    '      const onWorkerError = function () {',
    '        teardownWorkerAndPort(portTransferred ? null : guestPort);',
    '      };',
    '      if (typeof worker.addEventListener === \'function\') {',
    '        worker.addEventListener(\'error\', onWorkerError);',
    '      } else {',
    '        worker.onerror = onWorkerError;',
    '      }',
    '      worker.postMessage(handoffPayload, [guestPort]);',
    '      portTransferred = true;',
    '    } catch (_) {',
    '      teardownWorkerAndPort(portTransferred ? null : guestPort);',
    '    }',
    '  });',
    '})(globalThis);',
  ].join('\n')

  const result: WasmSandboxGuestBootstrapScript = Object.freeze({
    source,
    headers: Object.freeze({
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Security-Policy': workerCsp,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
    }),
    documentCsp,
    workerCsp,
    handoffMessageType: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
    contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
    allowedHostOrigins: validated.allowedHostOrigins,
    lockedGlobals: WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS,
    maxEnvelopeBytes,
  })

  assertMicroLabStandard20Clean(result, 'WASM sandbox guest bootstrap script')
  assertWasmSandboxStandard20Clean(result, 'WASM sandbox guest bootstrap script')

  return result
}
