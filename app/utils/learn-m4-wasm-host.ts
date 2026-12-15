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
  type SandboxToHostMessage,
  type ValidatedWasmSandboxOriginPolicy,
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

  const source = [
    '\'use strict\';',
    '(function lockDownCredentialFreeWorkerScope(scope) {',
    '  const deniedGlobals = [',
    '    \'fetch\',',
    '    \'XMLHttpRequest\',',
    '    \'WebSocket\',',
    '    \'EventSource\',',
    '    \'caches\',',
    '    \'indexedDB\',',
    '    \'localStorage\',',
    '    \'sessionStorage\',',
    '    \'BroadcastChannel\',',
    '    \'SharedWorker\',',
    '    \'document\',',
    '    \'cookie\',',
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
 * after verifying the iframe is mounted with strict `allow-scripts`-only policy,
 * and removes the iframe cleanly on `terminate()`.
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
            type: 'bind_message_port',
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
