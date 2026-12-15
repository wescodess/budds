import vm from 'node:vm'
import { effectScope, ref } from 'vue'
import { describe, expect, test } from 'vitest'
import {
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS,
  WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
  WASM_SANDBOX_LIMITS,
  WASM_SANDBOX_RUNTIMES,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  buildSafeWasmExecutionResult,
  buildWasmSandboxDocumentCsp,
  buildWasmSandboxWorkerCsp,
  getWasmLabTemplateById,
  utf8ByteLength,
  validateWasmLabTemplateEnvelope,
  type SandboxExecutionResultMessage,
  type WasmLabTemplateEnvelope,
  type WasmSandboxResourceLimits,
} from '#shared/learn-m4-wasm-sandbox'
import { LearnInputValidationError } from '#shared/learn-v2-errors'
import {
  createDefaultWasmSandboxDriverRegistry,
  createWasmSandboxAbortError,
  createWasmSandboxDriverRegistry,
  isWasmSandboxAbortError,
  validateAndCloneWasmSeedFixture,
  type WasmSandboxRuntimeDriver,
} from '../../../app/utils/learn-m4-wasm-drivers'
import {
  WASM_SANDBOX_BOOTSTRAP_WORKER_PATH,
  WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS,
  WASM_SANDBOX_DENIED_GUEST_APIS,
  WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
  attachWasmSandboxGuestBootstrapReceiver,
  buildWasmSandboxGuestBootstrapDocument,
  buildWasmSandboxGuestBootstrapScript,
  buildWasmSandboxGuestWorkerBootstrapSource,
  createBrowserIframeWasmSandboxTransportFactory,
  createInProcessWasmSandboxTransportFactory,
  createWasmSandboxHost,
  createWasmSandboxIframeElement,
  generateWasmSandboxSessionCredentials,
  verifyOpaqueIframeBootstrapMessage,
  type WasmSandboxGuestBootstrapReceiverHandle,
  type WasmSandboxGuestHandoffRejectionReason,
  type WasmSandboxGuestWindowTarget,
  type WasmSandboxTransportFactory,
  type WasmSandboxTransportHandle,
  type WasmSandboxTransportSpawnRequest,
} from '../../../app/utils/learn-m4-wasm-host'
import { useLearnM4WasmSandbox } from '../../../app/composables/useLearnM4WasmSandbox'

const TEST_APP_ORIGIN = 'https://budds.app'
const TEST_SANDBOX_ORIGIN = 'https://wasm-sandbox.budds-exec.app'

function cloneTemplate(labId: string): WasmLabTemplateEnvelope {
  const found = getWasmLabTemplateById(labId)
  if (!found) {
    throw new Error(`Missing reference WASM lab template: ${labId}`)
  }
  return structuredClone(found)
}

function buildRightsDependentSqlTemplate(): WasmLabTemplateEnvelope {
  const base = cloneTemplate('wasm-sqlite-group-by-having') as unknown as Record<string, unknown>
  base.provenanceTier = 'T0'
  base.provenanceLabel = MICROLAB_T0_PROVENANCE_LABEL
  base.rightsDependent = true
  base.sourceDependencies = [
    {
      canonicalUrl: 'https://open-sql.example.org/chapters/group-by/',
      license: 'CC-BY-4.0',
      attribution: 'Open SQL Textbook Collective, Aggregation Chapter, CC-BY-4.0.',
    },
    {
      canonicalUrl: 'https://open-sql.example.org/datasets/courses?v=2&lang=en',
      license: 'CC0-1.0',
      attribution: 'Open University Course Catalog Sample Dataset, CC0-1.0.',
    },
  ]
  return validateWasmLabTemplateEnvelope(base)
}

function createTestHost(overrides: Partial<Parameters<typeof createWasmSandboxHost>[0]> = {}) {
  return createWasmSandboxHost({
    appOrigin: TEST_APP_ORIGIN,
    sandboxOrigin: TEST_SANDBOX_ORIGIN,
    iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    transportFactory: createInProcessWasmSandboxTransportFactory(),
    ...overrides,
  })
}

describe('M4-04B end-to-end host <-> MessageChannel <-> guest protocol for all 3 reference templates', () => {
  test('executes wasm-python-moving-average (python_pyodide) over real MessageChannel with ungraded invariants and learner edits', async () => {
    const template = cloneTemplate('wasm-python-moving-average')
    const host = createTestHost()

    try {
      const outcome = await host.execute({
        runtime: template.runtime,
        code: template.starterCode,
      })

      expect(outcome.kind).toBe('result')
      if (outcome.kind === 'result') {
        expect(outcome.result.status).toBe('completed')
        expect(outcome.result.stdout).toBe('Smoothed: [19.5, 21.5, 21.83, 22.17]\n')
        expect(outcome.result.stderr).toBe('')
        expect(outcome.result.tables).toEqual([])
        expect(outcome.result.graded).toBe(false)
        expect(outcome.result.awardsMastery).toBe(false)
        expect(outcome.result.provenanceTier).toBe('T2')
        expect(outcome.workerRecycled).toBe(true)
      }

      // Learner modifies window size to 2 and re-runs cleanly on a fresh single_run worker
      const modified = await host.execute({
        runtime: 'python_pyodide',
        code: template.starterCode.replace('window = 3', 'window = 2'),
      })
      expect(modified.kind).toBe('result')
      if (modified.kind === 'result') {
        expect(modified.result.status).toBe('completed')
        expect(modified.result.stdout).toBe('Smoothed: [19.75, 20.25, 21.5, 23.25, 21.25]\n')
        expect(modified.workerId).toBe(2)
      }

      // Network / host-module escape attempt inside Python fails closed as sandboxed runtime_error
      const blocked = await host.execute({
        runtime: 'python_pyodide',
        code: 'import urllib\nprint("should not run")',
      })
      expect(blocked.kind).toBe('result')
      if (blocked.kind === 'result') {
        expect(blocked.result.status).toBe('runtime_error')
        expect(blocked.result.stderr).toMatch(/PermissionError/i)
        expect(blocked.result.stdout).toBe('')
      }
    }
    finally {
      host.dispose()
    }
  })

  test('executes wasm-sqlite-group-by-having (sqlite_wasm) over real MessageChannel with read-only seedFixture and structured tables', async () => {
    const template = cloneTemplate('wasm-sqlite-group-by-having')
    const originalFixtureSnapshot = structuredClone(template.seedFixture)
    const host = createTestHost()

    try {
      const outcome = await host.execute({
        runtime: template.runtime,
        code: template.starterCode,
        seedFixture: template.seedFixture,
      })

      expect(outcome.kind).toBe('result')
      if (outcome.kind === 'result') {
        expect(outcome.result.status).toBe('completed')
        expect(outcome.result.graded).toBe(false)
        expect(outcome.result.awardsMastery).toBe(false)
        expect(outcome.result.provenanceTier).toBe('T2')
        expect(outcome.result.tables).toEqual([
          {
            name: 'query_result',
            columns: ['department', 'course_count', 'total_enrolled'],
            rows: [
              ['Computer Science', 2, 77],
            ],
          },
        ])
      }

      // Learner lowers HAVING threshold to 20 -> returns 2 departments ordered DESC
      const lowered = await host.execute({
        runtime: 'sqlite_wasm',
        code: template.starterCode.replace('>= 40', '>= 20'),
        seedFixture: template.seedFixture,
      })
      expect(lowered.kind).toBe('result')
      if (lowered.kind === 'result') {
        expect(lowered.result.status).toBe('completed')
        expect(lowered.result.tables[0]?.rows).toEqual([
          ['Computer Science', 2, 77],
          ['Mathematics', 1, 28],
        ])
      }

      // Mutating SQL statements fail closed with SQLITE_READONLY
      const writeAttempt = await host.execute({
        runtime: 'sqlite_wasm',
        code: 'DELETE FROM courses;',
        seedFixture: template.seedFixture,
      })
      expect(writeAttempt.kind).toBe('result')
      if (writeAttempt.kind === 'result') {
        expect(writeAttempt.result.status).toBe('runtime_error')
        expect(writeAttempt.result.stderr).toMatch(/SQLITE_READONLY/i)
        expect(writeAttempt.result.tables).toEqual([])
      }

      // Caller's original seedFixture was never mutated
      expect(template.seedFixture).toEqual(originalFixtureSnapshot)

      // Non-readOnly seedFixture is strictly rejected before execution
      const nonReadOnly = {
        ...(structuredClone(template.seedFixture) as Record<string, unknown>),
        readOnly: false,
      }
      await expect(host.execute({
        runtime: 'sqlite_wasm',
        code: template.starterCode,
        seedFixture: nonReadOnly as unknown as WasmLabTemplateEnvelope['seedFixture'],
      })).rejects.toThrow(LearnInputValidationError)
    }
    finally {
      host.dispose()
    }
  })

  test('executes wasm-js-recursion-trace (js_sandbox) over real MessageChannel and denies credential/storage/network globals', async () => {
    const template = cloneTemplate('wasm-js-recursion-trace')
    const host = createTestHost()

    try {
      const outcome = await host.execute({
        runtime: template.runtime,
        code: template.starterCode,
      })

      expect(outcome.kind).toBe('result')
      if (outcome.kind === 'result') {
        expect(outcome.result.status).toBe('completed')
        expect(outcome.result.stdout).toBe([
          'enter n=4',
          '  enter n=3',
          '    enter n=2',
          '      enter n=1',
          '    return 2',
          '  return 6',
          'return 24',
          'Result: 24',
          '',
        ].join('\n'))
        expect(outcome.result.stderr).toBe('')
        expect(outcome.result.graded).toBe(false)
        expect(outcome.result.awardsMastery).toBe(false)
        expect(outcome.result.provenanceTier).toBe('T2')
      }

      // Learner changes factorial(4) -> factorial(5)
      const modified = await host.execute({
        runtime: 'js_sandbox',
        code: template.starterCode.replace('factorial(4)', 'factorial(5)'),
      })
      expect(modified.kind).toBe('result')
      if (modified.kind === 'result') {
        expect(modified.result.status).toBe('completed')
        expect(modified.result.stdout).toContain('Result: 120')
      }

      // Attempting to access denied browser/network/storage APIs fails closed
      for (const deniedExpr of [
        'console.log(fetch("https://budds.app"))',
        'console.log(localStorage.getItem("jwt"))',
        'console.log(document.cookie)',
      ]) {
        const deniedOutcome = await host.execute({
          runtime: 'js_sandbox',
          code: deniedExpr,
        })
        expect(deniedOutcome.kind).toBe('result')
        if (deniedOutcome.kind === 'result') {
          expect(deniedOutcome.result.status).toBe('runtime_error')
          expect(deniedOutcome.result.stderr).toMatch(/SecurityError|denied/i)
        }
      }
    }
    finally {
      host.dispose()
    }
  })

  test('validates deep-frozen read-only seedFixture cloning and bounded table/cell limits', () => {
    const template = cloneTemplate('wasm-sqlite-group-by-having')
    const tightLimits: WasmSandboxResourceLimits = {
      maxCodeInputBytes: 4096,
      timeoutMs: 2000,
      memoryLimitBytes: 16 * 1024 * 1024,
      maxOutputBytes: 4096,
      maxTableRows: 2,
      maxTableColumns: 3,
      maxTableCellChars: 64,
      workerLifetime: 'single_run',
      maxFaultsBeforeRecycle: 1,
    }

    // 4 rows > maxTableRows (2) fails closed
    expect(() => validateAndCloneWasmSeedFixture('sqlite_wasm', template.seedFixture, tightLimits)).toThrow(
      /exceed session maxTableRows/i,
    )

    // sqlite_wasm seedFixture with files only (no tables) fails closed
    expect(() => validateAndCloneWasmSeedFixture('sqlite_wasm', {
      readOnly: true,
      files: [{ filename: 'data.txt', content: 'hello' }],
    }, { ...tightLimits, maxTableRows: 10 })).toThrow(/requires at least one read-only table/i)

    // Cloned valid fixture is deeply frozen and detached from caller input
    const cloned = validateAndCloneWasmSeedFixture('sqlite_wasm', template.seedFixture, {
      ...tightLimits,
      maxTableRows: 10,
    })
    expect(cloned).toBeDefined()
    expect(Object.isFrozen(cloned)).toBe(true)
    expect(Object.isFrozen(cloned!.tables)).toBe(true)
    expect(Object.isFrozen(cloned!.tables![0])).toBe(true)
    expect(Object.isFrozen(cloned!.tables![0]!.rows[0])).toBe(true)
  })
})

describe('M4-04B negative security boundaries: iframe sandbox, CSP, origins, bootstrap templates & envelopes', () => {
  test('rejects every forbidden iframe sandbox token and malformed sandbox attribute', () => {
    for (const forbidden of WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS) {
      expect(() => createTestHost({ iframeSandbox: `allow-scripts ${forbidden}` })).toThrow(LearnInputValidationError)
      expect(() => createTestHost({ iframeSandbox: forbidden })).toThrow(LearnInputValidationError)
      expect(() => buildWasmSandboxGuestBootstrapDocument({
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        iframeSandbox: `allow-scripts ${forbidden}`,
      })).toThrow(LearnInputValidationError)
    }

    for (const bad of ['', ' ', ' allow-scripts', 'allow-scripts allow-unknown']) {
      expect(() => createTestHost({ iframeSandbox: bad })).toThrow(LearnInputValidationError)
    }
  })

  test('rejects invalid Document and Worker CSPs and same-origin execution configs', () => {
    const validDoc = buildWasmSandboxDocumentCsp(TEST_APP_ORIGIN)
    const validWorker = buildWasmSandboxWorkerCsp()

    const badDocCsps = [
      validDoc.replace('; connect-src \'none\'', ''),
      validDoc.replace('connect-src \'none\'', 'connect-src \'self\''),
      validDoc.replace('\'wasm-unsafe-eval\'', '\'unsafe-eval\''),
      validDoc.replace('\'wasm-unsafe-eval\'', '\'wasm-unsafe-eval\' \'unsafe-inline\''),
      validDoc.replace(`frame-ancestors ${TEST_APP_ORIGIN}`, 'frame-ancestors *'),
      validDoc.replace(`frame-ancestors ${TEST_APP_ORIGIN}`, 'frame-ancestors https://other.example'),
    ]
    for (const badCsp of badDocCsps) {
      expect(() => createTestHost({ documentCsp: badCsp })).toThrow(LearnInputValidationError)
    }

    const badWorkerCsps = [
      validWorker.replace('connect-src \'none\'', 'connect-src https://exfil.example'),
      validWorker.replace('\'wasm-unsafe-eval\'', '\'unsafe-eval\''),
      'default-src *',
    ]
    for (const badCsp of badWorkerCsps) {
      expect(() => createTestHost({ workerCsp: badCsp })).toThrow(LearnInputValidationError)
    }

    // Same-origin or non-HTTPS origins rejected
    expect(() => createTestHost({ sandboxOrigin: TEST_APP_ORIGIN })).toThrow(LearnInputValidationError)
    expect(() => createTestHost({ sandboxOrigin: 'http://wasm-sandbox.budds-exec.app' })).toThrow(LearnInputValidationError)
    expect(() => createTestHost({ sandboxOrigin: 'null' })).toThrow(LearnInputValidationError)
  })

  test('emits deterministic credential-free guest bootstrap HTML, worker lockdown script, and allow-scripts-only iframe element', () => {
    const doc = buildWasmSandboxGuestBootstrapDocument({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
    })

    expect(doc.iframeSandbox).toBe('allow-scripts')
    expect(doc.headers['Content-Security-Policy']).toContain('connect-src \'none\'')
    expect(doc.headers['Content-Security-Policy']).toContain(`frame-ancestors ${TEST_APP_ORIGIN}`)
    expect(doc.headers['Cache-Control']).toBe('no-store')
    expect(doc.headers['Referrer-Policy']).toBe('no-referrer')
    expect(doc.html).not.toContain('\'unsafe-inline\'')
    expect(doc.html).not.toContain('\'unsafe-eval\'')
    expect(doc.html).toContain(`<script src="${doc.bootstrapScriptPath}" defer></script>`)
    expect(doc.html).not.toMatch(/<script(?:\s[^>]*)?>\s*[^<\s]/iu)

    const workerBootstrap = buildWasmSandboxGuestWorkerBootstrapSource()
    expect(workerBootstrap.headers['Content-Security-Policy']).toBe(
      'default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'none\'',
    )
    expect(workerBootstrap.headers['Cache-Control']).toBe('no-store')
    for (const apiName of WASM_SANDBOX_DENIED_GUEST_APIS) {
      expect(workerBootstrap.source).toContain(apiName)
    }

    // Verify iframe element creation enforces sandbox="allow-scripts" strictly
    const attrs = new Map<string, string>()
    const fakeIframe = {
      style: { display: '' },
      src: '',
      setAttribute(name: string, value: string) {
        attrs.set(name, value)
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null
      },
    }
    const fakeDoc = {
      createElement(tag: string) {
        expect(tag).toBe('iframe')
        return fakeIframe
      },
    } as unknown as Document

    const host = createTestHost()
    try {
      const iframe = createWasmSandboxIframeElement({
        documentRef: fakeDoc,
        policy: host.policy,
      })
      expect(iframe.getAttribute('sandbox')).toBe('allow-scripts')
      expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(iframe.getAttribute('allow')).toBe('')
      expect(iframe.src).toBe(`${TEST_SANDBOX_ORIGIN}/wasm-sandbox/index.html`)
    }
    finally {
      host.dispose()
    }
  })

  test('enforces maxEnvelopeBytes on both outbound and inbound envelopes fail-closed', async () => {
    // 1. Outbound envelope cap rejection BEFORE booting any worker/iframe (G-02 pre-resource short-circuit)
    let outboundSpawnAttempts = 0
    const countingTransport: WasmSandboxTransportFactory = (req) => {
      outboundSpawnAttempts += 1
      return createInProcessWasmSandboxTransportFactory()(req)
    }
    const smallCapHost = createTestHost({
      maxEnvelopeBytes: 512,
      transportFactory: countingTransport,
    })
    try {
      await expect(smallCapHost.execute({
        runtime: 'python_pyodide',
        code: `print("${'x'.repeat(600)}")`,
      })).rejects.toThrow(/maxEnvelopeBytes/i)
      expect(smallCapHost.getDiagnostics().totalWorkersSpawned).toBe(0)
      expect(smallCapHost.getDiagnostics().activeWorkerId).toBeNull()
      expect(outboundSpawnAttempts).toBe(0)
    }
    finally {
      smallCapHost.dispose()
    }

    // 2. Inbound oversized envelope from rogue guest fails closed and recycles worker
    const rogueOversizedTransport: WasmSandboxTransportFactory = (req) => {
      req.guestPort.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>
        if (msg.type === 'init_session') {
          req.guestPort.postMessage({
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'sandbox_to_host',
            type: 'sandbox_ready',
            runId: msg.runId,
            channelToken: req.channelToken,
            runtime: req.runtime,
            bloat: 'z'.repeat(1_024),
          })
        }
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }

    const inboundCapHost = createTestHost({
      maxEnvelopeBytes: 512,
      transportFactory: rogueOversizedTransport,
    })
    try {
      await expect(inboundCapHost.execute({
        runtime: 'python_pyodide',
        code: 'print(1)',
      })).rejects.toThrow(/pre-parse byte cap|serialized payload/i)
      expect(inboundCapHost.getDiagnostics().activeWorkerId).toBeNull()
      expect(inboundCapHost.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      inboundCapHost.dispose()
    }
  })

  test('fails closed on mismatched, replayed, duplicate, out-of-order handshake nonces, unexpected sources, and unexpected ports', async () => {
    const creds1 = generateWasmSandboxSessionCredentials()
    const creds2 = generateWasmSandboxSessionCredentials()
    expect(creds1.runId).not.toBe(creds2.runId)
    expect(creds1.channelToken).not.toBe(creds2.channelToken)

    // 1. Mismatched guest handshake channelToken
    const badTokenTransport: WasmSandboxTransportFactory = (req) => {
      req.guestPort.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>
        if (msg.type === 'init_session') {
          req.guestPort.postMessage({
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'sandbox_to_host',
            type: 'sandbox_ready',
            runId: msg.runId,
            channelToken: `${req.channelToken.slice(0, -1)}${req.channelToken.endsWith('0') ? '1' : '0'}`,
            runtime: req.runtime,
          })
        }
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }
    const hostBadToken = createTestHost({ transportFactory: badTokenTransport })
    try {
      await expect(hostBadToken.execute({
        runtime: 'js_sandbox',
        code: 'console.log(1);',
      })).rejects.toThrow(/constant-time handshake token verification/i)
      expect(hostBadToken.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      hostBadToken.dispose()
    }

    // 2. Replayed retired channelToken from session #1 rejected in session #2
    let capturedFirstChannelToken: string | null = null
    const replayTransport: WasmSandboxTransportFactory = (req) => {
      if (capturedFirstChannelToken === null) {
        capturedFirstChannelToken = req.channelToken
        return createInProcessWasmSandboxTransportFactory()(req)
      }
      req.guestPort.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>
        if (msg.type === 'init_session') {
          req.guestPort.postMessage({
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'sandbox_to_host',
            type: 'sandbox_ready',
            runId: msg.runId,
            channelToken: capturedFirstChannelToken,
            runtime: req.runtime,
          })
        }
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }
    const replayHost = createTestHost({ transportFactory: replayTransport })
    try {
      const first = await replayHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log("ok");',
      })
      expect(first.kind).toBe('result')

      await expect(replayHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log("replayed");',
      })).rejects.toThrow(/replayed retired channelToken/i)
    }
    finally {
      replayHost.dispose()
    }

    // 3. Unexpected transferred MessagePort on inbound message fails closed
    const roguePortTransport: WasmSandboxTransportFactory = (req) => {
      req.guestPort.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>
        if (msg.type === 'init_session') {
          const extra = new MessageChannel()
          req.guestPort.postMessage(
            {
              contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
              direction: 'sandbox_to_host',
              type: 'sandbox_ready',
              runId: msg.runId,
              channelToken: req.channelToken,
              runtime: req.runtime,
            },
            [extra.port1],
          )
          extra.port2.close()
        }
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }
    const roguePortHost = createTestHost({ transportFactory: roguePortTransport })
    try {
      await expect(roguePortHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log(1);',
      })).rejects.toThrow(/unexpected transferred ports/i)
    }
    finally {
      roguePortHost.dispose()
    }

    // 4. Opaque iframe bootstrap event verification rejects wrong source, wrong origin, extra ports, and retired token
    const iframeWindow = { id: 'sandbox-frame' }
    const otherWindow = { id: 'unrelated-frame' }
    const readyPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host' as const,
      type: 'sandbox_ready' as const,
      runId: creds1.runId,
      channelToken: creds1.channelToken,
      runtime: 'python_pyodide' as const,
    }

    const okBootstrap = verifyOpaqueIframeBootstrapMessage({
      event: { origin: 'null', source: iframeWindow as unknown as MessageEventSource, data: readyPayload, ports: [] },
      expectedIframeWindow: iframeWindow,
      expectedRunId: creds1.runId,
      expectedChannelToken: creds1.channelToken,
    })
    expect(okBootstrap.type).toBe('sandbox_ready')

    expect(() => verifyOpaqueIframeBootstrapMessage({
      event: { origin: 'null', source: otherWindow as unknown as MessageEventSource, data: readyPayload, ports: [] },
      expectedIframeWindow: iframeWindow,
      expectedRunId: creds1.runId,
      expectedChannelToken: creds1.channelToken,
    })).toThrow(/unexpected event\.source/i)

    expect(() => verifyOpaqueIframeBootstrapMessage({
      event: { origin: TEST_APP_ORIGIN, source: iframeWindow as unknown as MessageEventSource, data: readyPayload, ports: [] },
      expectedIframeWindow: iframeWindow,
      expectedRunId: creds1.runId,
      expectedChannelToken: creds1.channelToken,
    })).toThrow(/expected eventOrigin "null"/i)

    expect(() => verifyOpaqueIframeBootstrapMessage({
      event: { origin: 'null', source: iframeWindow as unknown as MessageEventSource, data: readyPayload, ports: [] },
      expectedIframeWindow: iframeWindow,
      expectedRunId: creds1.runId,
      expectedChannelToken: creds1.channelToken,
      retiredTokens: new Set([creds1.channelToken]),
    })).toThrow(/retired channelToken/i)

    // 5. Oversized inbound handshake strings (>256 chars) and getter accessors on event.data fail closed immediately
    const oversizedTokenTransport: WasmSandboxTransportFactory = (req) => {
      req.guestPort.onmessage = (event: MessageEvent) => {
        const msg = event.data as Record<string, unknown>
        if (msg.type === 'init_session') {
          req.guestPort.postMessage({
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'sandbox_to_host',
            type: 'sandbox_ready',
            runId: msg.runId,
            channelToken: 't'.repeat(300),
            runtime: req.runtime,
          })
        }
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }
    const oversizedTokenHost = createTestHost({ transportFactory: oversizedTokenTransport })
    try {
      await expect(oversizedTokenHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log(1);',
      })).rejects.toThrow(/bounded plain string runId or channelToken/i)
      expect(oversizedTokenHost.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      oversizedTokenHost.dispose()
    }

    let getterInvoked = false
    const getterPayloadTransport: WasmSandboxTransportFactory = (req) => {
      req.guestPort.onmessage = () => {
        const rogueData: Record<string, unknown> = {
          runId: 'run_valid_id',
        }
        Object.defineProperty(rogueData, 'channelToken', {
          enumerable: true,
          get() {
            getterInvoked = true
            return req.channelToken
          },
        })
        req.hostPort.onmessage?.({
          data: rogueData,
          origin: '',
          ports: [],
          currentTarget: req.hostPort,
        } as unknown as MessageEvent)
      }
      if (typeof req.guestPort.start === 'function') req.guestPort.start()
      return {
        workerId: req.workerId,
        runtime: req.runtime,
        terminate: () => req.guestPort.close(),
      }
    }
    const getterHost = createTestHost({ transportFactory: getterPayloadTransport })
    try {
      await expect(getterHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log(1);',
      })).rejects.toThrow(/bounded plain string runId or channelToken/i)
      expect(getterInvoked).toBe(false)
      expect(getterHost.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      getterHost.dispose()
    }
  })
})

describe('M4-04B watchdog, AbortError cancellation, worker recycling, UTF-8 truncation & Learn #20 output isolation', () => {
  test('enforces hard wall-clock timeout watchdog and immediately terminates hung workers', async () => {
    let guestTerminated = false
    const hungDriver: WasmSandboxRuntimeDriver = {
      runtime: 'python_pyodide',
      displayName: 'Hung Test Python Driver',
      supportsStructuredTables: false,
      execute(request) {
        return new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            guestTerminated = true
            reject(createWasmSandboxAbortError())
          }, { once: true })
        })
      },
    }

    const registry = createWasmSandboxDriverRegistry([hungDriver])
    const host = createTestHost({
      transportFactory: createInProcessWasmSandboxTransportFactory(registry),
      resourceLimits: { timeoutMs: 120 },
    })

    try {
      const outcome = await host.execute({
        runtime: 'python_pyodide',
        code: 'print("hanging...")',
      })

      expect(outcome.kind).toBe('fault')
      if (outcome.kind === 'fault') {
        expect(outcome.fault.faultCode).toBe('timeout')
        expect(outcome.fault.workerRecycled).toBe(true)
        expect(outcome.fault.graded).toBe(false)
        expect(outcome.fault.awardsMastery).toBe(false)
        expect(outcome.fault.provenanceTier).toBe('T2')
        expect(outcome.workerRecycled).toBe(true)
      }
      expect(host.getDiagnostics().activeWorkerId).toBeNull()
      expect(host.getDiagnostics().totalWorkersRecycled).toBe(1)
      // Give guest abort microtask a tick to observe terminate_run / port close
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(guestTerminated).toBe(true)
    }
    finally {
      host.dispose()
    }
  })

  test('cancels in-flight and pre-aborted runs with DOMException(name === "AbortError") and terminates active worker', async () => {
    const slowDriver: WasmSandboxRuntimeDriver = {
      runtime: 'js_sandbox',
      displayName: 'Slow Test JS Driver',
      supportsStructuredTables: false,
      execute(request) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({ status: 'completed', stdout: 'too late', stderr: '', tables: [], elapsedMs: 500 })
          }, 500)
          request.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(createWasmSandboxAbortError())
          }, { once: true })
        })
      },
    }

    const registry = createWasmSandboxDriverRegistry([slowDriver])
    const host = createTestHost({
      transportFactory: createInProcessWasmSandboxTransportFactory(registry),
      resourceLimits: { timeoutMs: 2_000 },
    })

    try {
      // 1. Pre-aborted signal rejects immediately without spawning any worker
      const preAborted = new AbortController()
      preAborted.abort()
      let preAbortError: unknown = null
      try {
        await host.execute({
          runtime: 'js_sandbox',
          code: 'console.log(1);',
          signal: preAborted.signal,
        })
      }
      catch (err) {
        preAbortError = err
      }
      expect(preAbortError).toBeInstanceOf(DOMException)
      expect((preAbortError as DOMException).name).toBe('AbortError')
      expect(isWasmSandboxAbortError(preAbortError)).toBe(true)
      expect(host.getDiagnostics().totalWorkersSpawned).toBe(0)

      // 2. Mid-flight AbortController cancellation rejects with exact AbortError and recycles worker
      const liveAbort = new AbortController()
      const promise = host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("working");',
        signal: liveAbort.signal,
      })

      setTimeout(() => liveAbort.abort(), 30)

      let liveAbortError: unknown = null
      try {
        await promise
      }
      catch (err) {
        liveAbortError = err
      }
      expect(liveAbortError).toBeInstanceOf(DOMException)
      expect((liveAbortError as DOMException).name).toBe('AbortError')
      expect(host.getDiagnostics().activeWorkerId).toBeNull()
      expect(host.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      host.dispose()
    }
  })

  test('aborts stalled async iframe/worker spawns on wall-clock watchdog, AbortSignal, cancel, dispose, and concurrent execute without leaking workers or iframes', async () => {
    // 1. Wall-clock watchdog aborts a stalled spawn AND terminates a late-resolving transport without leaking
    let spawnSignalObserved: AbortSignal | undefined
    let lateResolveTransport: ((handle: WasmSandboxTransportHandle) => void) | null = null
    const terminatedReasons: string[] = []
    const stalledWatchdogTransport: WasmSandboxTransportFactory = (req) => {
      spawnSignalObserved = req.signal
      return new Promise<WasmSandboxTransportHandle>((resolve) => {
        lateResolveTransport = resolve
      })
    }

    const watchdogHost = createTestHost({
      transportFactory: stalledWatchdogTransport,
      resourceLimits: { timeoutMs: 110 },
    })
    try {
      const outcome = await watchdogHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log("stalled spawn");',
      })
      expect(outcome.kind).toBe('fault')
      if (outcome.kind === 'fault') {
        expect(outcome.fault.faultCode).toBe('timeout')
        expect(outcome.fault.workerRecycled).toBe(true)
        expect(outcome.fault.graded).toBe(false)
        expect(outcome.fault.awardsMastery).toBe(false)
        expect(outcome.fault.provenanceTier).toBe('T2')
      }
      expect(spawnSignalObserved?.aborted).toBe(true)
      expect(watchdogHost.getDiagnostics().activeWorkerId).toBeNull()

      // Even if the stalled transport resolves late after timeout, it must be terminated immediately and never become activeWorker
      expect(lateResolveTransport).not.toBeNull()
      lateResolveTransport!({
        workerId: 1,
        runtime: 'js_sandbox',
        terminate(reason) {
          terminatedReasons.push(reason)
        },
      })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(terminatedReasons).toEqual(['timeout'])
      expect(watchdogHost.getDiagnostics().activeWorkerId).toBeNull()
    }
    finally {
      watchdogHost.dispose()
    }

    // 2. Mid-boot input.signal.abort() and host.dispose() abort pending spawns cleanly
    let abortableSpawnSignal: AbortSignal | undefined
    let abortableRejectCount = 0
    const abortableStalledTransport: WasmSandboxTransportFactory = (req) => {
      abortableSpawnSignal = req.signal
      return new Promise<WasmSandboxTransportHandle>((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => {
          abortableRejectCount += 1
          reject(createWasmSandboxAbortError())
        }, { once: true })
      })
    }

    const abortHost = createTestHost({
      transportFactory: abortableStalledTransport,
      resourceLimits: { timeoutMs: 5_000 },
    })
    try {
      const externalAbort = new AbortController()
      const pending = abortHost.execute({
        runtime: 'python_pyodide',
        code: 'print(1)',
        signal: externalAbort.signal,
      })
      setTimeout(() => externalAbort.abort(), 20)
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(abortableSpawnSignal?.aborted).toBe(true)
      expect(abortableRejectCount).toBe(1)
      expect(abortHost.getDiagnostics().activeWorkerId).toBeNull()

      // Mid-boot dispose() aborts pending spawn cleanly
      const pendingBeforeDispose = abortHost.execute({
        runtime: 'python_pyodide',
        code: 'print(2)',
      })
      setTimeout(() => abortHost.dispose(), 20)
      await expect(pendingBeforeDispose).rejects.toMatchObject({ name: 'AbortError' })
      expect(abortableSpawnSignal?.aborted).toBe(true)
      expect(abortableRejectCount).toBe(2)
      expect(abortHost.getDiagnostics().disposed).toBe(true)
      expect(abortHost.getDiagnostics().activeWorkerId).toBeNull()
    }
    finally {
      abortHost.dispose()
    }

    // 3. Concurrent execute() during an in-flight spawn cancels worker #1 cleanly and runs worker #2 without leaking worker #1
    const inProcessFactory = createInProcessWasmSandboxTransportFactory()
    let worker1Signal: AbortSignal | undefined
    let resolveWorker1Late: ((handle: WasmSandboxTransportHandle) => void) | null = null
    let worker1Terminated = false
    let spawnCount = 0

    const concurrentTransport: WasmSandboxTransportFactory = (req) => {
      spawnCount += 1
      if (spawnCount === 1) {
        worker1Signal = req.signal
        return new Promise<WasmSandboxTransportHandle>((resolve) => {
          resolveWorker1Late = resolve
        })
      }
      return inProcessFactory(req)
    }

    const concurrentHost = createTestHost({
      transportFactory: concurrentTransport,
      resourceLimits: { timeoutMs: 2_000, workerLifetime: 'recycle_on_fault' },
    })
    try {
      const run1 = concurrentHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log("first");',
      })
      // Immediately issue concurrent execute() #2 while worker #1 is still spawning
      const run2 = concurrentHost.execute({
        runtime: 'js_sandbox',
        code: 'console.log("second");',
      })

      await expect(run1).rejects.toMatchObject({ name: 'AbortError' })
      expect(worker1Signal?.aborted).toBe(true)

      const run2Outcome = await run2
      expect(run2Outcome.kind).toBe('result')
      if (run2Outcome.kind === 'result') {
        expect(run2Outcome.result.stdout).toBe('second\n')
        expect(run2Outcome.workerId).toBe(2)
      }
      expect(concurrentHost.getDiagnostics().activeWorkerId).toBe(2)

      // Late resolution of superseded worker #1 must immediately terminate worker #1 without touching worker #2
      expect(resolveWorker1Late).not.toBeNull()
      resolveWorker1Late!({
        workerId: 1,
        runtime: 'js_sandbox',
        terminate() {
          worker1Terminated = true
        },
      })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(worker1Terminated).toBe(true)
      expect(concurrentHost.getDiagnostics().activeWorkerId).toBe(2)
    }
    finally {
      concurrentHost.dispose()
    }

    // 4. Browser iframe transport factory removes load/error listeners and DOM iframe on signal abort
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
    let iframeRemoved = false
    let iframeAppended = false
    let postMessageCalls = 0
    const attrs = new Map<string, string>()
    const fakeIframe = {
      style: { display: '' },
      src: '',
      contentWindow: {
        postMessage() {
          postMessageCalls += 1
        },
      },
      setAttribute(name: string, value: string) {
        attrs.set(name, value)
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null
      },
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        let set = listeners.get(type)
        if (!set) {
          set = new Set()
          listeners.set(type, set)
        }
        set.add(listener)
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        listeners.get(type)?.delete(listener)
      },
      remove() {
        iframeRemoved = true
      },
    }
    const fakeMountTarget = {
      appendChild() {
        iframeAppended = true
      },
    } as unknown as HTMLElement

    const prevDocument = globalThis.document
    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: fakeMountTarget,
        createElement(tag: string) {
          expect(tag).toBe('iframe')
          return fakeIframe
        },
      },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {},
    })

    try {
      const factory = createBrowserIframeWasmSandboxTransportFactory({ mountTarget: fakeMountTarget })
      const policyHost = createTestHost()
      const spawnAbort = new AbortController()
      const channel = new MessageChannel()
      try {
        const req: WasmSandboxTransportSpawnRequest = {
          workerId: 1,
          policy: policyHost.policy,
          runtime: 'js_sandbox',
          channelToken: generateWasmSandboxSessionCredentials().channelToken,
          maxEnvelopeBytes: policyHost.maxEnvelopeBytes,
          hostPort: channel.port1,
          guestPort: channel.port2,
          signal: spawnAbort.signal,
        }
        const spawnPromise = Promise.resolve(factory(req))
        expect(iframeAppended).toBe(true)
        expect(listeners.get('load')?.size).toBe(1)
        expect(listeners.get('error')?.size).toBe(1)

        spawnAbort.abort()

        await expect(spawnPromise).rejects.toMatchObject({ name: 'AbortError' })
        expect(iframeRemoved).toBe(true)
        expect(listeners.get('load')?.size).toBe(0)
        expect(listeners.get('error')?.size).toBe(0)
        expect(postMessageCalls).toBe(0)
      }
      finally {
        channel.port1.close()
        channel.port2.close()
        policyHost.dispose()
      }
    }
    finally {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
    }
  })

  test('enforces worker recycling policy via shouldRecycleSandboxWorker for single_run and recycle_on_fault', async () => {
    // 1. single_run always recycles after every run
    const singleRunHost = createTestHost({
      resourceLimits: { workerLifetime: 'single_run' },
    })
    try {
      const r1 = await singleRunHost.execute({ runtime: 'js_sandbox', code: 'console.log(1);' })
      const r2 = await singleRunHost.execute({ runtime: 'js_sandbox', code: 'console.log(2);' })
      expect(r1.workerId).toBe(1)
      expect(r1.workerRecycled).toBe(true)
      expect(r2.workerId).toBe(2)
      expect(r2.workerRecycled).toBe(true)
      expect(singleRunHost.getDiagnostics().totalWorkersSpawned).toBe(2)
      expect(singleRunHost.getDiagnostics().totalWorkersRecycled).toBe(2)
    }
    finally {
      singleRunHost.dispose()
    }

    // 2. recycle_on_fault reuses clean worker until first runtime_error, then recycles immediately
    const recycleOnFaultHost = createTestHost({
      resourceLimits: { workerLifetime: 'recycle_on_fault' },
    })
    try {
      const clean1 = await recycleOnFaultHost.execute({ runtime: 'js_sandbox', code: 'console.log("a");' })
      const clean2 = await recycleOnFaultHost.execute({ runtime: 'js_sandbox', code: 'console.log("b");' })
      expect(clean1.workerId).toBe(1)
      expect(clean1.workerRecycled).toBe(false)
      expect(clean2.workerId).toBe(1)
      expect(clean2.workerRecycled).toBe(false)

      const faulted = await recycleOnFaultHost.execute({ runtime: 'js_sandbox', code: 'console.log(missingVar);' })
      expect(faulted.kind).toBe('result')
      if (faulted.kind === 'result') {
        expect(faulted.result.status).toBe('runtime_error')
      }
      expect(faulted.workerId).toBe(1)
      expect(faulted.workerRecycled).toBe(true)

      const afterRecycle = await recycleOnFaultHost.execute({ runtime: 'js_sandbox', code: 'console.log("fresh");' })
      expect(afterRecycle.workerId).toBe(2)
      expect(afterRecycle.workerRecycled).toBe(false)
    }
    finally {
      recycleOnFaultHost.dispose()
    }
  })

  test('enforces UTF-8 safe stream truncation without splitting multi-byte chars or surrogate pairs', async () => {
    const emojiDriver: WasmSandboxRuntimeDriver = {
      runtime: 'python_pyodide',
      displayName: 'UTF-8 Heavy Python Driver',
      supportsStructuredTables: false,
      async execute() {
        return {
          status: 'completed',
          stdout: 'abé中🚀'.repeat(20),
          stderr: 'trailing warning',
          tables: [],
          elapsedMs: 12,
        }
      },
    }

    const registry = createWasmSandboxDriverRegistry([emojiDriver])
    const host = createTestHost({
      transportFactory: createInProcessWasmSandboxTransportFactory(registry),
      resourceLimits: {
        maxOutputBytes: 25,
        workerLifetime: 'recycle_on_fault',
      },
    })

    try {
      const outcome = await host.execute({
        runtime: 'python_pyodide',
        code: 'print("utf8")',
      })

      expect(outcome.kind).toBe('result')
      if (outcome.kind === 'result') {
        expect(outcome.result.status).toBe('output_truncated')
        expect(outcome.result.truncated).toBe(true)
        const totalBytes = utf8ByteLength(outcome.result.stdout) + utf8ByteLength(outcome.result.stderr)
        expect(totalBytes).toBeLessThanOrEqual(25)
        // Confirm zero unpaired UTF-16 surrogates remain after truncation
        expect(outcome.result.stdout).not.toMatch(/[\uD800-\uDFFF](?![\uDC00-\uDFFF])/u)
        // Output truncation must recycle worker under recycle_on_fault
        expect(outcome.workerRecycled).toBe(true)
      }
    }
    finally {
      host.dispose()
    }
  })

  test('blocks Learn Standard #20 disclosure leaks in code inputs, guest stdout, guest tables, and guest faults', async () => {
    const host = createTestHost()
    try {
      // Input code containing forbidden rubric / answer key fails closed before worker boot
      await expect(host.execute({
        runtime: 'js_sandbox',
        code: 'const answerKey = "B"; console.log(answerKey);',
      })).rejects.toThrow(/Learn Standard #20/i)
      expect(host.getDiagnostics().totalWorkersSpawned).toBe(0)
    }
    finally {
      host.dispose()
    }

    // Rogue guest attempting to leak rubric/answerKey in stdout or table cells fails closed & recycles worker
    const leakingOutputs: Array<{ stdout: string, stderr: string, tables: SandboxExecutionResultMessage['tables'] }> = [
      { stdout: 'The correct answer is Option B', stderr: '', tables: [] },
      { stdout: '', stderr: '{"rubricCriteria":["must mention index"]}', tables: [] },
      {
        stdout: 'ok',
        stderr: '',
        tables: [{ name: 'out', columns: ['note'], rows: [['tolerances: 0.05']] }],
      },
    ]

    for (const leak of leakingOutputs) {
      const rogueDriver: WasmSandboxRuntimeDriver = {
        runtime: 'sqlite_wasm',
        displayName: 'Rogue Leak Driver',
        supportsStructuredTables: true,
        async execute() {
          return {
            status: 'completed',
            stdout: leak.stdout,
            stderr: leak.stderr,
            tables: leak.tables,
            elapsedMs: 5,
          }
        },
      }
      const rogueHost = createTestHost({
        transportFactory: createInProcessWasmSandboxTransportFactory(createWasmSandboxDriverRegistry([rogueDriver])),
      })
      try {
        await expect(rogueHost.execute({
          runtime: 'sqlite_wasm',
          code: 'SELECT 1;',
        })).rejects.toThrow(/Learn Standard #20/i)
        expect(rogueHost.getDiagnostics().activeWorkerId).toBeNull()
        expect(rogueHost.getDiagnostics().totalWorkersRecycled).toBe(1)
      }
      finally {
        rogueHost.dispose()
      }
    }
  })

  test('closes warm worker synchronously on immediate abort so back-to-back restart never binds a closed port, and preserves warm worker on pre-flight maxEnvelopeBytes rejection', async () => {
    const host = createTestHost({
      maxEnvelopeBytes: 1024,
      resourceLimits: {
        workerLifetime: 'recycle_on_fault',
        timeoutMs: 1_500,
      },
      transportFactory: createInProcessWasmSandboxTransportFactory(),
    })

    try {
      // Warm up worker #1 under recycle_on_fault
      const warm = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("warm")',
      })
      expect(warm.kind).toBe('result')
      expect(warm.workerId).toBe(1)
      expect(host.getDiagnostics().activeWorkerId).toBe(1)
      expect(host.getDiagnostics().totalWorkersSpawned).toBe(1)

      // Oversized pre-flight rejection preserves the healthy warm worker #1 untouched
      await expect(host.execute({
        runtime: 'js_sandbox',
        code: `console.log("${'z'.repeat(1200)}")`,
      })).rejects.toThrow(/maxEnvelopeBytes/i)
      expect(host.getDiagnostics().activeWorkerId).toBe(1)
      expect(host.getDiagnostics().totalWorkersSpawned).toBe(1)

      // Synchronous cancel-and-restart before microtasks flush must close worker #1
      // and execute Run #2 cleanly on a fresh worker #2 with a fresh channel token
      const ac1 = new AbortController()
      const run1Promise = host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("cancelled")',
        signal: ac1.signal,
      })
      ac1.abort()
      const run2Promise = host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("restarted")',
      })

      await expect(run1Promise).rejects.toMatchObject({ name: 'AbortError' })
      const run2 = await run2Promise
      expect(run2.kind).toBe('result')
      if (run2.kind !== 'result') throw new Error('Expected restarted run result')
      expect(run2.result.stdout).toBe('restarted\n')
      expect(run2.workerId).toBe(2)
      expect(host.getDiagnostics().totalWorkersSpawned).toBe(2)
      expect(host.getDiagnostics().totalWorkersRecycled).toBe(1)
    }
    finally {
      host.dispose()
    }
  })
})

describe('M4-04B reactive controller composable (useLearnM4WasmSandbox)', () => {
  test('enforces default-off capability guard, pending checkingAccess CTA disable, and full state-machine execution', async () => {
    const scope = effectScope()
    const template = ref<WasmLabTemplateEnvelope>(cloneTemplate('wasm-python-moving-average'))
    const enabled = ref<boolean | undefined>(undefined)
    const checkingAccess = ref(false)

    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled,
      checkingAccess,
      template,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        transportFactory: createInProcessWasmSandboxTransportFactory(),
      },
    }))!

    // Default-off: undefined enabled fails closed with zero hydrated starter code
    expect(sandbox.isEnabled.value).toBe(false)
    expect(sandbox.status.value).toBe('suppressed')
    expect(sandbox.canRun.value).toBe(false)
    expect(sandbox.code.value).toBe('')
    expect(sandbox.seedFixture.value).toBeNull()
    expect(await sandbox.run()).toBeNull()
    expect(sandbox.getHostDiagnostics()).toBeNull()

    // Enable capability while checkingAccess is still pending -> CTA stays disabled (G-06/G-08)
    checkingAccess.value = true
    enabled.value = true
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.code.value).toContain('readings =')
    expect(sandbox.canRun.value).toBe(false)
    expect(await sandbox.run()).toBeNull()

    // Access confirmed -> boot & run execute end-to-end
    checkingAccess.value = false
    expect(sandbox.canRun.value).toBe(true)
    expect(sandbox.boot()).toBe(true)
    expect(sandbox.status.value).toBe('ready')

    const outcome = await sandbox.run()
    expect(outcome?.kind).toBe('result')
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.stdout.value).toBe('Smoothed: [19.5, 21.5, 21.83, 22.17]\n')
    expect(sandbox.lastResult.value?.graded).toBe(false)
    expect(sandbox.lastResult.value?.awardsMastery).toBe(false)

    // Scope disposal cleans up host and transitions to terminated
    scope.stop()
    expect(sandbox.status.value).toBe('terminated')
    expect(sandbox.getHostDiagnostics()).toBeNull()
  })

  test('guards against stale controllerEpoch races after rapid reset and rapid re-run', async () => {
    let resolveFirst: ((value: SandboxExecutionResultMessage) => void) | null = null
    let callCount = 0

    const customHost = createTestHost({
      transportFactory: createInProcessWasmSandboxTransportFactory(createDefaultWasmSandboxDriverRegistry()),
    })

    // Wrap execute so run #1 resolves late AFTER reset() / run #2
    const stubbedHost = {
      ...customHost,
      execute(input: Parameters<typeof customHost.execute>[0]) {
        callCount += 1
        if (callCount === 1) {
          return new Promise<Awaited<ReturnType<typeof customHost.execute>>>((resolve) => {
            resolveFirst = (result) => resolve({
              kind: 'result',
              result,
              workerId: 1,
              workerRecycled: true,
            })
          })
        }
        return customHost.execute(input)
      },
    }

    const scope = effectScope()
    const template = ref(cloneTemplate('wasm-js-recursion-trace'))
    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        transportFactory: createInProcessWasmSandboxTransportFactory(),
      },
      createHost: () => stubbedHost,
    }))!

    const epochBefore = sandbox.controllerEpoch.value
    const firstRunPromise = sandbox.run()
    expect(sandbox.status.value).toBe('running')
    expect(sandbox.controllerEpoch.value).toBeGreaterThan(epochBefore)

    // Rapid reset invalidates run #1's epoch before run #1 resolves
    sandbox.reset()
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.stdout.value).toBe('')

    // Rapid run #2 executes and completes cleanly
    const secondOutcome = await sandbox.run()
    expect(secondOutcome?.kind).toBe('result')
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.stdout.value).toContain('Result: 24')

    // Now stale run #1 resolves late with stale output -> MUST be ignored completely
    expect(resolveFirst).not.toBeNull()
    resolveFirst!(buildSafeWasmExecutionResult({
      runId: 'run_stale_epoch_0001',
      channelToken: 'tok_stale_epoch_channel_0123456789abcdef',
      status: 'completed',
      stdout: 'STALE OUTPUT MUST NEVER APPEAR',
      stderr: 'STALE ERR',
      elapsedMs: 10,
    }))

    const firstResolved = await firstRunPromise
    expect(firstResolved).toBeNull()
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.stdout.value).toContain('Result: 24')
    expect(sandbox.stdout.value).not.toContain('STALE OUTPUT')
    expect(sandbox.stderr.value).toBe('')

    scope.stop()
  })

  test('immediately terminates worker and wipes hydrated code, seedFixture, stdout, stderr & tables on mid-session withdrawal or capability disable', async () => {
    const scope = effectScope()
    const enabled = ref(true)
    const template = ref(buildRightsDependentSqlTemplate())
    const withdrawnCanonicalUrls = ref<readonly string[]>([])

    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled,
      template,
      withdrawnCanonicalUrls,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        resourceLimits: { workerLifetime: 'recycle_on_fault' },
        transportFactory: createInProcessWasmSandboxTransportFactory(),
      },
    }))!

    // 1. Hydrated & runs cleanly before withdrawal (worker stays warm under recycle_on_fault)
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.code.value).toContain('SELECT department')
    expect(sandbox.seedFixture.value?.tables?.[0]?.name).toBe('courses')

    const runOutcome = await sandbox.run()
    expect(runOutcome?.kind).toBe('result')
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.tables.value).toHaveLength(1)
    expect(sandbox.tables.value[0]?.rows).toEqual([['Computer Science', 2, 77]])
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBe(1)

    // 2. Live canonical rights withdrawal (queryless normalized URL variant) arrives mid-session
    withdrawnCanonicalUrls.value = ['HTTPS://OPEN-SQL.EXAMPLE.ORG/datasets/courses']

    expect(sandbox.status.value).toBe('suppressed')
    expect(sandbox.isSuppressed.value).toBe(true)
    expect(sandbox.canRun.value).toBe(false)
    expect(sandbox.suppressionNotice.value).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(sandbox.code.value).toBe('')
    expect(sandbox.seedFixture.value).toBeNull()
    expect(sandbox.stdout.value).toBe('')
    expect(sandbox.stderr.value).toBe('')
    expect(sandbox.tables.value).toEqual([])
    expect(sandbox.lastResult.value).toBeNull()
    expect(sandbox.lastFault.value).toBeNull()
    // Warm worker was immediately terminated & recycled
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBeNull()
    expect(sandbox.workerRecycledCount.value).toBeGreaterThanOrEqual(1)
    // Calling run() while suppressed fails closed
    expect(await sandbox.run()).toBeNull()

    // 3. Re-clearing withdrawal re-hydrates, then flipping enabled true -> false wipes everything immediately
    withdrawnCanonicalUrls.value = []
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.code.value).toContain('SELECT department')
    expect(sandbox.seedFixture.value).not.toBeNull()

    await sandbox.run()
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.tables.value).toHaveLength(1)

    enabled.value = false
    expect(sandbox.status.value).toBe('suppressed')
    expect(sandbox.suppressionNotice.value).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(sandbox.code.value).toBe('')
    expect(sandbox.seedFixture.value).toBeNull()
    expect(sandbox.stdout.value).toBe('')
    expect(sandbox.stderr.value).toBe('')
    expect(sandbox.tables.value).toEqual([])
    expect(sandbox.lastResult.value).toBeNull()
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBeNull()

    scope.stop()
  })

  test('terminates an actively running worker mid-execution and discards late output when source is withdrawn in-flight', async () => {
    let guestAborted = false
    let markDriverStarted: (() => void) | null = null
    const driverStarted = new Promise<void>((resolve) => {
      markDriverStarted = resolve
    })
    const slowDriver: WasmSandboxRuntimeDriver = {
      runtime: 'sqlite_wasm',
      displayName: 'Slow SQLite Driver',
      supportsStructuredTables: true,
      execute(request) {
        markDriverStarted?.()
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({
              status: 'completed',
              stdout: 'Computer Science secret rows',
              stderr: '',
              tables: [],
              elapsedMs: 100,
            })
          }, 300)
          request.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            guestAborted = true
            reject(createWasmSandboxAbortError())
          }, { once: true })
        })
      },
    }

    const scope = effectScope()
    const template = ref(buildRightsDependentSqlTemplate())
    const withdrawnCanonicalUrls = ref<readonly string[]>([])

    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template,
      withdrawnCanonicalUrls,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        transportFactory: createInProcessWasmSandboxTransportFactory(createWasmSandboxDriverRegistry([slowDriver])),
      },
    }))!

    const inFlight = sandbox.run()
    expect(sandbox.status.value).toBe('running')
    await driverStarted

    // Withdraw source while worker is mid-execution
    withdrawnCanonicalUrls.value = ['https://open-sql.example.org/chapters/group-by']

    await expect(inFlight).rejects.toMatchObject({ name: 'AbortError' })
    expect(sandbox.status.value).toBe('suppressed')
    expect(sandbox.suppressionNotice.value).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(sandbox.code.value).toBe('')
    expect(sandbox.seedFixture.value).toBeNull()
    expect(sandbox.stdout.value).toBe('')
    expect(sandbox.tables.value).toEqual([])
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBeNull()

    await new Promise(resolve => setTimeout(resolve, 10))
    expect(guestAborted).toBe(true)

    scope.stop()
  })

  test('aborts pending async spawn cleanly on mid-boot rights withdrawal, cancel(), and dispose()', async () => {
    // 1. Mid-boot rights withdrawal aborts stalled spawn, wipes state, and terminates late transport
    let withdrawalSpawnSignal: AbortSignal | undefined
    let resolveStalledWithdrawalSpawn: ((handle: WasmSandboxTransportHandle) => void) | null = null
    let lateTerminatedOnWithdrawal = false
    const stalledWithdrawalTransport: WasmSandboxTransportFactory = (req) => {
      withdrawalSpawnSignal = req.signal
      return new Promise<WasmSandboxTransportHandle>((resolve) => {
        resolveStalledWithdrawalSpawn = resolve
      })
    }

    const scope1 = effectScope()
    const template1 = ref(buildRightsDependentSqlTemplate())
    const withdrawnCanonicalUrls = ref<readonly string[]>([])

    const sandbox1 = scope1.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template: template1,
      withdrawnCanonicalUrls,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        transportFactory: stalledWithdrawalTransport,
      },
    }))!

    const pendingWithdrawalRun = sandbox1.run()
    expect(sandbox1.status.value).toBe('running')

    // Withdraw source mid-boot BEFORE iframe/worker finishes spawning
    withdrawnCanonicalUrls.value = ['https://open-sql.example.org/chapters/group-by']

    await expect(pendingWithdrawalRun).rejects.toMatchObject({ name: 'AbortError' })
    expect(withdrawalSpawnSignal?.aborted).toBe(true)
    expect(sandbox1.status.value).toBe('suppressed')
    expect(sandbox1.suppressionNotice.value).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(sandbox1.code.value).toBe('')
    expect(sandbox1.seedFixture.value).toBeNull()
    expect(sandbox1.getHostDiagnostics()?.activeWorkerId).toBeNull()

    expect(resolveStalledWithdrawalSpawn).not.toBeNull()
    resolveStalledWithdrawalSpawn!({
      workerId: 1,
      runtime: 'sqlite_wasm',
      terminate() {
        lateTerminatedOnWithdrawal = true
      },
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(lateTerminatedOnWithdrawal).toBe(true)
    expect(sandbox1.getHostDiagnostics()?.activeWorkerId).toBeNull()
    scope1.stop()

    // 2. Mid-boot cancel() and dispose() abort stalled spawns cleanly
    let lastSignal: AbortSignal | undefined
    const stalledCancelTransport: WasmSandboxTransportFactory = (req) => {
      lastSignal = req.signal
      return new Promise<WasmSandboxTransportHandle>((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => reject(createWasmSandboxAbortError()), { once: true })
      })
    }

    const scope2 = effectScope()
    const template2 = ref(cloneTemplate('wasm-js-recursion-trace'))
    const sandbox2 = scope2.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template: template2,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        transportFactory: stalledCancelTransport,
      },
    }))!

    const pendingCancelRun = sandbox2.run()
    sandbox2.cancel('user_cancelled')
    await expect(pendingCancelRun).rejects.toMatchObject({ name: 'AbortError' })
    expect(lastSignal?.aborted).toBe(true)
    expect(sandbox2.status.value).toBe('terminated')

    const pendingDisposeRun = sandbox2.run()
    sandbox2.dispose()
    await expect(pendingDisposeRun).rejects.toMatchObject({ name: 'AbortError' })
    expect(lastSignal?.aborted).toBe(true)
    expect(sandbox2.status.value).toBe('terminated')
    expect(sandbox2.getHostDiagnostics()).toBeNull()
    scope2.stop()
  })

  test('refreshes controllerEpoch, rehydrates code/seedFixture, clears cached results, and preserves withdrawal on same-ID template update', async () => {
    const scope = effectScope()
    const template = ref<WasmLabTemplateEnvelope>(buildRightsDependentSqlTemplate())
    const withdrawnCanonicalUrls = ref<readonly string[]>([])

    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template,
      withdrawnCanonicalUrls,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        resourceLimits: { workerLifetime: 'recycle_on_fault' },
        transportFactory: createInProcessWasmSandboxTransportFactory(),
      },
    }))!

    // 1. Initial run with enrollment 45 and HAVING >= 40 returns 1 row (CS total 77)
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.code.value).toContain('>= 40')
    expect(sandbox.seedFixture.value?.tables?.[0]?.rows[0]?.[2]).toBe(45)

    const initialOutcome = await sandbox.run()
    expect(initialOutcome?.kind).toBe('result')
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.lastResult.value).not.toBeNull()
    expect(sandbox.tables.value).toHaveLength(1)
    expect(sandbox.tables.value[0]?.rows).toEqual([['Computer Science', 2, 77]])
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBe(1)

    // Learner also edits editor buffer locally before template refresh arrives
    sandbox.setCode('SELECT department FROM courses;')
    expect(sandbox.code.value).toBe('SELECT department FROM courses;')

    const epochBeforeRefresh = sandbox.controllerEpoch.value

    // 2. Refresh the SAME labId (`wasm-sqlite-group-by-having`) with revised enrollment 45 -> 55 and threshold 40 -> 20
    const revisedBase = buildRightsDependentSqlTemplate()
    const revisedRaw = structuredClone(revisedBase) as unknown as Record<string, unknown>
    revisedRaw.starterCode = revisedBase.starterCode.replace('>= 40', '>= 20')
    const revisedFixture = structuredClone(revisedBase.seedFixture!)
    const revisedTables = revisedFixture.tables!.map((tbl) => ({
      ...tbl,
      rows: tbl.rows.map((row, idx) => (idx === 0 ? [row[0]!, row[1]!, 55] : [...row])),
    }))
    revisedRaw.seedFixture = {
      ...revisedFixture,
      tables: revisedTables,
    }
    const revisedTemplate = validateWasmLabTemplateEnvelope(revisedRaw)
    expect(revisedTemplate.labId).toBe('wasm-sqlite-group-by-having')

    template.value = revisedTemplate

    // Must increment controllerEpoch, terminate active worker, clear cached outputs, and rehydrate code + seedFixture
    expect(sandbox.controllerEpoch.value).toBeGreaterThan(epochBeforeRefresh)
    expect(sandbox.status.value).toBe('idle')
    expect(sandbox.seedFixture.value?.tables?.[0]?.rows[0]?.[2]).toBe(55)
    expect(sandbox.code.value).toContain('>= 20')
    expect(sandbox.code.value).not.toContain('>= 40')
    expect(sandbox.lastResult.value).toBeNull()
    expect(sandbox.lastFault.value).toBeNull()
    expect(sandbox.tables.value).toEqual([])
    expect(sandbox.stdout.value).toBe('')
    expect(sandbox.stderr.value).toBe('')
    expect(sandbox.errorMessage.value).toBeNull()
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBeNull()

    // 3. Subsequent run executes rehydrated code against updated fixture and returns 2 matching rows (CS 87, Math 28)
    const refreshedOutcome = await sandbox.run()
    expect(refreshedOutcome?.kind).toBe('result')
    expect(sandbox.status.value).toBe('completed')
    expect(sandbox.tables.value).toHaveLength(1)
    expect(sandbox.tables.value[0]?.rows).toEqual([
      ['Computer Science', 2, 87],
      ['Mathematics', 1, 28],
    ])

    // 4. Subsequent rights withdrawal still wipes everything immediately
    withdrawnCanonicalUrls.value = ['https://open-sql.example.org/datasets/courses']
    expect(sandbox.status.value).toBe('suppressed')
    expect(sandbox.isSuppressed.value).toBe(true)
    expect(sandbox.suppressionNotice.value).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(sandbox.code.value).toBe('')
    expect(sandbox.seedFixture.value).toBeNull()
    expect(sandbox.tables.value).toEqual([])
    expect(sandbox.lastResult.value).toBeNull()
    expect(sandbox.stdout.value).toBe('')
    expect(sandbox.stderr.value).toBe('')
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBeNull()

    scope.stop()
  })

  test('preserves warm worker across clean sequential runs under recycle_on_fault', async () => {
    const scope = effectScope()
    const template = ref(cloneTemplate('wasm-js-recursion-trace'))

    const sandbox = scope.run(() => useLearnM4WasmSandbox({
      enabled: true,
      template,
      hostOptions: {
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
        resourceLimits: { workerLifetime: 'recycle_on_fault' },
        transportFactory: createInProcessWasmSandboxTransportFactory(),
      },
    }))!

    const run1 = await sandbox.run()
    expect(run1?.kind).toBe('result')
    expect(run1?.workerId).toBe(1)
    expect(run1?.workerRecycled).toBe(false)
    expect(sandbox.getHostDiagnostics()?.totalWorkersSpawned).toBe(1)
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBe(1)

    sandbox.setCode(template.value.starterCode.replace('factorial(4)', 'factorial(5)'))
    const run2 = await sandbox.run()
    expect(run2?.kind).toBe('result')
    expect(run2?.workerId).toBe(1)
    expect(run2?.workerRecycled).toBe(false)
    expect(sandbox.stdout.value).toContain('Result: 120')
    expect(sandbox.getHostDiagnostics()?.totalWorkersSpawned).toBe(1)
    expect(sandbox.getHostDiagnostics()?.totalWorkersRecycled).toBe(0)
    expect(sandbox.getHostDiagnostics()?.activeWorkerId).toBe(1)

    scope.stop()
  })
})

describe('M4-04B browser iframe transport <-> guest bootstrap receiver end-to-end & negative boundaries', () => {
  function createMockGuestWindow() {
    const messageListeners = new Set<(event: MessageEvent) => void>()
    const guestWindow: WasmSandboxGuestWindowTarget & {
      dispatchMessage(event: Pick<MessageEvent, 'origin' | 'source' | 'data' | 'ports'>): void
      listenerCount(): number
    } = {
      navigator: {
        sendBeacon: () => true,
      },
      addEventListener(type: 'message', listener: (event: MessageEvent) => void) {
        if (type === 'message') {
          messageListeners.add(listener)
        }
      },
      removeEventListener(type: 'message', listener: (event: MessageEvent) => void) {
        if (type === 'message') {
          messageListeners.delete(listener)
        }
      },
      dispatchMessage(event) {
        for (const listener of [...messageListeners]) {
          listener(event as unknown as MessageEvent)
        }
      },
      listenerCount() {
        return messageListeners.size
      },
    }
    return guestWindow
  }

  test('executes Python, SQLite, and JS end-to-end via default createBrowserIframeWasmSandboxTransportFactory -> postMessage port handoff -> attachWasmSandboxGuestBootstrapReceiver', async () => {
    const mountedIframes: Array<{
      readonly attrs: Map<string, string>
      readonly src: string
      removed: boolean
      readonly receiver: WasmSandboxGuestBootstrapReceiverHandle
      readonly guestWindow: ReturnType<typeof createMockGuestWindow>
      readonly handoffPayloads: Array<{ readonly data: unknown, readonly targetOrigin: string, readonly portCount: number }>
    }> = []

    const fakeHostWindow = { id: 'budds-app-host-window' }

    const fakeBody = {
      appendChild(iframeNode: {
        attrs: Map<string, string>
        src: string
        removed: boolean
        listeners: Map<string, Set<EventListenerOrEventListenerObject>>
        contentWindow: { postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]): void }
      }) {
        const guestWindow = createMockGuestWindow()
        const receiver = attachWasmSandboxGuestBootstrapReceiver({
          guestWindow,
          sandboxOrigin: TEST_SANDBOX_ORIGIN,
          allowedHostOrigins: [TEST_APP_ORIGIN],
          expectedHostWindow: fakeHostWindow,
        })
        const handoffPayloads: Array<{ readonly data: unknown, readonly targetOrigin: string, readonly portCount: number }> = []

        iframeNode.contentWindow = {
          postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]) {
            const ports = (transfer ?? []) as unknown as MessagePort[]
            handoffPayloads.push({ data, targetOrigin, portCount: ports.length })
            guestWindow.dispatchMessage({
              origin: TEST_APP_ORIGIN,
              source: fakeHostWindow as unknown as MessageEventSource,
              data,
              ports,
            })
          },
        }

        const record = {
          attrs: iframeNode.attrs,
          src: iframeNode.src,
          removed: false,
          receiver,
          guestWindow,
          handoffPayloads,
        }
        mountedIframes.push(record)

        // Simulate browser firing iframe load once `/wasm-sandbox/index.html` + `/wasm-sandbox/bootstrap.js` execute
        queueMicrotask(() => {
          const loadListeners = iframeNode.listeners.get('load')
          if (loadListeners) {
            for (const listener of [...loadListeners]) {
              if (typeof listener === 'function') {
                listener(new Event('load'))
              }
            }
          }
        })
      },
    } as unknown as HTMLElement

    const prevDocument = globalThis.document
    const prevWindow = globalThis.window
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: fakeBody,
        createElement(tag: string) {
          expect(tag).toBe('iframe')
          const attrs = new Map<string, string>()
          const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
          const node = {
            attrs,
            listeners,
            style: { display: '' },
            src: '',
            removed: false,
            contentWindow: null as unknown,
            setAttribute(name: string, value: string) {
              attrs.set(name, value)
            },
            getAttribute(name: string) {
              return attrs.get(name) ?? null
            },
            addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
              let set = listeners.get(type)
              if (!set) {
                set = new Set()
                listeners.set(type, set)
              }
              set.add(listener)
            },
            removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
              listeners.get(type)?.delete(listener)
            },
            remove() {
              node.removed = true
              const match = mountedIframes.find(item => item.attrs === attrs)
              if (match) {
                match.removed = true
                match.receiver.dispose()
              }
            },
          }
          return node
        },
      },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: fakeHostWindow,
    })

    // Intentionally omit `transportFactory` so createWasmSandboxHost exercises its real default
    // `createBrowserIframeWasmSandboxTransportFactory()` end-to-end!
    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
    })

    try {
      const pyTemplate = cloneTemplate('wasm-python-moving-average')
      const pyOutcome = await host.execute({
        runtime: pyTemplate.runtime,
        code: pyTemplate.starterCode,
      })
      expect(pyOutcome.kind).toBe('result')
      if (pyOutcome.kind === 'result') {
        expect(pyOutcome.result.status).toBe('completed')
        expect(pyOutcome.result.stdout).toBe('Smoothed: [19.5, 21.5, 21.83, 22.17]\n')
        expect(pyOutcome.result.graded).toBe(false)
        expect(pyOutcome.result.awardsMastery).toBe(false)
      }

      const sqlTemplate = cloneTemplate('wasm-sqlite-group-by-having')
      const sqlOutcome = await host.execute({
        runtime: sqlTemplate.runtime,
        code: sqlTemplate.starterCode,
        seedFixture: sqlTemplate.seedFixture,
      })
      expect(sqlOutcome.kind).toBe('result')
      if (sqlOutcome.kind === 'result') {
        expect(sqlOutcome.result.status).toBe('completed')
        expect(sqlOutcome.result.tables[0]?.rows).toEqual([['Computer Science', 2, 77]])
      }

      const jsTemplate = cloneTemplate('wasm-js-recursion-trace')
      const jsOutcome = await host.execute({
        runtime: jsTemplate.runtime,
        code: jsTemplate.starterCode,
      })
      expect(jsOutcome.kind).toBe('result')
      if (jsOutcome.kind === 'result') {
        expect(jsOutcome.result.status).toBe('completed')
        expect(jsOutcome.result.stdout).toContain('Result: 24')
      }

      // Verify all 3 browser iframes enforced allow-scripts only, port handoff message type, scope lockdown, and clean removal
      expect(mountedIframes).toHaveLength(3)
      for (const frame of mountedIframes) {
        expect(frame.attrs.get('sandbox')).toBe('allow-scripts')
        expect(frame.attrs.get('referrerpolicy')).toBe('no-referrer')
        expect(frame.src).toBe(`${TEST_SANDBOX_ORIGIN}/wasm-sandbox/index.html`)
        expect(frame.handoffPayloads).toHaveLength(1)
        expect(frame.handoffPayloads[0]?.portCount).toBe(1)
        expect((frame.handoffPayloads[0]?.data as Record<string, unknown>).type).toBe(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE)
        expect(frame.removed).toBe(true)
        expect(frame.receiver.getState().bound).toBe(true)
        expect(frame.receiver.getState().boundOrigin).toBe(TEST_APP_ORIGIN)
        expect(frame.receiver.getState().disposed).toBe(true)

        // Confirm WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS + navigator.sendBeacon fail closed on guest scope
        for (const deniedGlobal of WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS) {
          expect(() => frame.guestWindow[deniedGlobal]).toThrow(/Denied credential-free sandbox API/i)
        }
        expect(() => (frame.guestWindow.navigator as Record<string, unknown>).sendBeacon).toThrow(
          /Denied credential-free sandbox API: sendBeacon/i,
        )
      }

      // Verify bootstrap script generator emits matching handshake + lockdown contract
      const bootstrapScript = buildWasmSandboxGuestBootstrapScript({
        appOrigin: TEST_APP_ORIGIN,
        sandboxOrigin: TEST_SANDBOX_ORIGIN,
      })
      expect(bootstrapScript.handoffMessageType).toBe(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE)
      expect(bootstrapScript.allowedHostOrigins).toEqual([TEST_APP_ORIGIN])
      expect(bootstrapScript.headers['Cache-Control']).toBe('no-store')
      expect(bootstrapScript.headers['Content-Security-Policy']).toContain('connect-src \'none\'')
      expect(bootstrapScript.source).toContain(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE)
      expect(bootstrapScript.source).toContain(TEST_APP_ORIGIN)
      for (const deniedGlobal of WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS) {
        expect(bootstrapScript.source).toContain(deniedGlobal)
      }
    }
    finally {
      host.dispose()
      for (const frame of mountedIframes) {
        frame.receiver.dispose()
      }
      Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
    }
  })

  test('rejects wrong origins, invalid ports, malformed handoffs, and duplicate port handoffs fail-closed on guest receiver', async () => {
    const guestWindow = createMockGuestWindow()
    const rejections: WasmSandboxGuestHandoffRejectionReason[] = []

    // Invalid allowlist configurations fail closed at attach time
    expect(() => attachWasmSandboxGuestBootstrapReceiver({
      guestWindow,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      allowedHostOrigins: [],
    })).toThrow(LearnInputValidationError)
    expect(() => attachWasmSandboxGuestBootstrapReceiver({
      guestWindow,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      allowedHostOrigins: [TEST_SANDBOX_ORIGIN],
    })).toThrow(LearnInputValidationError)
    expect(() => attachWasmSandboxGuestBootstrapReceiver({
      guestWindow,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      allowedHostOrigins: ['null'],
    })).toThrow(LearnInputValidationError)

    const hostWindow = { id: 'expected-host' }
    const otherWindow = { id: 'rogue-host' }
    const receiver = attachWasmSandboxGuestBootstrapReceiver({
      guestWindow,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      allowedHostOrigins: [TEST_APP_ORIGIN],
      expectedHostWindow: hostWindow,
      onRejectedHandoff(reason) {
        rejections.push(reason)
      },
    })

    const creds = generateWasmSandboxSessionCredentials()
    const validHandoffPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
      channelToken: creds.channelToken,
      runtime: 'js_sandbox' as const,
    }

    const rogueCh1 = new MessageChannel()
    const rogueCh2 = new MessageChannel()
    const rogueCh3 = new MessageChannel()
    const validCh = new MessageChannel()
    const dupCh = new MessageChannel()

    try {
      // 1. Disallowed origin (`https://evil.example` and opaque `'null'`) rejected fail-closed
      guestWindow.dispatchMessage({
        origin: 'https://evil.example',
        source: hostWindow as unknown as MessageEventSource,
        data: validHandoffPayload,
        ports: [rogueCh1.port2],
      })
      guestWindow.dispatchMessage({
        origin: 'null',
        source: hostWindow as unknown as MessageEventSource,
        data: validHandoffPayload,
        ports: [rogueCh2.port2],
      })
      expect(receiver.getState().bound).toBe(false)
      expect(rejections).toEqual(['disallowed_origin', 'disallowed_origin'])

      // 2. Unexpected event.source rejected fail-closed
      guestWindow.dispatchMessage({
        origin: TEST_APP_ORIGIN,
        source: otherWindow as unknown as MessageEventSource,
        data: validHandoffPayload,
        ports: [rogueCh3.port2],
      })
      expect(receiver.getState().bound).toBe(false)
      expect(rejections.at(-1)).toBe('unexpected_source')

      // 3. Missing or multiple transferred ports rejected fail-closed
      guestWindow.dispatchMessage({
        origin: TEST_APP_ORIGIN,
        source: hostWindow as unknown as MessageEventSource,
        data: validHandoffPayload,
        ports: [],
      })
      expect(receiver.getState().bound).toBe(false)
      expect(rejections.at(-1)).toBe('invalid_ports')

      // 4. Unexpected message type rejected fail-closed
      guestWindow.dispatchMessage({
        origin: TEST_APP_ORIGIN,
        source: hostWindow as unknown as MessageEventSource,
        data: { ...validHandoffPayload, type: 'wrong_handoff_type' },
        ports: [dupCh.port2],
      })
      expect(receiver.getState().bound).toBe(false)
      expect(rejections.at(-1)).toBe('unexpected_message_type')

      // 5. Valid single-use handoff binds port cleanly
      guestWindow.dispatchMessage({
        origin: TEST_APP_ORIGIN,
        source: hostWindow as unknown as MessageEventSource,
        data: validHandoffPayload,
        ports: [validCh.port2],
      })
      expect(receiver.getState().bound).toBe(true)
      expect(receiver.getState().boundOrigin).toBe(TEST_APP_ORIGIN)
      expect(receiver.getState().boundRuntime).toBe('js_sandbox')

      // 6. Subsequent duplicate handoff even from valid origin & source MUST be rejected fail-closed!
      const dupCh2 = new MessageChannel()
      try {
        guestWindow.dispatchMessage({
          origin: TEST_APP_ORIGIN,
          source: hostWindow as unknown as MessageEventSource,
          data: {
            ...validHandoffPayload,
            channelToken: generateWasmSandboxSessionCredentials().channelToken,
          },
          ports: [dupCh2.port2],
        })
        expect(receiver.getState().lastRejectionReason).toBe('duplicate_handoff')
        expect(receiver.getState().rejectedHandoffCount).toBe(6)

        // Original bound port remains intact and executes cleanly!
        const resultPromise = new Promise<Record<string, unknown>>((resolve) => {
          validCh.port1.onmessage = (event: MessageEvent) => {
            const msg = event.data as Record<string, unknown>
            if (msg.type === 'sandbox_ready') {
              validCh.port1.postMessage({
                contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
                direction: 'host_to_sandbox',
                type: 'execute_code',
                runId: creds.runId,
                channelToken: creds.channelToken,
                code: 'console.log("bound-port-intact");',
              })
            }
            else if (msg.type === 'execution_result') {
              resolve(msg)
            }
          }
          if (typeof validCh.port1.start === 'function') validCh.port1.start()
        })

        validCh.port1.postMessage({
          contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
          direction: 'host_to_sandbox',
          type: 'init_session',
          runId: creds.runId,
          channelToken: creds.channelToken,
          runtime: 'js_sandbox',
          resourceLimits: {
            maxCodeInputBytes: 4096,
            timeoutMs: 2000,
            memoryLimitBytes: 16 * 1024 * 1024,
            maxOutputBytes: 4096,
            maxTableRows: 50,
            maxTableColumns: 10,
            maxTableCellChars: 128,
            workerLifetime: 'single_run',
            maxFaultsBeforeRecycle: 1,
          },
        })

        const execResult = await resultPromise
        expect(execResult.status).toBe('completed')
        expect(execResult.stdout).toBe('bound-port-intact\n')
      }
      finally {
        dupCh2.port1.close()
        dupCh2.port2.close()
      }
    }
    finally {
      receiver.dispose()
      expect(guestWindow.listenerCount()).toBe(0)
      rogueCh1.port1.close()
      rogueCh1.port2.close()
      rogueCh2.port1.close()
      rogueCh2.port2.close()
      rogueCh3.port1.close()
      rogueCh3.port2.close()
      validCh.port1.close()
      validCh.port2.close()
      dupCh.port1.close()
      dupCh.port2.close()
    }
  })
})

describe('M4-04B generated-artifact E2E: buildWasmSandboxGuestBootstrapScript + buildWasmSandboxGuestWorkerBootstrapSource in isolated VM sandboxes', () => {
  interface VmWorkerRecord {
    readonly scriptUrl: string
    readonly scope: Record<string, unknown>
    readonly dispatchMessage: (data: unknown, ports?: MessagePort[]) => void
    readonly emitError: (error?: Error) => void
    closedBySelf: boolean
    terminatedByParent: boolean
    readonly transferredPorts: MessagePort[]
  }

  interface VmGuestFrameRecord {
    readonly attrs: Map<string, string>
    readonly src: string
    readonly guestScope: Record<string, unknown>
    readonly dispatchWindowMessage: (event: {
      origin: string
      source?: unknown
      data: unknown
      ports?: MessagePort[]
    }) => void
    readonly workers: VmWorkerRecord[]
    removed: boolean
  }

  function transferRealPorts(ports: readonly MessagePort[] | undefined): MessagePort[] {
    if (!ports || ports.length === 0) return []
    return ports.map(port => structuredClone(port, { transfer: [port] }))
  }

  function createIsolatedWorkerVm(options: {
    readonly workerSource: string
    readonly scriptUrl: string
    readonly drivers?: unknown
    readonly singleDriver?: unknown
  }): VmWorkerRecord {
    const messageListeners = new Set<(event: { data: unknown, ports: MessagePort[] }) => void>()
    const errorListeners = new Set<(event: unknown) => void>()
    const transferredPorts: MessagePort[] = []

    const workerScope: Record<string, unknown> = {
      navigator: {
        sendBeacon: () => true,
      },
      fetch: () => Promise.resolve(null),
      XMLHttpRequest: function MockXhr() {},
      WebSocket: function MockWs() {},
      EventSource: function MockEs() {},
      caches: { open: () => Promise.resolve(null) },
      indexedDB: { open: () => null },
      localStorage: { getItem: () => 'secret-jwt' },
      sessionStorage: { getItem: () => 'secret-session' },
      BroadcastChannel: function MockBc() {},
      SharedWorker: function MockSw() {},
      document: { cookie: 'session=secret' },
      cookie: 'session=secret',
      AbortController,
      DOMException,
      TextEncoder,
      setTimeout,
      clearTimeout,
      console,
      addEventListener(type: string, listener: (event: { data: unknown, ports: MessagePort[] }) => void) {
        if (type === 'message') {
          messageListeners.add(listener)
        }
        else if (type === 'error') {
          errorListeners.add(listener)
        }
      },
      removeEventListener(type: string, listener: (event: { data: unknown, ports: MessagePort[] }) => void) {
        if (type === 'message') {
          messageListeners.delete(listener)
        }
        else if (type === 'error') {
          errorListeners.delete(listener)
        }
      },
      close() {
        record.closedBySelf = true
      },
    }

    if (options.drivers !== undefined) {
      workerScope.__BUDDS_WASM_SANDBOX_DRIVERS__ = options.drivers
    }
    if (options.singleDriver !== undefined) {
      workerScope.__BUDDS_WASM_SANDBOX_DRIVER__ = options.singleDriver
    }
    workerScope.globalThis = workerScope
    workerScope.self = workerScope

    const record: VmWorkerRecord = {
      scriptUrl: options.scriptUrl,
      scope: workerScope,
      closedBySelf: false,
      terminatedByParent: false,
      transferredPorts,
      dispatchMessage(data: unknown, ports: MessagePort[] = []) {
        const clonedPorts = transferRealPorts(ports)
        transferredPorts.push(...clonedPorts)
        const payload = data === undefined ? undefined : structuredClone(data)
        for (const listener of [...messageListeners]) {
          listener({ data: payload, ports: clonedPorts })
        }
      },
      emitError(error?: Error) {
        for (const listener of [...errorListeners]) {
          listener({ error: error ?? new Error('Worker error') })
        }
      },
    }

    const context = vm.createContext(workerScope)
    vm.runInContext(options.workerSource, context, {
      filename: WASM_SANDBOX_BOOTSTRAP_WORKER_PATH,
    })

    return record
  }

  function installGeneratedVmBrowserHarness(options: {
    readonly maxEnvelopeBytes?: number
    readonly getWorkerConfig?: (spawnIndex: number) => {
      readonly drivers?: unknown
      readonly singleDriver?: unknown
      readonly throwOnConstruct?: Error
      readonly emitErrorAfterPostMessage?: boolean
    }
  } = {}) {
    const bootstrapScript = buildWasmSandboxGuestBootstrapScript({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      maxEnvelopeBytes: options.maxEnvelopeBytes,
    })
    const workerBootstrap = buildWasmSandboxGuestWorkerBootstrapSource()

    const frames: VmGuestFrameRecord[] = []
    const fakeHostWindow = { id: 'budds-host-window' }
    let workerSpawnIndex = 0

    const prevDocument = globalThis.document
    const prevWindow = globalThis.window

    const fakeBody = {
      appendChild(iframeNode: {
        attrs: Map<string, string>
        src: string
        removed: boolean
        listeners: Map<string, Set<EventListenerOrEventListenerObject>>
        contentWindow: { postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]): void }
      }) {
        const guestListeners = new Map<string, Set<(event: unknown) => void>>()
        const workers: VmWorkerRecord[] = []

        class MockGeneratedWorker {
          readonly #errorListeners = new Set<(event: unknown) => void>()
          readonly #workerRecord: VmWorkerRecord
          readonly #emitErrorAfterPostMessage: boolean
          onerror: ((event: unknown) => void) | null = null

          constructor(scriptUrl: string) {
            const idx = workerSpawnIndex++
            const cfg = options.getWorkerConfig?.(idx) ?? {
              drivers: createDefaultWasmSandboxDriverRegistry(),
            }
            if (cfg.throwOnConstruct) {
              throw cfg.throwOnConstruct
            }
            this.#emitErrorAfterPostMessage = cfg.emitErrorAfterPostMessage === true
            this.#workerRecord = createIsolatedWorkerVm({
              workerSource: workerBootstrap.source,
              scriptUrl,
              drivers: cfg.drivers,
              singleDriver: cfg.singleDriver,
            })
            workers.push(this.#workerRecord)
          }

          addEventListener(type: string, listener: (event: unknown) => void) {
            if (type === 'error') {
              this.#errorListeners.add(listener)
            }
          }

          postMessage(data: unknown, transfer?: Transferable[]) {
            const ports = (transfer ?? []) as unknown as MessagePort[]
            this.#workerRecord.dispatchMessage(data, ports)
            if (this.#emitErrorAfterPostMessage) {
              const errEvent = { message: 'Simulated async worker failure' }
              for (const listener of [...this.#errorListeners]) {
                listener(errEvent)
              }
              this.onerror?.(errEvent)
            }
          }

          terminate() {
            this.#workerRecord.terminatedByParent = true
          }
        }

        // Opaque-origin sandboxed iframe window (`origin: 'null'` per WHATWG HTML for `sandbox="allow-scripts"`)
        const guestScope: Record<string, unknown> = {
          origin: 'null',
          parent: fakeHostWindow,
          navigator: {
            sendBeacon: () => true,
          },
          fetch: () => Promise.resolve(null),
          XMLHttpRequest: function MockGuestXhr() {},
          WebSocket: function MockGuestWs() {},
          EventSource: function MockGuestEs() {},
          caches: {},
          indexedDB: {},
          localStorage: { getItem: () => 'host-secret' },
          sessionStorage: { getItem: () => 'host-session' },
          BroadcastChannel: function MockGuestBc() {},
          SharedWorker: function MockGuestSw() {},
          document: { cookie: 'auth=secret' },
          cookie: 'auth=secret',
          Worker: MockGeneratedWorker,
          addEventListener(type: string, listener: (event: unknown) => void) {
            let set = guestListeners.get(type)
            if (!set) {
              set = new Set()
              guestListeners.set(type, set)
            }
            set.add(listener)
          },
          removeEventListener(type: string, listener: (event: unknown) => void) {
            guestListeners.get(type)?.delete(listener)
          },
        }
        guestScope.globalThis = guestScope
        guestScope.window = guestScope

        const guestContext = vm.createContext(guestScope)
        vm.runInContext(bootstrapScript.source, guestContext, {
          filename: '/wasm-sandbox/bootstrap.js',
        })

        const dispatchWindowMessage = (event: {
          origin: string
          source?: unknown
          data: unknown
          ports?: MessagePort[]
        }) => {
          const transferred = transferRealPorts(event.ports)
          const msgListeners = guestListeners.get('message')
          if (!msgListeners) return
          for (const listener of [...msgListeners]) {
            listener({
              origin: event.origin,
              source: event.source ?? fakeHostWindow,
              data: event.data,
              ports: transferred,
            })
          }
        }

        const frameRecord: VmGuestFrameRecord = {
          attrs: iframeNode.attrs,
          src: iframeNode.src,
          guestScope,
          dispatchWindowMessage,
          workers,
          removed: false,
        }
        frames.push(frameRecord)

        iframeNode.contentWindow = {
          postMessage(data: unknown, _targetOrigin: string, transfer?: Transferable[]) {
            dispatchWindowMessage({
              origin: TEST_APP_ORIGIN,
              source: fakeHostWindow,
              data,
              ports: (transfer ?? []) as unknown as MessagePort[],
            })
          },
        }

        const origRemove = (iframeNode as unknown as { remove: () => void }).remove
        ;(iframeNode as unknown as { remove: () => void }).remove = () => {
          origRemove()
          frameRecord.removed = true
          const pageHideListeners = guestListeners.get('pagehide')
          if (pageHideListeners) {
            for (const listener of [...pageHideListeners]) {
              listener({ type: 'pagehide' })
            }
          }
        }

        queueMicrotask(() => {
          const loadListeners = iframeNode.listeners.get('load')
          if (loadListeners) {
            for (const listener of [...loadListeners]) {
              if (typeof listener === 'function') {
                listener(new Event('load'))
              }
            }
          }
        })
      },
    } as unknown as HTMLElement

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: fakeBody,
        createElement(tag: string) {
          expect(tag).toBe('iframe')
          const attrs = new Map<string, string>()
          const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
          const node = {
            attrs,
            listeners,
            style: { display: '' },
            src: '',
            removed: false,
            contentWindow: null as unknown,
            setAttribute(name: string, value: string) {
              attrs.set(name, value)
            },
            getAttribute(name: string) {
              return attrs.get(name) ?? null
            },
            addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
              let set = listeners.get(type)
              if (!set) {
                set = new Set()
                listeners.set(type, set)
              }
              set.add(listener)
            },
            removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
              listeners.get(type)?.delete(listener)
            },
            remove() {
              node.removed = true
            },
          }
          return node
        },
      },
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: fakeHostWindow,
    })

    return {
      bootstrapScript,
      workerBootstrap,
      frames,
      fakeHostWindow,
      restore() {
        for (const frame of frames) {
          for (const worker of frame.workers) {
            for (const port of worker.transferredPorts) {
              try {
                port.close()
              }
              catch {
                // ignore already-closed ports
              }
            }
          }
        }
        Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
        Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
      },
    }
  }

  test('verifies exact constant parity and zero eval/Function/inline-markup tokens across generated bootstrap & worker sources', () => {
    const bootstrapScript = buildWasmSandboxGuestBootstrapScript({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
    })
    const workerBootstrap = buildWasmSandboxGuestWorkerBootstrapSource()

    // 100% agreement on protocol constants
    for (const source of [bootstrapScript.source, workerBootstrap.source]) {
      expect(source).toContain(JSON.stringify(WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE))
      expect(source).toContain(JSON.stringify(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION))
      expect(source).toContain(JSON.stringify(WASM_SANDBOX_BOOTSTRAP_WORKER_PATH))
      expect(source).toContain(String(WASM_SANDBOX_LIMITS.maxEnvelopeBytes))
      for (const runtime of WASM_SANDBOX_RUNTIMES) {
        expect(source).toContain(JSON.stringify(runtime))
      }
      for (const deniedGlobal of WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS) {
        expect(source).toContain(JSON.stringify(deniedGlobal))
      }

      // Zero dynamic code execution or inline HTML markup tokens
      expect(source).not.toMatch(/\beval\b/i)
      expect(source).not.toMatch(/\bFunction\b/)
      expect(source).not.toMatch(/<script/i)
      expect(source).not.toMatch(/<style/i)
    }

    expect(bootstrapScript.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(workerBootstrap.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(workerBootstrap.headers['Cache-Control']).toBe('no-store')
  })

  test('runs handoff, worker global lockdown, readiness, multi-runtime execution, warm-worker reuse, truncation & #20 scrubbing through real generated bootstrap + worker scripts', async () => {
    const defaultRegistry = createDefaultWasmSandboxDriverRegistry()
    const customDriverCalls: Array<{
      readonly runtime: string
      readonly runId: string
      readonly hasLimits: boolean
      readonly hasSignal: boolean
    }> = []

    const harness = installGeneratedVmBrowserHarness({
      getWorkerConfig(spawnIndex) {
        if (spawnIndex < 3) {
          return { drivers: defaultRegistry }
        }
        if (spawnIndex === 3) {
          // Spawn #4: custom driver testing UTF-8 truncation, table caps, and #20 output scrubbing
          return {
            drivers: {
              sqlite_wasm: async (req: {
                runtime: string
                runId: string
                limits?: WasmSandboxResourceLimits
                signal?: AbortSignal
              }) => {
                customDriverCalls.push({
                  runtime: req.runtime,
                  runId: req.runId,
                  hasLimits: Boolean(req.limits && req.limits.maxOutputBytes === 48),
                  hasSignal: Boolean(req.signal && req.signal.aborted === false),
                })
                return {
                  status: 'completed',
                  stdout: 'Clean summary line with emoji padding — ' + '😀'.repeat(20),
                  stderr: 'minor warning note',
                  tables: [
                    {
                      name: 'query_result',
                      columns: ['dept', 'note'],
                      rows: [
                        ['CS', 'row1-ok'],
                        ['Math', 'row2'],
                        ['Bio', 'row3-should-be-trimmed'],
                      ],
                    },
                  ],
                  elapsedMs: 7,
                  // Extra unknown key on returned outcome MUST be structurally dropped by worker
                  extraDriverNote: 'SHOULD_NEVER_LEAK',
                }
              },
            },
          }
        }
        // Spawn #5: warm-worker reuse under recycle_on_fault
        return { drivers: defaultRegistry }
      },
    })

    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      transportFactory: createBrowserIframeWasmSandboxTransportFactory(),
    })

    try {
      // 1. Python via generated bootstrap.js -> generated worker.js
      const pyTemplate = cloneTemplate('wasm-python-moving-average')
      const pyOutcome = await host.execute({
        runtime: pyTemplate.runtime,
        code: pyTemplate.starterCode,
      })
      expect(pyOutcome.kind).toBe('result')
      if (pyOutcome.kind === 'result') {
        expect(pyOutcome.result.status).toBe('completed')
        expect(pyOutcome.result.stdout).toBe('Smoothed: [19.5, 21.5, 21.83, 22.17]\n')
        expect(pyOutcome.result.graded).toBe(false)
        expect(pyOutcome.result.awardsMastery).toBe(false)
        expect(pyOutcome.result.provenanceTier).toBe('T2')
      }

      // 2. SQLite via generated bootstrap.js -> generated worker.js
      const sqlTemplate = cloneTemplate('wasm-sqlite-group-by-having')
      const sqlOutcome = await host.execute({
        runtime: sqlTemplate.runtime,
        code: sqlTemplate.starterCode,
        seedFixture: sqlTemplate.seedFixture,
      })
      expect(sqlOutcome.kind).toBe('result')
      if (sqlOutcome.kind === 'result') {
        expect(sqlOutcome.result.status).toBe('completed')
        expect(sqlOutcome.result.tables[0]?.rows).toEqual([['Computer Science', 2, 77]])
      }

      // 3. JS via generated bootstrap.js -> generated worker.js
      const jsTemplate = cloneTemplate('wasm-js-recursion-trace')
      const jsOutcome = await host.execute({
        runtime: jsTemplate.runtime,
        code: jsTemplate.starterCode,
      })
      expect(jsOutcome.kind).toBe('result')
      if (jsOutcome.kind === 'result') {
        expect(jsOutcome.result.status).toBe('completed')
        expect(jsOutcome.result.stdout).toContain('Result: 24')
      }

      // 4. Custom driver: UTF-8 truncation + row capping + extra-key stripping inside generated worker.js
      const truncatedOutcome = await host.execute({
        runtime: 'sqlite_wasm',
        code: 'SELECT 1;',
        resourceLimits: {
          maxOutputBytes: 48,
          maxTableRows: 2,
          maxTableCellChars: 32,
        },
      })
      expect(customDriverCalls).toHaveLength(1)
      expect(customDriverCalls[0]?.hasLimits).toBe(true)
      expect(customDriverCalls[0]?.hasSignal).toBe(true)
      expect(truncatedOutcome.kind).toBe('result')
      if (truncatedOutcome.kind === 'result') {
        expect(truncatedOutcome.result.status).toBe('output_truncated')
        expect(truncatedOutcome.result.truncated).toBe(true)
        expect(utf8ByteLength(truncatedOutcome.result.stdout) + utf8ByteLength(truncatedOutcome.result.stderr)).toBeLessThanOrEqual(48)
        expect(truncatedOutcome.result.tables[0]?.rows).toHaveLength(2)
        expect('extraDriverNote' in truncatedOutcome.result).toBe(false)
      }

      // 5. Warm worker reuse under recycle_on_fault via generated bootstrap + worker
      const warm1 = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("warm-gen-1");',
        resourceLimits: { workerLifetime: 'recycle_on_fault' },
      })
      const warm2 = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("warm-gen-2");',
        resourceLimits: { workerLifetime: 'recycle_on_fault' },
      })
      expect(warm1.kind).toBe('result')
      expect(warm2.kind).toBe('result')
      expect(warm1.workerId).toBe(warm2.workerId)
      if (warm2.kind === 'result') {
        expect(warm2.result.stdout).toBe('warm-gen-2\n')
      }

      // Verify EVERY spawned iframe + worker enforced allow-scripts, opaque origin, worker path, and locked down all denied globals
      expect(harness.frames).toHaveLength(5)
      for (const frame of harness.frames) {
        expect(frame.attrs.get('sandbox')).toBe('allow-scripts')
        expect(frame.guestScope.origin).toBe('null')
        expect(frame.workers).toHaveLength(1)
        const worker = frame.workers[0]!
        expect(worker.scriptUrl).toBe(WASM_SANDBOX_BOOTSTRAP_WORKER_PATH)

        for (const deniedGlobal of WASM_SANDBOX_DEFAULT_WORKER_LOCKDOWN_GLOBALS) {
          expect(() => frame.guestScope[deniedGlobal]).toThrow(/Denied credential-free sandbox API/i)
          expect(() => worker.scope[deniedGlobal]).toThrow(/Denied credential-free sandbox API/i)
        }
        expect(() => (frame.guestScope.navigator as Record<string, unknown>).sendBeacon).toThrow(
          /Denied credential-free sandbox API: sendBeacon/i,
        )
        expect(() => (worker.scope.navigator as Record<string, unknown>).sendBeacon).toThrow(
          /Denied credential-free sandbox API: sendBeacon/i,
        )
      }
    }
    finally {
      host.dispose()
      harness.restore()
    }
  })

  test('rejects unauthorized, malformed, oversized, and duplicate handoffs on BOTH generated guest bootstrap and generated worker without hijacking', async () => {
    const bootstrapScript = buildWasmSandboxGuestBootstrapScript({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      maxEnvelopeBytes: 1024,
    })
    const workerBootstrap = buildWasmSandboxGuestWorkerBootstrapSource()

    const createdWorkers: VmWorkerRecord[] = []
    const guestListeners = new Map<string, Set<(event: unknown) => void>>()
    const fakeParent = { id: 'host-parent' }
    const rogueParent = { id: 'rogue-parent' }

    class SpyGeneratedWorker {
      readonly #record: VmWorkerRecord
      constructor(scriptUrl: string) {
        this.#record = createIsolatedWorkerVm({
          workerSource: workerBootstrap.source,
          scriptUrl,
          drivers: createDefaultWasmSandboxDriverRegistry(),
        })
        createdWorkers.push(this.#record)
      }

      addEventListener() {}
      postMessage(data: unknown, transfer?: Transferable[]) {
        this.#record.dispatchMessage(data, (transfer ?? []) as unknown as MessagePort[])
      }

      terminate() {
        this.#record.terminatedByParent = true
      }
    }

    const guestScope: Record<string, unknown> = {
      origin: 'null',
      parent: fakeParent,
      navigator: { sendBeacon: () => true },
      Worker: SpyGeneratedWorker,
      addEventListener(type: string, listener: (event: unknown) => void) {
        let set = guestListeners.get(type)
        if (!set) {
          set = new Set()
          guestListeners.set(type, set)
        }
        set.add(listener)
      },
    }
    guestScope.globalThis = guestScope
    vm.runInContext(bootstrapScript.source, vm.createContext(guestScope), { filename: '/wasm-sandbox/bootstrap.js' })

    const dispatchGuest = (event: { origin: string, source: unknown, data: unknown, ports: Array<{ postMessage: () => void, close: () => void }> }) => {
      for (const listener of [...(guestListeners.get('message') ?? [])]) {
        listener(event)
      }
    }

    const makeSpyPort = () => {
      let closed = false
      return {
        port: {
          postMessage() {},
          close() {
            closed = true
          },
        },
        isClosed: () => closed,
      }
    }

    const creds = generateWasmSandboxSessionCredentials()
    const validGuestHandoff = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
      channelToken: creds.channelToken,
      runtime: 'js_sandbox',
    }

    // 1. Wrong origin, opaque 'null' origin, wrong source, bad contractVersion, invalid token, bad runtime -> ALL close ports & spawn 0 workers
    const rejectedCases = [
      { origin: 'https://evil.example', source: fakeParent, data: validGuestHandoff },
      { origin: 'null', source: fakeParent, data: validGuestHandoff },
      { origin: TEST_APP_ORIGIN, source: rogueParent, data: validGuestHandoff },
      { origin: TEST_APP_ORIGIN, source: fakeParent, data: { ...validGuestHandoff, contractVersion: 'wrong.v0' } },
      { origin: TEST_APP_ORIGIN, source: fakeParent, data: { ...validGuestHandoff, channelToken: 'short' } },
      { origin: TEST_APP_ORIGIN, source: fakeParent, data: { ...validGuestHandoff, runtime: 'ruby_wasm' } },
      { origin: TEST_APP_ORIGIN, source: fakeParent, data: { ...validGuestHandoff, type: 'wrong_type' } },
      { origin: TEST_APP_ORIGIN, source: fakeParent, data: { ...validGuestHandoff, extra: true } },
    ]

    for (const bad of rejectedCases) {
      const spy = makeSpyPort()
      dispatchGuest({ ...bad, ports: [spy.port] })
      expect(spy.isClosed()).toBe(true)
    }
    expect(createdWorkers).toHaveLength(0)

    // 2. Valid handoff binds 1 worker
    const validChannel = new MessageChannel()
    const dupWorkerChannel = new MessageChannel()
    const directWorker = createIsolatedWorkerVm({
      workerSource: workerBootstrap.source,
      scriptUrl: WASM_SANDBOX_BOOTSTRAP_WORKER_PATH,
      drivers: createDefaultWasmSandboxDriverRegistry(),
    })

    try {
      for (const listener of [...(guestListeners.get('message') ?? [])]) {
        listener({
          origin: TEST_APP_ORIGIN,
          source: fakeParent,
          data: validGuestHandoff,
          ports: transferRealPorts([validChannel.port2]),
        })
      }
      expect(createdWorkers).toHaveLength(1)

      // 3. Second duplicate handoff on guest bootstrap closes its port and spawns 0 additional workers
      const dupGuestSpy = makeSpyPort()
      dispatchGuest({
        origin: TEST_APP_ORIGIN,
        source: fakeParent,
        data: {
          ...validGuestHandoff,
          channelToken: generateWasmSandboxSessionCredentials().channelToken,
        },
        ports: [dupGuestSpy.port],
      })
      expect(dupGuestSpy.isClosed()).toBe(true)
      expect(createdWorkers).toHaveLength(1)

      // 4. Direct duplicate handoff on the ALREADY-bound worker closes its port and does NOT hijack the bound channel
      createdWorkers[0]!.dispatchMessage(
        {
          contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
          type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
          channelToken: generateWasmSandboxSessionCredentials().channelToken,
          runtime: 'js_sandbox',
          maxEnvelopeBytes: 1024,
        },
        [dupWorkerChannel.port2],
      )

      // 5. Original bound worker still responds cleanly to valid init_session + execute_code AND rejects oversized & wrong-token envelopes!
      const receivedMessages: Array<Record<string, unknown>> = []
      const donePromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for worker protocol responses')), 2000)
        validChannel.port1.onmessage = (event: MessageEvent) => {
          const msg = event.data as Record<string, unknown>
          receivedMessages.push(msg)
          if (msg.type === 'sandbox_ready') {
            // Send wrong-token message first -> worker must emit protocol_violation fault without running
            validChannel.port1.postMessage({
              contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
              direction: 'host_to_sandbox',
              type: 'execute_code',
              runId: creds.runId,
              channelToken: generateWasmSandboxSessionCredentials().channelToken,
              code: 'console.log("rogue")',
            })
            // Send oversized execute_code (> 1024 bytes maxEnvelopeBytes) -> worker must emit protocol_violation fault
            validChannel.port1.postMessage({
              contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
              direction: 'host_to_sandbox',
              type: 'execute_code',
              runId: creds.runId,
              channelToken: creds.channelToken,
              code: `console.log("${'x'.repeat(1200)}")`,
            })
            // Send legitimate execute_code -> succeeds cleanly!
            validChannel.port1.postMessage({
              contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
              direction: 'host_to_sandbox',
              type: 'execute_code',
              runId: creds.runId,
              channelToken: creds.channelToken,
              code: 'console.log("hijack-proof-ok");',
            })
          }
          else if (msg.type === 'execution_result') {
            clearTimeout(timer)
            resolve()
          }
        }
        validChannel.port1.start()
      })

      validChannel.port1.postMessage({
        contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
        direction: 'host_to_sandbox',
        type: 'init_session',
        runId: creds.runId,
        channelToken: creds.channelToken,
        runtime: 'js_sandbox',
        resourceLimits: {
          maxCodeInputBytes: 4096,
          timeoutMs: 2000,
          memoryLimitBytes: 16 * 1024 * 1024,
          maxOutputBytes: 4096,
          maxTableRows: 50,
          maxTableColumns: 10,
          maxTableCellChars: 128,
          workerLifetime: 'single_run',
          maxFaultsBeforeRecycle: 1,
        },
      })

      await donePromise
      expect(receivedMessages.some(m => m.type === 'sandbox_ready' && m.runId === creds.runId)).toBe(true)
      const faults = receivedMessages.filter(m => m.type === 'execution_fault')
      expect(faults).toHaveLength(2)
      expect(faults.every(f => f.faultCode === 'protocol_violation')).toBe(true)
      const result = receivedMessages.find(m => m.type === 'execution_result')
      expect(result?.status).toBe('completed')
      expect(result?.stdout).toBe('hijack-proof-ok\n')

      // 6. Direct worker rejects malformed handoffs (invalid maxEnvelopeBytes / bad contractVersion / short token)
      const invalidWorkerHandoffs = [
        { contractVersion: 'bad.v0', type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE, channelToken: creds.channelToken, runtime: 'js_sandbox', maxEnvelopeBytes: 2048 },
        { contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION, type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE, channelToken: 'too-short', runtime: 'js_sandbox', maxEnvelopeBytes: 2048 },
        { contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION, type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE, channelToken: creds.channelToken, runtime: 'js_sandbox', maxEnvelopeBytes: 64 },
        { contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION, type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE, channelToken: creds.channelToken, runtime: 'js_sandbox', maxEnvelopeBytes: 999_999 },
      ]
      for (const badHandoff of invalidWorkerHandoffs) {
        const ch = new MessageChannel()
        try {
          directWorker.dispatchMessage(badHandoff, [ch.port2])
        }
        finally {
          ch.port1.close()
        }
      }
      // After rejecting all invalid handoffs, direct worker is STILL unbound and accepts a legitimate handoff cleanly
      const cleanDirectCh = new MessageChannel()
      try {
        directWorker.dispatchMessage(
          {
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
            channelToken: creds.channelToken,
            runtime: 'js_sandbox',
            maxEnvelopeBytes: 4096,
          },
          [cleanDirectCh.port2],
        )
        const readyAfterRejects = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('Timed out waiting for direct worker sandbox_ready')), 1500)
          cleanDirectCh.port1.onmessage = (e: MessageEvent) => {
            clearTimeout(t)
            resolve(e.data as Record<string, unknown>)
          }
          cleanDirectCh.port1.start()
          cleanDirectCh.port1.postMessage({
            contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
            direction: 'host_to_sandbox',
            type: 'init_session',
            runId: generateWasmSandboxSessionCredentials().runId,
            channelToken: creds.channelToken,
            runtime: 'js_sandbox',
            resourceLimits: {
              maxCodeInputBytes: 4096,
              timeoutMs: 2000,
              memoryLimitBytes: 16 * 1024 * 1024,
              maxOutputBytes: 4096,
              maxTableRows: 50,
              maxTableColumns: 10,
              maxTableCellChars: 128,
              workerLifetime: 'single_run',
              maxFaultsBeforeRecycle: 1,
            },
          })
        })
        expect(readyAfterRejects.type).toBe('sandbox_ready')
      }
      finally {
        cleanDirectCh.port1.close()
      }
    }
    finally {
      validChannel.port1.close()
      dupWorkerChannel.port1.close()
      for (const worker of [...createdWorkers, directWorker]) {
        for (const p of worker.transferredPorts) {
          try {
            p.close()
          }
          catch {
            // ignore
          }
        }
      }
    }
  })

  test('cancels in-flight execution via AbortSignal -> worker AbortController, terminates cleanly, and recovers on subsequent run', async () => {
    let resolveInFlightReady!: () => void
    const inFlightReady = new Promise<void>((resolve) => {
      resolveInFlightReady = resolve
    })
    let driverSignalAborted = false
    let resolveAbortObserved!: () => void
    const abortObserved = new Promise<void>((resolve) => {
      resolveAbortObserved = resolve
    })

    const harness = installGeneratedVmBrowserHarness({
      getWorkerConfig(spawnIndex) {
        if (spawnIndex === 0) {
          return {
            singleDriver: (req: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
              resolveInFlightReady()
              req.signal.addEventListener('abort', () => {
                driverSignalAborted = true
                resolveAbortObserved()
                reject(createWasmSandboxAbortError())
              }, { once: true })
            }),
          }
        }
        return { drivers: createDefaultWasmSandboxDriverRegistry() }
      },
    })

    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      transportFactory: createBrowserIframeWasmSandboxTransportFactory(),
    })

    try {
      const ac = new AbortController()
      const runPromise = host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("in-flight");',
        signal: ac.signal,
      })

      await inFlightReady
      ac.abort()

      let caughtError: unknown = null
      try {
        await runPromise
      }
      catch (err) {
        caughtError = err
      }
      expect(isWasmSandboxAbortError(caughtError)).toBe(true)
      expect((caughtError as DOMException).name).toBe('AbortError')

      // Wait for real MessagePort terminate_run delivery into generated worker.js
      await abortObserved
      expect(driverSignalAborted).toBe(true)
      expect(harness.frames[0]?.removed).toBe(true)
      expect(harness.frames[0]?.workers[0]?.terminatedByParent).toBe(true)
      expect(harness.frames[0]?.workers[0]?.closedBySelf).toBe(true)

      // Subsequent run on a fresh worker succeeds cleanly
      const recovery = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("post-cancel-ok");',
      })
      expect(recovery.kind).toBe('result')
      if (recovery.kind === 'result') {
        expect(recovery.result.status).toBe('completed')
        expect(recovery.result.stdout).toBe('post-cancel-ok\n')
      }
    }
    finally {
      host.dispose()
      harness.restore()
    }
  })

  test('fails closed on driver crash (redacting stack traces and secrets) AND missing driver, recovering cleanly on subsequent run', async () => {
    const harness = installGeneratedVmBrowserHarness({
      getWorkerConfig(spawnIndex) {
        if (spawnIndex === 0) {
          // Spawn #1: driver throws with raw stack trace and sensitive credential/cookie hints
          return {
            drivers: {
              js_sandbox: async () => {
                throw new Error('Synthetic driver crash\n    at secretInternal (/srv/app/secret.ts:99:12)')
              },
            },
          }
        }
        if (spawnIndex === 1) {
          // Spawn #2: driver throws with leaked #20/cookie phrase -> must fall back to safe generic fault
          return {
            drivers: {
              js_sandbox: () => {
                throw new Error('Failed reading document.cookie answerKey: secret')
              },
            },
          }
        }
        if (spawnIndex === 2) {
          // Spawn #3: missing driver (empty worker registry -> runtime_unavailable fail-closed)
          return {
            drivers: {},
          }
        }
        // Spawn #4: healthy default drivers
        return { drivers: createDefaultWasmSandboxDriverRegistry() }
      },
    })

    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      transportFactory: createBrowserIframeWasmSandboxTransportFactory(),
    })

    try {
      // 1. Async driver throw with stack trace -> structured worker_crashed fault with zero stack trace leak
      const crashOutcome = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("crash1");',
      })
      expect(crashOutcome.kind).toBe('fault')
      if (crashOutcome.kind === 'fault') {
        expect(crashOutcome.fault.faultCode).toBe('worker_crashed')
        expect(crashOutcome.fault.message).toBe('Synthetic driver crash')
        expect(crashOutcome.fault.message).not.toContain('secretInternal')
        expect(crashOutcome.fault.message).not.toContain('\n')
        expect(crashOutcome.workerRecycled).toBe(true)
      }

      // 2. Synchronous driver throw with credential/#20 text -> redacted safe fallback message
      const secretCrashOutcome = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("crash2");',
      })
      expect(secretCrashOutcome.kind).toBe('fault')
      if (secretCrashOutcome.kind === 'fault') {
        expect(secretCrashOutcome.fault.faultCode).toBe('worker_crashed')
        expect(secretCrashOutcome.fault.message).toBe('WASM sandbox worker execution fault')
        expect(secretCrashOutcome.fault.message).not.toMatch(/cookie|answerKey|secret/i)
        expect(secretCrashOutcome.workerRecycled).toBe(true)
      }

      // 3. Missing driver -> structured runtime_unavailable fail-closed fault
      const missingDriverOutcome = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("missing");',
      })
      expect(missingDriverOutcome.kind).toBe('fault')
      if (missingDriverOutcome.kind === 'fault') {
        expect(missingDriverOutcome.fault.faultCode).toBe('runtime_unavailable')
        expect(missingDriverOutcome.workerRecycled).toBe(true)
      }

      // 4. Subsequent run spawns fresh worker and succeeds cleanly
      const recovered = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("recovered-after-faults");',
      })
      expect(recovered.kind).toBe('result')
      if (recovered.kind === 'result') {
        expect(recovered.result.status).toBe('completed')
        expect(recovered.result.stdout).toBe('recovered-after-faults\n')
      }
    }
    finally {
      host.dispose()
      harness.restore()
    }
  })

  test('enforces wall-clock watchdog timeout against hung generated worker driver, terminates worker, and succeeds on subsequent run', async () => {
    let hungSignalAborted = false
    let resolveHungAbort!: () => void
    const hungAbortObserved = new Promise<void>((resolve) => {
      resolveHungAbort = resolve
    })

    const harness = installGeneratedVmBrowserHarness({
      getWorkerConfig(spawnIndex) {
        if (spawnIndex === 0) {
          return {
            drivers: {
              python_pyodide: (req: { signal: AbortSignal }) => new Promise((_resolve) => {
                req.signal.addEventListener('abort', () => {
                  hungSignalAborted = true
                  resolveHungAbort()
                }, { once: true })
              }),
            },
          }
        }
        return { drivers: createDefaultWasmSandboxDriverRegistry() }
      },
    })

    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      transportFactory: createBrowserIframeWasmSandboxTransportFactory(),
    })

    try {
      const timeoutOutcome = await host.execute({
        runtime: 'python_pyodide',
        code: 'print("hang")',
        resourceLimits: { timeoutMs: 120 },
      })
      expect(timeoutOutcome.kind).toBe('fault')
      if (timeoutOutcome.kind === 'fault') {
        expect(timeoutOutcome.fault.faultCode).toBe('timeout')
        expect(timeoutOutcome.workerRecycled).toBe(true)
      }

      await hungAbortObserved
      expect(hungSignalAborted).toBe(true)
      expect(harness.frames[0]?.removed).toBe(true)
      expect(harness.frames[0]?.workers[0]?.terminatedByParent).toBe(true)
      expect(harness.frames[0]?.workers[0]?.closedBySelf).toBe(true)

      // Fresh subsequent run succeeds cleanly
      const freshRun = await host.execute({
        runtime: 'python_pyodide',
        code: 'print("after-timeout-ok")',
      })
      expect(freshRun.kind).toBe('result')
      if (freshRun.kind === 'result') {
        expect(freshRun.result.status).toBe('completed')
        expect(freshRun.result.stdout).toBe('after-timeout-ok\n')
      }
    }
    finally {
      host.dispose()
      harness.restore()
    }
  })

  test('closes guestPort cleanly and terminates worker when generated bootstrap script encounters Worker construction throw or error event', () => {
    const bootstrapScript = buildWasmSandboxGuestBootstrapScript({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
    })
    const creds = generateWasmSandboxSessionCredentials()
    const validPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      type: WASM_SANDBOX_PORT_HANDOFF_MESSAGE_TYPE,
      channelToken: creds.channelToken,
      runtime: 'js_sandbox',
    }

    // Case A: new Worker(...) throws synchronously -> guestPort must be closed and subsequent handoffs rejected
    const listenersA = new Map<string, Set<(event: unknown) => void>>()
    const guestA: Record<string, unknown> = {
      origin: 'null',
      Worker: function ThrowingWorker() {
        throw new Error('Blocked by CSP')
      },
      addEventListener(type: string, fn: (event: unknown) => void) {
        let set = listenersA.get(type)
        if (!set) {
          set = new Set()
          listenersA.set(type, set)
        }
        set.add(fn)
      },
    }
    guestA.globalThis = guestA
    vm.runInContext(bootstrapScript.source, vm.createContext(guestA), { filename: '/wasm-sandbox/bootstrap.js' })

    let portAClosed = false
    const spyPortA = { postMessage() {}, close() { portAClosed = true } }
    for (const fn of [...(listenersA.get('message') ?? [])]) {
      fn({ origin: TEST_APP_ORIGIN, data: validPayload, ports: [spyPortA] })
    }
    expect(portAClosed).toBe(true)

    let secondPortAClosed = false
    const secondSpyPortA = { postMessage() {}, close() { secondPortAClosed = true } }
    for (const fn of [...(listenersA.get('message') ?? [])]) {
      fn({ origin: TEST_APP_ORIGIN, data: validPayload, ports: [secondSpyPortA] })
    }
    expect(secondPortAClosed).toBe(true)

    // Case B: Worker emits 'error' event after handoff -> worker.terminate() is called cleanly
    const listenersB = new Map<string, Set<(event: unknown) => void>>()
    let workerBTerminated = false
    let emitWorkerBError: (() => void) | null = null
    const guestB: Record<string, unknown> = {
      origin: 'null',
      Worker: class ErroringWorker {
        addEventListener(type: string, fn: () => void) {
          if (type === 'error') {
            emitWorkerBError = fn
          }
        }

        postMessage() {}

        terminate() {
          workerBTerminated = true
        }
      },
      addEventListener(type: string, fn: (event: unknown) => void) {
        let set = listenersB.get(type)
        if (!set) {
          set = new Set()
          listenersB.set(type, set)
        }
        set.add(fn)
      },
    }
    guestB.globalThis = guestB
    vm.runInContext(bootstrapScript.source, vm.createContext(guestB), { filename: '/wasm-sandbox/bootstrap.js' })

    const spyPortB = { postMessage() {}, close() {} }
    for (const fn of [...(listenersB.get('message') ?? [])]) {
      fn({ origin: TEST_APP_ORIGIN, data: validPayload, ports: [spyPortB] })
    }
    expect(workerBTerminated).toBe(false)
    expect(emitWorkerBError).not.toBeNull()
    emitWorkerBError!()
    expect(workerBTerminated).toBe(true)
  })

  test('fails closed with protocol_violation and zero value leakage when #20 disclosure markers appear in stdout, stderr, table cells, or split across fields', async () => {
    const cases: Array<{
      readonly label: string
      readonly outcome: Record<string, unknown>
      readonly forbiddenSentinels: readonly string[]
    }> = [
      {
        label: 'stdout key + prose answer values',
        outcome: {
          status: 'completed',
          stdout: 'Output: "answerKey":"SENTINEL_SECRET_ANSWER_9471" The correct answer is SENTINEL_PROSE_ANSWER_4812',
          stderr: '',
          tables: [],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['answerKey', 'correct answer', 'SENTINEL_SECRET_ANSWER_9471', 'SENTINEL_PROSE_ANSWER_4812'],
      },
      {
        label: 'stderr rubricCriteria value',
        outcome: {
          status: 'completed',
          stdout: 'ok',
          stderr: 'rubricCriteria: ["SENTINEL_RUBRIC_CRITERION_7721"]',
          tables: [],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['rubricCriteria', 'SENTINEL_RUBRIC_CRITERION_7721'],
      },
      {
        label: 'table cell tolerances numeric + quoted value',
        outcome: {
          status: 'completed',
          stdout: '',
          stderr: '',
          tables: [
            {
              name: 'query_result',
              columns: ['dept', 'note'],
              rows: [['CS', 'tolerances: 0.037194 "tolerances":"SENTINEL_TOLERANCE_0_0371" ok']],
            },
          ],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['tolerances', '0.037194', 'SENTINEL_TOLERANCE_0_0371'],
      },
      {
        label: 'cross-field split disclosure across stdout and stderr',
        outcome: {
          status: 'completed',
          stdout: 'The correct',
          stderr: 'answer is SENTINEL_SPLIT_8842',
          tables: [],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['The correct', 'SENTINEL_SPLIT_8842'],
      },
      {
        label: 'split disclosure with preceding value sentinel when stderr falls past maxOutputBytes truncation budget',
        outcome: {
          status: 'completed',
          stdout: `SENTINEL_PRE_TRUNC_VALUE_6193 ${'x'.repeat(20_000)} The correct`,
          stderr: 'answer is B SENTINEL_POST_TRUNC_STDERR_4029',
          tables: [],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['SENTINEL_PRE_TRUNC_VALUE_6193', 'SENTINEL_POST_TRUNC_STDERR_4029', 'The correct'],
      },
      {
        label: 'tight-joined split disclosure across adjacent table cells dropped past maxTableRows truncation budget',
        outcome: {
          status: 'completed',
          stdout: 'SENTINEL_TIGHT_SPLIT_7310',
          stderr: '',
          tables: [
            {
              name: 'res',
              columns: ['a', 'b'],
              rows: [
                ...Array.from({ length: WASM_SANDBOX_LIMITS.maxTableRows + 5 }, (_, i) => [`row-${i}`, `val-${i}`]),
                ['answer', 'Key: "choice-beta-two"'],
              ],
            },
          ],
          elapsedMs: 4,
        },
        forbiddenSentinels: ['SENTINEL_TIGHT_SPLIT_7310', 'choice-beta-two'],
      },
    ]

    const defaultRegistry = createDefaultWasmSandboxDriverRegistry()
    const env = installGeneratedVmBrowserHarness({
      getWorkerConfig(spawnIndex) {
        const currentCase = cases[spawnIndex]
        if (currentCase) {
          return {
            drivers: {
              sqlite_wasm: async () => currentCase.outcome,
            },
          }
        }
        return { drivers: defaultRegistry }
      },
    })

    const host = createWasmSandboxHost({
      appOrigin: TEST_APP_ORIGIN,
      sandboxOrigin: TEST_SANDBOX_ORIGIN,
      iframeSandbox: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      transportFactory: createBrowserIframeWasmSandboxTransportFactory(),
    })

    try {
      for (const testCase of cases) {
        const res = await host.execute({
          runtime: 'sqlite_wasm',
          code: 'SELECT 1;',
        })
        expect(res.kind, testCase.label).toBe('fault')
        if (res.kind === 'fault') {
          expect(res.fault.faultCode, testCase.label).toBe('protocol_violation')
          const serialized = JSON.stringify(res)
          for (const sentinel of testCase.forbiddenSentinels) {
            expect(serialized, `${testCase.label} leaked ${sentinel}`).not.toContain(sentinel)
          }
        }
      }

      // Subsequent clean run recovers cleanly on a fresh worker
      const recovery = await host.execute({
        runtime: 'js_sandbox',
        code: 'console.log("clean-after-s20-fault");',
      })
      expect(recovery.kind).toBe('result')
      if (recovery.kind === 'result') {
        expect(recovery.result.stdout).toContain('clean-after-s20-fault')
      }
    }
    finally {
      host.dispose()
      env.restore()
    }
  })
})
