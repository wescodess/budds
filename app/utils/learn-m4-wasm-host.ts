import {
  assertMicroLabStandard20Clean,
} from '#shared/learn-m4-microlabs'
import {
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
  WASM_SANDBOX_LIMITS,
  WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
  WASM_SANDBOX_RUNTIMES,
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
 * Builds the deterministic guest worker bootstrap source template with explicit
 * runtime shadowing/denial of credential, storage, and network globals inside the
 * isolated worker scope (`connect-src 'none'` + JS global denial defense-in-depth).
 */
export function buildWasmSandboxGuestWorkerBootstrapSource(
  workerCspOverride?: string,
): WasmSandboxGuestWorkerBootstrap {
  const workerCsp = workerCspOverride ?? buildWasmSandboxWorkerCsp()
  validateWasmSandboxCsp(workerCsp, { target: 'worker' })

  const deniedGlobalsLines = WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS
    .map(name => `    '${name}',`)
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
  ].join('\n')

  const result: WasmSandboxGuestWorkerBootstrap = Object.freeze({
    source,
    headers: Object.freeze({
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
const GUEST_HANDOFF_TOKEN_RE = /^[A-Za-z0-9._-]{16,256}$/u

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
    `  const MAX_ENVELOPE_BYTES = ${maxEnvelopeBytes};`,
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
    '  let bound = false;',
    '  function closePorts(ports) {',
    '    if (!ports) return;',
    '    for (let i = 0; i < ports.length; i += 1) {',
    '      try { ports[i].close(); } catch (_) {}',
    '    }',
    '  }',
    '  scope.addEventListener(\'message\', function onPortHandoff(event) {',
    '    if (bound) { closePorts(event.ports); return; }',
    '    if (typeof event.origin !== \'string\' || !ALLOWED_HOST_ORIGINS.has(event.origin)) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    const data = event.data;',
    '    if (!data || typeof data !== \'object\' || Array.isArray(data)) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    if (data.type !== HANDOFF_TYPE || data.contractVersion !== CONTRACT_VERSION) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    if (typeof data.channelToken !== \'string\' || data.channelToken.length < 16 || data.channelToken.length > 256) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    if (typeof data.runtime !== \'string\' || !ALLOWED_RUNTIMES.has(data.runtime)) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    if (!event.ports || event.ports.length !== 1) {',
    '      closePorts(event.ports);',
    '      return;',
    '    }',
    '    bound = true;',
    '    const guestPort = event.ports[0];',
    '    const worker = new Worker(\'/wasm-sandbox/worker.js\');',
    '    worker.postMessage({',
    '      contractVersion: CONTRACT_VERSION,',
    '      type: HANDOFF_TYPE,',
    '      channelToken: data.channelToken,',
    '      runtime: data.runtime,',
    '      maxEnvelopeBytes: MAX_ENVELOPE_BYTES,',
    '    }, [guestPort]);',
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
