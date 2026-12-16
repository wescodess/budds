import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { LearnInputValidationError } from './learn-v2-errors'
import {
  DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
  LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_T2_PROVENANCE_LABEL,
  WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS,
  WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
  WASM_SANDBOX_LIMITS,
  WASM_SANDBOX_MESSAGE_TRANSPORTS,
  WASM_SANDBOX_NO_STORE_CACHE_CONTROL,
  WASM_SANDBOX_REFERENCE_TEMPLATES,
  WASM_SANDBOX_RUNTIMES,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  assertWasmSandboxStandard20Clean,
  buildSafeWasmExecutionResult,
  buildWasmSandboxDocumentCsp,
  buildWasmSandboxWorkerCsp,
  getWasmLabTemplateById,
  getWasmSandboxRegistry,
  listSafeWasmLabTemplates,
  projectSafeWasmLabTemplate,
  shouldRecycleSandboxWorker,
  timingSafeEqualWasmTokens,
  truncateSandboxOutputStreams,
  truncateUtf8Safe,
  utf8ByteLength,
  validateWasmLabTemplateCatalog,
  validateWasmLabTemplateEnvelope,
  validateWasmSandboxCsp,
  validateWasmSandboxIframePolicy,
  validateWasmSandboxOrigin,
  validateWasmSandboxOrigins,
  validateWasmSandboxResourceLimits,
  validateWasmSandboxStandard20,
  verifySandboxMessageEnvelope,
  type WasmLabTemplateEnvelope,
} from './learn-m4-wasm-sandbox'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const VALID_APP_ORIGIN = 'https://budds.app'
const VALID_SANDBOX_ORIGIN = 'https://wasm-sandbox.budds-exec.app'
const VALID_RUN_ID = 'run_20261215_abcdef01'
const VALID_CHANNEL_TOKEN = 'tok_channel_9f8e7d6c5b4a3210fedcba987654'

function cloneWasmTemplate(labId: string): Record<string, unknown> {
  const found = getWasmLabTemplateById(labId)
  if (!found) throw new Error(`Missing reference WASM lab template: ${labId}`)
  return structuredClone(found) as unknown as Record<string, unknown>
}

function buildRightsDependentWasmTemplate(
  tier: 'T0' | 'T1' | 'T2' = 'T1',
  labId = 'wasm-sqlite-group-by-having',
): WasmLabTemplateEnvelope {
  const base = cloneWasmTemplate(labId)
  base.provenanceTier = tier
  base.provenanceLabel = tier === 'T0'
    ? MICROLAB_T0_PROVENANCE_LABEL
    : tier === 'T1'
      ? MICROLAB_T1_PROVENANCE_LABEL
      : MICROLAB_T2_PROVENANCE_LABEL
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

describe('M4-04A WASM sandbox registry, reference templates & module purity', () => {
  test('ships frozen validated reference templates covering all 3 runtimes with ungraded invariants', () => {
    expect(WASM_SANDBOX_REFERENCE_TEMPLATES).toHaveLength(3)
    expect(Object.isFrozen(WASM_SANDBOX_REFERENCE_TEMPLATES)).toBe(true)

    const registry = getWasmSandboxRegistry()
    expect(registry.contractVersion).toBe(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION)
    expect(registry.runtimes.map(r => r.runtime)).toEqual([...WASM_SANDBOX_RUNTIMES])
    expect(registry.runtimes.every(r => r.graded === false && r.awardsMastery === false)).toBe(true)
    expect(registry.supportedTransports).toEqual([...WASM_SANDBOX_MESSAGE_TRANSPORTS])
    expect(registry.iframeSandboxAttribute).toBe('allow-scripts')
    expect(registry.allowedIframeTokens).toEqual(['allow-scripts'])

    const coveredRuntimes = new Set(WASM_SANDBOX_REFERENCE_TEMPLATES.map(t => t.runtime))
    expect(coveredRuntimes).toEqual(new Set(WASM_SANDBOX_RUNTIMES))

    for (const template of WASM_SANDBOX_REFERENCE_TEMPLATES) {
      expect(template.contractVersion).toBe(LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION)
      expect(template.graded).toBe(false)
      expect(template.awardsMastery).toBe(false)
      expect(template.provenanceTier).toBe('T2')
      expect(template.provenanceLabel).toBe(MICROLAB_T2_PROVENANCE_LABEL)
      expect(validateWasmSandboxStandard20(template)).toEqual([])
    }

    expect(getWasmLabTemplateById('wasm-python-moving-average')?.runtime).toBe('python_pyodide')
    expect(getWasmLabTemplateById('wasm-sqlite-group-by-having')?.runtime).toBe('sqlite_wasm')
    expect(getWasmLabTemplateById('wasm-js-recursion-trace')?.runtime).toBe('js_sandbox')
    expect(getWasmLabTemplateById('missing-wasm-lab')).toBeNull()

    const duplicate = [
      cloneWasmTemplate('wasm-python-moving-average'),
      cloneWasmTemplate('wasm-python-moving-average'),
    ]
    expect(() => validateWasmLabTemplateCatalog(duplicate)).toThrow(LearnInputValidationError)
  })

  test('module source is strictly pure (zero Math.random, eval, new Function, or Convex/Nitro/Vue/DOM imports)', () => {
    const rawSource = readFileSync(resolve(REPO_ROOT, 'shared/learn-m4-wasm-sandbox.ts'), 'utf8')
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
    expect(codeOnly).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
    expect(codeOnly).not.toMatch(/(?<![A-Za-z0-9_])eval\s*\(/u)
    expect(codeOnly).not.toMatch(/\bnew\s+Function\s*\(/u)
    expect(codeOnly).not.toMatch(/from\s+['"](?:convex|vue|nuxt|h3|nitropack)/u)
    expect(codeOnly).not.toMatch(/\b(?:window|document)\s*\./u)
  })
})

describe('1. Dedicated credential-free origin & iframe sandbox policy validation', () => {
  test('accepts distinct HTTPS origins with allow-scripts only and emits validated CSP headers', () => {
    const policy = validateWasmSandboxOrigins({
      appOrigin: VALID_APP_ORIGIN,
      sandboxOrigin: VALID_SANDBOX_ORIGIN,
      iframeSandbox: 'allow-scripts',
    })

    expect(policy.appOrigin).toBe(VALID_APP_ORIGIN)
    expect(policy.sandboxOrigin).toBe(VALID_SANDBOX_ORIGIN)
    expect(policy.allowLoopbackDev).toBe(false)
    expect(policy.iframeSandbox).toBe('allow-scripts')
    expect(policy.iframeTokens).toEqual(['allow-scripts'])
    expect(policy.documentCsp).toContain(`frame-ancestors ${VALID_APP_ORIGIN}`)
    expect(policy.documentCsp).toContain('connect-src \'none\'')
    expect(policy.workerCsp).toBe('default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'none\'')
  })

  test('rejects same-origin, same-hostname cross-port in production, non-HTTPS, credentials, paths/queries/fragments, and opaque null origins', () => {
    // Same-origin (exact & case-insensitive)
    expect(() => validateWasmSandboxOrigins({
      appOrigin: 'https://budds.app',
      sandboxOrigin: 'https://budds.app',
    })).toThrow(/dedicated cross-origin/i)

    expect(() => validateWasmSandboxOrigins({
      appOrigin: 'https://budds.app',
      sandboxOrigin: 'https://BUDDS.APP',
    })).toThrow(/dedicated cross-origin/i)

    // Production same-hostname cross-port cookie-sharing prevention
    expect(() => validateWasmSandboxOrigins({
      appOrigin: 'https://budds.app',
      sandboxOrigin: 'https://budds.app:8443',
    })).toThrow(/distinct hostname/i)

    // Non-HTTPS origins rejected by default
    const rejectedOrigins = [
      'http://wasm-sandbox.budds-exec.app',
      'http://127.0.0.1:4173',
      'http://localhost:4173',
      'https://127.0.0.1:4173',
      'https://localhost:4173',
      'https://user:pass@wasm-sandbox.budds-exec.app',
      'https://user@wasm-sandbox.budds-exec.app',
      'https://@wasm-sandbox.budds-exec.app',
      'https://wasm-sandbox.budds-exec.app/',
      'https://wasm-sandbox.budds-exec.app/run',
      'https://wasm-sandbox.budds-exec.app?mode=py',
      'https://wasm-sandbox.budds-exec.app#hash',
      'https://wasm-sandbox.budds-exec.app:443',
      'https://wasm-sandbox.budds-exec.app.',
      'https://192.168.1.5',
      'https://sandbox.local',
      'https://sandbox.internal',
      'null',
      'NULL',
      '*',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'blob:https://budds.app/1234',
      'file:///etc/passwd',
      ' https://wasm-sandbox.budds-exec.app',
    ]

    for (const badOrigin of rejectedOrigins) {
      expect(() => validateWasmSandboxOrigins({
        appOrigin: VALID_APP_ORIGIN,
        sandboxOrigin: badOrigin,
      })).toThrow(LearnInputValidationError)
    }

    // Unknown policy keys or non-boolean allowLoopbackDev rejected
    expect(() => validateWasmSandboxOrigins({
      appOrigin: VALID_APP_ORIGIN,
      sandboxOrigin: VALID_SANDBOX_ORIGIN,
      allowLoopbackDev: 'true' as unknown as boolean,
    })).toThrow(LearnInputValidationError)

    expect(() => validateWasmSandboxOrigins({
      appOrigin: VALID_APP_ORIGIN,
      sandboxOrigin: VALID_SANDBOX_ORIGIN,
      extraKey: true,
    })).toThrow(LearnInputValidationError)
  })

  test('allows loopback HTTP dev origins ONLY with allowLoopbackDev: true, explicit port, and strict origin/port separation', () => {
    const devSameHostDiffPort = validateWasmSandboxOrigins({
      appOrigin: 'http://localhost:3000',
      sandboxOrigin: 'http://localhost:4173',
      allowLoopbackDev: true,
      iframeSandbox: 'allow-scripts',
    })
    expect(devSameHostDiffPort.appOrigin).toBe('http://localhost:3000')
    expect(devSameHostDiffPort.sandboxOrigin).toBe('http://localhost:4173')
    expect(devSameHostDiffPort.documentCsp).toContain('frame-ancestors http://localhost:3000')

    const devLoopbackIp = validateWasmSandboxOrigins({
      appOrigin: 'http://localhost:3000',
      sandboxOrigin: 'http://127.0.0.1:4173',
      allowLoopbackDev: true,
    })
    expect(devLoopbackIp.sandboxOrigin).toBe('http://127.0.0.1:4173')

    // Still rejects same origin/port in loopback dev
    expect(() => validateWasmSandboxOrigins({
      appOrigin: 'http://127.0.0.1:4173',
      sandboxOrigin: 'http://127.0.0.1:4173',
      allowLoopbackDev: true,
    })).toThrow(/dedicated cross-origin/i)

    // Still rejects missing port, default port :80, and non-loopback HTTP even when allowLoopbackDev: true
    expect(() => validateWasmSandboxOrigin('http://127.0.0.1', 'sandboxOrigin', { allowLoopbackDev: true })).toThrow(/explicit non-default port/i)
    expect(() => validateWasmSandboxOrigin('http://localhost:80', 'sandboxOrigin', { allowLoopbackDev: true })).toThrow(/explicit non-default port/i)
    expect(() => validateWasmSandboxOrigin('http://sandbox.budds.app:4173', 'sandboxOrigin', { allowLoopbackDev: true })).toThrow(/loopback dev hosts/i)
  })

  test('strictly enforces iframe sandbox="allow-scripts" ONLY and rejects every forbidden token', () => {
    expect(validateWasmSandboxIframePolicy('allow-scripts')).toEqual({
      sandboxAttribute: WASM_SANDBOX_IFRAME_SANDBOX_ATTRIBUTE,
      tokens: ['allow-scripts'],
    })

    for (const forbidden of WASM_SANDBOX_FORBIDDEN_IFRAME_TOKENS) {
      expect(() => validateWasmSandboxIframePolicy(`allow-scripts ${forbidden}`)).toThrow(LearnInputValidationError)
      expect(() => validateWasmSandboxIframePolicy(forbidden)).toThrow(LearnInputValidationError)
      expect(() => validateWasmSandboxOrigins({
        appOrigin: VALID_APP_ORIGIN,
        sandboxOrigin: VALID_SANDBOX_ORIGIN,
        iframeSandbox: `allow-scripts ${forbidden}`,
      })).toThrow(LearnInputValidationError)
    }

    const malformedAttrs = [
      '',
      ' ',
      ' allow-scripts',
      'allow-scripts ',
      'allow-scripts allow-scripts',
      'ALLOW-SCRIPTS',
      'allow-scripts allow-unknown',
      'allow-scripts\nallow-same-origin',
    ]
    for (const attr of malformedAttrs) {
      expect(() => validateWasmSandboxIframePolicy(attr)).toThrow(LearnInputValidationError)
    }
  })
})

describe('2. Strict Document & Worker CSP builders and parser/validator', () => {
  test('builds and validates exact minimal Document and Worker CSPs', () => {
    const docCsp = buildWasmSandboxDocumentCsp(VALID_APP_ORIGIN)
    expect(docCsp).toBe(
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'none'; img-src 'none'; frame-ancestors ${VALID_APP_ORIGIN}; base-uri 'none'; form-action 'none'`,
    )

    const parsedDoc = validateWasmSandboxCsp(docCsp, {
      target: 'document',
      expectedAppOrigin: VALID_APP_ORIGIN,
    })
    expect(parsedDoc.target).toBe('document')
    expect(parsedDoc.frameAncestorsOrigin).toBe(VALID_APP_ORIGIN)
    expect(parsedDoc.directives['connect-src']).toEqual(['\'none\''])
    expect(parsedDoc.directives['script-src']).toEqual(['\'self\'', '\'wasm-unsafe-eval\''])

    const workerCsp = buildWasmSandboxWorkerCsp()
    expect(workerCsp).toBe('default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'none\'')

    const parsedWorker = validateWasmSandboxCsp(workerCsp, { target: 'worker' })
    expect(parsedWorker.target).toBe('worker')
    expect(parsedWorker.frameAncestorsOrigin).toBeNull()
    expect(parsedWorker.directives['connect-src']).toEqual(['\'none\''])
  })

  test('rejects missing connect-src none, unsafe-eval, unsafe-inline, wildcards, wildcard frame-ancestors, duplicates, and header injection', () => {
    const validDoc = buildWasmSandboxDocumentCsp(VALID_APP_ORIGIN)

    const badDocPolicies = [
      // Missing connect-src 'none'
      validDoc.replace('; connect-src \'none\'', ''),
      validDoc.replace('connect-src \'none\'', 'connect-src \'self\''),
      // Forbidden unsafe-eval / unsafe-inline / wildcards
      validDoc.replace('\'wasm-unsafe-eval\'', '\'unsafe-eval\''),
      validDoc.replace('\'wasm-unsafe-eval\'', '\'wasm-unsafe-eval\' \'unsafe-inline\''),
      validDoc.replace('img-src \'none\'', 'img-src *'),
      validDoc.replace('script-src \'self\' \'wasm-unsafe-eval\'', 'script-src \'self\' \'wasm-unsafe-eval\' https:'),
      validDoc.replace('script-src \'self\' \'wasm-unsafe-eval\'', 'script-src \'self\' \'wasm-unsafe-eval\' blob:'),
      // Wildcard, keyword, multi-origin, or mismatched frame-ancestors
      validDoc.replace(`frame-ancestors ${VALID_APP_ORIGIN}`, 'frame-ancestors *'),
      validDoc.replace(`frame-ancestors ${VALID_APP_ORIGIN}`, 'frame-ancestors https://*.budds.app'),
      validDoc.replace(`frame-ancestors ${VALID_APP_ORIGIN}`, 'frame-ancestors \'self\''),
      validDoc.replace(`frame-ancestors ${VALID_APP_ORIGIN}`, `frame-ancestors ${VALID_APP_ORIGIN} https://evil.example`),
      validDoc.replace(`frame-ancestors ${VALID_APP_ORIGIN}`, 'frame-ancestors https://other.example'),
      // Duplicate directive smuggling
      `${validDoc}; connect-src https://exfil.example`,
      // Comma-delimited multi-policy header
      `${validDoc}, default-src *`,
      // Header injection CRLF
      `${validDoc}\r\nX-Injected: true`,
      // Unexpected extra directive
      `${validDoc}; navigate-to https://evil.example`,
    ]

    for (const bad of badDocPolicies) {
      expect(() => validateWasmSandboxCsp(bad, {
        target: 'document',
        expectedAppOrigin: VALID_APP_ORIGIN,
      })).toThrow(LearnInputValidationError)
    }

    const badWorkerPolicies = [
      'default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'', // missing connect-src
      'default-src \'none\'; script-src \'self\' \'unsafe-eval\'; connect-src \'none\'',
      'default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'self\'',
      'default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\' blob:; connect-src \'none\'',
      'default-src \'none\'; script-src \'self\' \'wasm-unsafe-eval\'; connect-src \'none\'; worker-src *',
    ]

    for (const bad of badWorkerPolicies) {
      expect(() => validateWasmSandboxCsp(bad, { target: 'worker' })).toThrow(LearnInputValidationError)
    }
  })
})

describe('3. Hard resource ceilings, finite safe-integers, UTF-8 safe truncation & disposable workers', () => {
  test('enforces exact ceiling boundaries and rejects NaN, Infinity, floats, and unsafe integers', () => {
    const defaults = validateWasmSandboxResourceLimits()
    expect(defaults).toEqual(DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS)
    expect(defaults.maxCodeInputBytes).toBe(32_768)
    expect(defaults.timeoutMs).toBe(4_000)
    expect(defaults.memoryLimitBytes).toBe(64 * 1024 * 1024)
    expect(defaults.maxOutputBytes).toBe(16_384)
    expect(defaults.maxTableRows).toBe(200)
    expect(defaults.maxTableColumns).toBe(24)
    expect(defaults.maxTableCellChars).toBe(256)
    expect(defaults.workerLifetime).toBe('single_run')
    expect(defaults.maxFaultsBeforeRecycle).toBe(1)

    // Exact ceilings pass
    const maxLimits = validateWasmSandboxResourceLimits({
      maxCodeInputBytes: WASM_SANDBOX_LIMITS.maxCodeInputBytes,
      timeoutMs: WASM_SANDBOX_LIMITS.maxTimeoutMs,
      memoryLimitBytes: WASM_SANDBOX_LIMITS.maxMemoryLimitBytes,
      maxOutputBytes: WASM_SANDBOX_LIMITS.maxOutputBytes,
      maxTableRows: WASM_SANDBOX_LIMITS.maxTableRows,
      maxTableColumns: WASM_SANDBOX_LIMITS.maxTableColumns,
      maxTableCellChars: WASM_SANDBOX_LIMITS.maxTableCellChars,
      workerLifetime: 'recycle_on_fault',
      maxFaultsBeforeRecycle: 1,
    })
    expect(maxLimits.timeoutMs).toBe(10_000)
    expect(maxLimits.memoryLimitBytes).toBe(128 * 1024 * 1024)

    // 1 over ceiling fails
    const overCeilingCases: Array<Record<string, unknown>> = [
      { maxCodeInputBytes: 32_769 },
      { timeoutMs: 10_001 },
      { timeoutMs: 99 },
      { memoryLimitBytes: 128 * 1024 * 1024 + 1 },
      { maxOutputBytes: 16_385 },
      { maxTableRows: 201 },
      { maxTableColumns: 25 },
      { maxTableCellChars: 257 },
      { maxFaultsBeforeRecycle: 2 },
      // Non-finite / float / unsafe integer cases
      { timeoutMs: Number.NaN },
      { timeoutMs: Number.POSITIVE_INFINITY },
      { timeoutMs: 4_000.5 },
      { maxCodeInputBytes: Number.MAX_SAFE_INTEGER + 1 },
      { memoryLimitBytes: -1 },
      { unknownLimit: 10 },
    ]

    for (const bad of overCeilingCases) {
      expect(() => validateWasmSandboxResourceLimits(bad)).toThrow(LearnInputValidationError)
    }
  })

  test('truncates combined stdout + stderr deterministically at UTF-8 code-point boundaries without splitting multi-byte chars or surrogate pairs', () => {
    // 2-byte ('é'), 3-byte ('中'), 4-byte emoji ('🚀')
    const sample = 'abé中🚀z'
    expect(utf8ByteLength(sample)).toBe(1 + 1 + 2 + 3 + 4 + 1)

    // Cap at 10 bytes: 'ab' (2) + 'é' (2) + '中' (3) = 7; adding '🚀' (4) = 11 > 10 -> stops cleanly before emoji
    const cutBeforeEmoji = truncateUtf8Safe(sample, 10)
    expect(cutBeforeEmoji).toEqual({ text: 'abé中', byteLength: 7, truncated: true })
    expect(utf8ByteLength(cutBeforeEmoji.text)).toBeLessThanOrEqual(10)

    // Cap at 11 bytes includes full 4-byte emoji cleanly
    const cutAfterEmoji = truncateUtf8Safe(sample, 11)
    expect(cutAfterEmoji).toEqual({ text: 'abé中🚀', byteLength: 11, truncated: true })

    // Combined stdout + stderr budget (16_384 bytes)
    const stdout16k = 'a'.repeat(16_380)
    const streams = truncateSandboxOutputStreams(stdout16k, '🚀extra')
    expect(streams.stdoutBytes).toBe(16_380)
    expect(streams.stderr).toBe('🚀')
    expect(streams.stderrBytes).toBe(4)
    expect(streams.totalBytes).toBe(16_384)
    expect(streams.truncated).toBe(true)

    // buildSafeWasmExecutionResult promotes 'completed' -> 'output_truncated' when truncated
    const built = buildSafeWasmExecutionResult({
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      status: 'completed',
      stdout: '中'.repeat(6_000), // 18_000 bytes > 16_384
      stderr: 'warning',
      elapsedMs: 120,
    })
    expect(built.status).toBe('output_truncated')
    expect(built.truncated).toBe(true)
    expect(built.stderr).toBe('')
    expect(utf8ByteLength(built.stdout) + utf8ByteLength(built.stderr)).toBeLessThanOrEqual(16_384)
    expect(built.graded).toBe(false)
    expect(built.awardsMastery).toBe(false)
    expect(built.provenanceTier).toBe('T2')

    // Lone surrogates and NUL bytes are deterministically sanitized
    const sanitized = truncateUtf8Safe('ok\uD800\u0000end', 64)
    expect(sanitized.text).toBe('ok\uFFFDend')
    expect(sanitized.truncated).toBe(false)
  })

  test('enforces single_run disposal and hard recycle on <= 1 run fault/timeout/memory breach', () => {
    expect(shouldRecycleSandboxWorker({
      workerLifetime: 'single_run',
      outcome: 'completed',
      faultCountInWorker: 0,
    })).toBe(true)

    expect(shouldRecycleSandboxWorker({
      workerLifetime: 'recycle_on_fault',
      outcome: 'completed',
      faultCountInWorker: 0,
    })).toBe(false)

    for (const nonCleanOutcome of ['runtime_error', 'timeout', 'memory_limit_exceeded', 'output_truncated', 'execution_fault'] as const) {
      expect(shouldRecycleSandboxWorker({
        workerLifetime: 'recycle_on_fault',
        outcome: nonCleanOutcome,
        faultCountInWorker: 0,
      })).toBe(true)
    }

    expect(shouldRecycleSandboxWorker({
      workerLifetime: 'recycle_on_fault',
      outcome: 'completed',
      faultCountInWorker: 1,
    })).toBe(true)
  })
})

describe('4. Strict postMessage typed envelopes & pre-parse verification (verifySandboxMessageEnvelope)', () => {
  test('timingSafeEqualWasmTokens compares equal, mismatched, different-length, and empty strings accurately', () => {
    expect(timingSafeEqualWasmTokens(VALID_CHANNEL_TOKEN, VALID_CHANNEL_TOKEN)).toBe(true)
    expect(timingSafeEqualWasmTokens(VALID_CHANNEL_TOKEN, `${VALID_CHANNEL_TOKEN.slice(0, -1)}0`)).toBe(false)
    expect(timingSafeEqualWasmTokens(VALID_CHANNEL_TOKEN, `${VALID_CHANNEL_TOKEN}x`)).toBe(false)
    expect(timingSafeEqualWasmTokens('', '')).toBe(true)
    expect(timingSafeEqualWasmTokens('a', '')).toBe(false)
  })

  test('verifies simulated real WHATWG browser handshake (opaque iframe postMessage + MessagePort) across all 6 message types', () => {
    const initPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox' as const,
      type: 'init_session' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      runtime: 'sqlite_wasm' as const,
      resourceLimits: DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
    }
    const execPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox' as const,
      type: 'execute_code' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      code: 'SELECT * FROM courses;',
      seedFixture: getWasmLabTemplateById('wasm-sqlite-group-by-having')!.seedFixture,
    }
    const termPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox' as const,
      type: 'terminate_run' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      reason: 'timeout' as const,
    }
    const readyPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host' as const,
      type: 'sandbox_ready' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      runtime: 'sqlite_wasm' as const,
    }
    const resultPayload = buildSafeWasmExecutionResult({
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      status: 'completed',
      stdout: '2 rows returned',
      stderr: '',
      tables: [
        {
          name: 'query_result',
          columns: ['department', 'total_enrolled'],
          rows: [
            ['Computer Science', 77],
            ['Mathematics', 28],
          ],
        },
      ],
      elapsedMs: 42,
    })
    const faultPayload = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host' as const,
      type: 'execution_fault' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      faultCode: 'memory_limit_exceeded' as const,
      message: 'WASM linear memory cap exceeded and worker was terminated.',
      workerRecycled: true,
      awardsMastery: false as const,
      graded: false as const,
      provenanceTier: 'T2' as const,
    }

    // 1. Real browser opaque-origin handshake (<iframe sandbox="allow-scripts"> without allow-same-origin):
    //    Host (https://budds.app) -> iframe sees eventOrigin === 'https://budds.app'.
    const initMsg = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: VALID_APP_ORIGIN,
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: initPayload,
    })
    expect(initMsg.type).toBe('init_session')

    const execMsg = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: VALID_APP_ORIGIN,
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: execPayload,
    })
    expect(execMsg.type).toBe('execute_code')

    const termMsg = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: VALID_APP_ORIGIN,
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: termPayload,
    })
    expect(termMsg.type).toBe('terminate_run')

    //    Iframe -> host sees opaque eventOrigin === 'null' + host-verified event.source === iframe.contentWindow.
    const readyMsg = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: readyPayload,
    })
    expect(readyMsg.type).toBe('sandbox_ready')

    const verifiedResult = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: resultPayload,
    })
    expect(verifiedResult.type).toBe('execution_result')
    if (verifiedResult.type === 'execution_result') {
      expect(verifiedResult.graded).toBe(false)
      expect(verifiedResult.awardsMastery).toBe(false)
      expect(verifiedResult.provenanceTier).toBe('T2')
      expect(verifiedResult.tables).toHaveLength(1)
    }

    const faultMsg = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: faultPayload,
    })
    expect(faultMsg.type).toBe('execution_fault')

    //    Loopback dev host_to_sandbox accepted when allowLoopbackDev: true.
    const loopbackInit = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: 'http://localhost:3000',
      expectedAppOrigin: 'http://localhost:3000',
      allowLoopbackDev: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: initPayload,
    })
    expect(loopbackInit.type).toBe('init_session')

    // 2. Transferred MessageChannel MessagePort transport (WHATWG MessageEvent.origin === '').
    const portInit = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: initPayload,
    })
    expect(portInit.type).toBe('init_session')

    const portExec = verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: execPayload,
    })
    expect(portExec.type).toBe('execute_code')

    const portReady = verifySandboxMessageEnvelope({
      direction: 'sandbox_to_host',
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: readyPayload,
    })
    expect(portReady.type).toBe('sandbox_ready')

    const portResult = verifySandboxMessageEnvelope({
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: resultPayload,
    })
    expect(portResult.type).toBe('execution_result')

    const portFault = verifySandboxMessageEnvelope({
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: faultPayload,
    })
    expect(portFault.type).toBe('execution_fault')
  })

  test('rejects missing/false sourceMatched, invalid origins across opaque postMessage & MessagePort, runId/channelToken mismatch, prototype-pollution keys, getters, oversized payloads, and grading spoofing', () => {
    const validReady = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'sandbox_to_host' as const,
      type: 'sandbox_ready' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      runtime: 'python_pyodide' as const,
    }
    const validInit = {
      contractVersion: LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION,
      direction: 'host_to_sandbox' as const,
      type: 'init_session' as const,
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      runtime: 'python_pyodide' as const,
      resourceLimits: DEFAULT_WASM_SANDBOX_RESOURCE_LIMITS,
    }

    // 1. Fail-closed sandbox_to_host (opaque_iframe_post_message): sourceMatched & eventOrigin === 'null'
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: false,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    })).toThrow(/sourceMatched: true/i)

    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    } as unknown as Parameters<typeof verifySandboxMessageEnvelope>[0])).toThrow(/sourceMatched: true/i)

    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: 'true' as unknown as boolean,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    })).toThrow(/sourceMatched: true/i)

    for (const badSandboxOrigin of ['https://evil.example', VALID_APP_ORIGIN, VALID_SANDBOX_ORIGIN, 'NULL', '']) {
      expect(() => verifySandboxMessageEnvelope({
        eventOrigin: badSandboxOrigin,
        sourceMatched: true,
        expectedRunId: VALID_RUN_ID,
        expectedChannelToken: VALID_CHANNEL_TOKEN,
        payload: validReady,
      })).toThrow(/expected eventOrigin "null"/i)
    }

    // Reject obsolete expectedSandboxOrigin option fail-closed
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedSandboxOrigin: VALID_SANDBOX_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    } as unknown as Parameters<typeof verifySandboxMessageEnvelope>[0])).toThrow(/Unsupported verifySandboxMessageEnvelope option/i)

    // 2. Fail-closed host_to_sandbox (opaque_iframe_post_message): reject 'null', wrong origin, missing/invalid expectedAppOrigin
    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: 'null',
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validInit,
    })).toThrow(/opaque "null" origin/i)

    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: 'https://evil.example',
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validInit,
    })).toThrow(/origin mismatch/i)

    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: '',
      expectedAppOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validInit,
    })).toThrow(/origin mismatch/i)

    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: 'null',
      expectedAppOrigin: 'null',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validInit,
    })).toThrow(/cannot be opaque origin "null"/i)

    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      eventOrigin: VALID_APP_ORIGIN,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validInit,
    } as unknown as Parameters<typeof verifySandboxMessageEnvelope>[0])).toThrow(/expectedAppOrigin must be a canonical origin string/i)

    // 3. Fail-closed message_port transport: requires exact eventOrigin === '' + runId/channelToken match
    for (const nonEmptyOrigin of ['null', VALID_APP_ORIGIN, VALID_SANDBOX_ORIGIN, 'https://evil.example', ' ']) {
      expect(() => verifySandboxMessageEnvelope({
        direction: 'sandbox_to_host',
        transport: 'message_port',
        eventOrigin: nonEmptyOrigin,
        expectedRunId: VALID_RUN_ID,
        expectedChannelToken: VALID_CHANNEL_TOKEN,
        payload: validReady,
      })).toThrow(/MessagePort eventOrigin must be ""/i)

      expect(() => verifySandboxMessageEnvelope({
        direction: 'host_to_sandbox',
        transport: 'message_port',
        eventOrigin: nonEmptyOrigin,
        expectedRunId: VALID_RUN_ID,
        expectedChannelToken: VALID_CHANNEL_TOKEN,
        payload: validInit,
      })).toThrow(/MessagePort eventOrigin must be ""/i)
    }

    expect(() => verifySandboxMessageEnvelope({
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: 'run_different_99999999',
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    })).toThrow(/runId or channelToken/i)

    expect(() => verifySandboxMessageEnvelope({
      direction: 'host_to_sandbox',
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: 'tok_channel_wrong_000000000000000000000',
      payload: validInit,
    })).toThrow(/runId or channelToken/i)

    expect(() => verifySandboxMessageEnvelope({
      transport: 'broadcast_channel' as unknown as 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    })).toThrow(/Envelope transport must be/i)

    // 4. Mismatched runId and channelToken on opaque postMessage
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: 'run_different_99999999',
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: validReady,
    })).toThrow(/runId or channelToken/i)

    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: 'tok_channel_wrong_000000000000000000000',
      payload: validReady,
    })).toThrow(/runId or channelToken/i)

    // 5. Pre-parse prototype-pollution keys (__proto__, constructor, prototype)
    const protoPolluted = JSON.parse(
      `{"__proto__":{"isAdmin":true},"contractVersion":"${LEARN_M4_WASM_SANDBOX_CONTRACT_VERSION}","direction":"sandbox_to_host","type":"sandbox_ready","runId":"${VALID_RUN_ID}","channelToken":"${VALID_CHANNEL_TOKEN}","runtime":"js_sandbox"}`,
    )
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: protoPolluted,
    })).toThrow(/Prototype-pollution key "__proto__"/i)

    const nestedConstructor = {
      ...validReady,
      extra: { constructor: { prototype: { polluted: true } } },
    }
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: nestedConstructor,
    })).toThrow(/Prototype-pollution key "constructor"/i)

    const nestedPrototype = {
      ...validReady,
      extra: { prototype: {} },
    }
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: nestedPrototype,
    })).toThrow(/Prototype-pollution key "prototype"/i)

    // 6. Pre-parse accessor/getter rejection (getter must NEVER execute)
    let getterInvoked = false
    const withGetter: Record<string, unknown> = { ...validReady }
    Object.defineProperty(withGetter, 'trap', {
      enumerable: true,
      get() {
        getterInvoked = true
        return 'boom'
      },
    })
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: withGetter,
    })).toThrow(/Accessor property/i)
    expect(getterInvoked).toBe(false)

    // 7. Pre-parse oversized payload & huge sparse array caps
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: { ...validReady, bloat: 'x'.repeat(WASM_SANDBOX_LIMITS.maxEnvelopeBytes + 1) },
    })).toThrow(/pre-parse byte cap/i)

    const hugeSparse: unknown[] = []
    hugeSparse.length = 100_000
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: { ...validReady, tables: hugeSparse },
    })).toThrow(/max node count/i)

    // 8. Strictly reject graded: true, awardsMastery: true, provenanceTier: 'T0', or unknown keys
    const baseResult = buildSafeWasmExecutionResult({
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      status: 'completed',
      stdout: 'ok',
      stderr: '',
      elapsedMs: 10,
    })

    for (const badPatch of [
      { graded: true },
      { awardsMastery: true },
      { provenanceTier: 'T0' },
      { provenanceTier: 'T1' },
      { masteryDelta: 1 },
      { status: 'output_truncated', truncated: false },
    ]) {
      expect(() => verifySandboxMessageEnvelope({
        eventOrigin: 'null',
        sourceMatched: true,
        expectedRunId: VALID_RUN_ID,
        expectedChannelToken: VALID_CHANNEL_TOKEN,
        payload: { ...baseResult, ...badPatch },
      })).toThrow(LearnInputValidationError)
    }

    // 9. Session-scoped tighter resourceLimits enforcement
    const tightLimits = validateWasmSandboxResourceLimits({
      timeoutMs: 500,
      maxOutputBytes: 32,
      maxTableRows: 1,
    })
    expect(() => verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      resourceLimits: tightLimits,
      payload: { ...baseResult, elapsedMs: 600 },
    })).toThrow(/exceeds session timeoutMs/i)
  })

  test('buildSafeWasmExecutionResult deterministically trims >80 KiB 200x24 SQLite tables and escaped streams to <= maxEnvelopeBytes (65_536) and round-trips through verifySandboxMessageEnvelope', () => {
    const columns = Array.from({ length: WASM_SANDBOX_LIMITS.maxTableColumns }, (_, idx) => `col_${String(idx).padStart(2, '0')}`)
    const rows = Array.from({ length: WASM_SANDBOX_LIMITS.maxTableRows }, (_, r) =>
      Array.from({ length: WASM_SANDBOX_LIMITS.maxTableColumns }, (_, c) => `cell_r${String(r).padStart(3, '0')}_c${String(c).padStart(2, '0')}_payload`),
    )
    const oversizedTable = { name: 'sqlite_large_query', columns, rows }
    const rawTableBytes = utf8ByteLength(JSON.stringify(oversizedTable))
    expect(rawTableBytes).toBeGreaterThan(80_000)

    // 1. Completed run with >80 KiB 200x24 table deterministically trims to <= 65_536 bytes
    const built = buildSafeWasmExecutionResult({
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      status: 'completed',
      stdout: '200 rows returned from sqlite_large_query',
      stderr: '',
      tables: [oversizedTable],
      elapsedMs: 95,
    })

    const builtBytes = utf8ByteLength(JSON.stringify(built))
    expect(builtBytes).toBeLessThanOrEqual(WASM_SANDBOX_LIMITS.maxEnvelopeBytes)
    expect(built.truncated).toBe(true)
    expect(built.status).toBe('output_truncated')
    expect(built.graded).toBe(false)
    expect(built.awardsMastery).toBe(false)
    expect(built.provenanceTier).toBe('T2')
    expect(built.tables).toHaveLength(1)
    expect(built.tables[0]!.name).toBe('sqlite_large_query')
    expect(built.tables[0]!.columns).toEqual(columns)
    expect(built.tables[0]!.rows.length).toBeGreaterThan(0)
    expect(built.tables[0]!.rows.length).toBeLessThan(WASM_SANDBOX_LIMITS.maxTableRows)
    expect(built.tables[0]!.rows).toEqual(rows.slice(0, built.tables[0]!.rows.length))

    // Confirm binary search retained the maximal fitting row prefix (+1 row would exceed 65_536)
    const withOneExtraRow = {
      ...built,
      tables: [{
        ...built.tables[0]!,
        rows: rows.slice(0, built.tables[0]!.rows.length + 1),
      }],
    }
    expect(utf8ByteLength(JSON.stringify(withOneExtraRow))).toBeGreaterThan(WASM_SANDBOX_LIMITS.maxEnvelopeBytes)

    // Round-trip through verifySandboxMessageEnvelope over BOTH opaque postMessage and MessagePort
    const verifiedOpaque = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: built,
    })
    expect(verifiedOpaque.type).toBe('execution_result')
    if (verifiedOpaque.type === 'execution_result') {
      expect(verifiedOpaque.graded).toBe(false)
      expect(verifiedOpaque.awardsMastery).toBe(false)
      expect(verifiedOpaque.provenanceTier).toBe('T2')
      expect(verifiedOpaque.truncated).toBe(true)
      expect(verifiedOpaque.status).toBe('output_truncated')
      expect(verifiedOpaque.tables[0]!.rows).toHaveLength(built.tables[0]!.rows.length)
    }

    const verifiedPort = verifySandboxMessageEnvelope({
      transport: 'message_port',
      eventOrigin: '',
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: built,
    })
    expect(verifiedPort.type).toBe('execution_result')
    if (verifiedPort.type === 'execution_result') {
      expect(verifiedPort.graded).toBe(false)
      expect(verifiedPort.awardsMastery).toBe(false)
      expect(verifiedPort.provenanceTier).toBe('T2')
    }

    // 2. Preserves error statuses ('runtime_error', 'timeout', 'memory_limit_exceeded') with truncated: true
    for (const errorStatus of ['runtime_error', 'timeout', 'memory_limit_exceeded'] as const) {
      const errorBuilt = buildSafeWasmExecutionResult({
        runId: VALID_RUN_ID,
        channelToken: VALID_CHANNEL_TOKEN,
        status: errorStatus,
        stdout: 'partial output',
        stderr: 'execution halted',
        tables: [oversizedTable],
        elapsedMs: 110,
      })
      expect(errorBuilt.status).toBe(errorStatus)
      expect(errorBuilt.truncated).toBe(true)
      expect(utf8ByteLength(JSON.stringify(errorBuilt))).toBeLessThanOrEqual(WASM_SANDBOX_LIMITS.maxEnvelopeBytes)
      const verifiedErr = verifySandboxMessageEnvelope({
        eventOrigin: 'null',
        sourceMatched: true,
        expectedRunId: VALID_RUN_ID,
        expectedChannelToken: VALID_CHANNEL_TOKEN,
        payload: errorBuilt,
      })
      expect(verifiedErr.type).toBe('execution_result')
    }

    // 3. Multi-table drop & JSON-escaped stdout/stderr fallback (16 KiB of '\u0001' expands to ~98 KiB JSON)
    const escapedStreamBuilt = buildSafeWasmExecutionResult({
      runId: VALID_RUN_ID,
      channelToken: VALID_CHANNEL_TOKEN,
      status: 'completed',
      stdout: '\u0001'.repeat(WASM_SANDBOX_LIMITS.maxOutputBytes),
      stderr: '',
      tables: [{ name: 't_extra', columns: ['id'], rows: [[1]] }],
      elapsedMs: 25,
    })
    expect(utf8ByteLength(JSON.stringify(escapedStreamBuilt))).toBeLessThanOrEqual(WASM_SANDBOX_LIMITS.maxEnvelopeBytes)
    expect(escapedStreamBuilt.truncated).toBe(true)
    expect(escapedStreamBuilt.status).toBe('output_truncated')
    expect(escapedStreamBuilt.tables).toEqual([])
    const verifiedEscaped = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: VALID_RUN_ID,
      expectedChannelToken: VALID_CHANNEL_TOKEN,
      payload: escapedStreamBuilt,
    })
    expect(verifiedEscaped.type).toBe('execution_result')
  })
})

describe('5. Ungraded output, Learn Standard #20 isolation, ADR-0009 provenance & G-01 rights-withdrawal projection', () => {
  test('rejects Learn Standard #20 disclosure leaks across starterCode, seedFixture, prompt, and split-across-field concatenation while allowing benign code/prose', () => {
    // 1. Forbidden keys / assignments in starterCode
    const starterLeaks = [
      'answerKey = "B"',
      'const cfg = { rubric: ["cites theorem"] };',
      'const weights = { "weights": [60, 40] };',
      'const obj = { criteria: ["must cite"] };',
      'const tol = { tolerances: 0.05 };',
      'const escaped = "{\\"criteria\\": [\\"secret\\"]}";',
      'const msg = "Correct answer: B";',
      'const check = "passingScorePercent = 80";',
      'const meta = "criteria=hidden_weight";',
    ]
    for (const leak of starterLeaks) {
      const candidate = cloneWasmTemplate('wasm-js-recursion-trace')
      candidate.starterCode = leak
      expect(() => projectSafeWasmLabTemplate(candidate)).toThrow(LearnInputValidationError)
    }

    // 2. Forbidden disclosure inside seedFixture table cell or file content
    const badFixtureTable = cloneWasmTemplate('wasm-sqlite-group-by-having')
    ;((badFixtureTable.seedFixture as any).tables[0].rows as unknown[][]).push([
      'CS999',
      '{"rubricCriteria":["must mention index"]}',
      10,
    ])
    expect(() => projectSafeWasmLabTemplate(badFixtureTable)).toThrow(LearnInputValidationError)

    const badFixtureFile = cloneWasmTemplate('wasm-python-moving-average')
    badFixtureFile.seedFixture = {
      readOnly: true,
      files: [
        {
          filename: 'notes.txt',
          content: 'The correct choice = Option 2',
        },
      ],
    }
    expect(() => projectSafeWasmLabTemplate(badFixtureFile)).toThrow(LearnInputValidationError)

    // 3. Split-across-field combined concatenation leak (G-03)
    const splitFieldLeak = cloneWasmTemplate('wasm-python-moving-average')
    splitFieldLeak.summary = 'Inspect moving averages to find the correct'
    splitFieldLeak.prompt = 'answer is 21.5 after smoothing the readings.'
    expect(() => projectSafeWasmLabTemplate(splitFieldLeak)).toThrow(LearnInputValidationError)

    // 4. Benign educational prose/comment mentioning filtering criteria or edge weights remains allowed
    const benign = cloneWasmTemplate('wasm-sqlite-group-by-having')
    benign.prompt = 'Filter departments by these criteria: enrolled >= 40 and inspect edge weights: u to v.'
    benign.starterCode = '-- Filter rows by criteria: enrolled >= 40\nSELECT department FROM courses;'
    const projectedBenign = projectSafeWasmLabTemplate(benign)
    expect(projectedBenign.availability).toBe('available')
    expect(projectedBenign.executable).toBe(true)
    expect(validateWasmSandboxStandard20(projectedBenign)).toEqual([])
  })

  test('enforces ADR-0009 provenance tiers, graded: false, awardsMastery: false, and Cache-Control: no-store offline exclusion when rights-dependent', () => {
    // Reject graded: true or awardsMastery: true
    const gradedTemplate = cloneWasmTemplate('wasm-python-moving-average')
    gradedTemplate.graded = true
    expect(() => validateWasmLabTemplateEnvelope(gradedTemplate)).toThrow(LearnInputValidationError)

    const masteryTemplate = cloneWasmTemplate('wasm-python-moving-average')
    masteryTemplate.awardsMastery = true
    expect(() => validateWasmLabTemplateEnvelope(masteryTemplate)).toThrow(LearnInputValidationError)

    // Reject T0/T1 without rightsDependent: true or without sourceDependencies
    const t0NoRights = cloneWasmTemplate('wasm-python-moving-average')
    t0NoRights.provenanceTier = 'T0'
    t0NoRights.provenanceLabel = MICROLAB_T0_PROVENANCE_LABEL
    expect(() => validateWasmLabTemplateEnvelope(t0NoRights)).toThrow(LearnInputValidationError)

    // Self-contained T2 allows offline caching (cacheControl: null)
    const t2Projected = projectSafeWasmLabTemplate(getWasmLabTemplateById('wasm-python-moving-average')!)
    expect(t2Projected.provenanceTier).toBe('T2')
    expect(t2Projected.provenanceLabel).toBe(MICROLAB_T2_PROVENANCE_LABEL)
    expect(t2Projected.rightsDependent).toBe(false)
    expect(t2Projected.cacheControl).toBeNull()
    expect(t2Projected.offlineCacheExcluded).toBe(false)
    expect(t2Projected.offlineCachePolicy).toEqual({
      eligible: true,
      cacheControl: null,
      reason: 'self_contained_t2',
    })

    // Rights-dependent T1 emits Cache-Control: no-store offline exclusion signal
    const t1Template = buildRightsDependentWasmTemplate('T1')
    const t1Projected = projectSafeWasmLabTemplate(t1Template, ['https://unrelated-withdrawn.example.org/x'])
    expect(t1Projected.availability).toBe('available')
    expect(t1Projected.executable).toBe(true)
    expect(t1Projected.provenanceTier).toBe('T1')
    expect(t1Projected.provenanceLabel).toBe(MICROLAB_T1_PROVENANCE_LABEL)
    expect(t1Projected.rightsDependent).toBe(true)
    expect(t1Projected.cacheControl).toBe(WASM_SANDBOX_NO_STORE_CACHE_CONTROL)
    expect(t1Projected.offlineCacheExcluded).toBe(true)
    expect(t1Projected.offlineCachePolicy).toEqual({
      eligible: false,
      cacheControl: 'no-store',
      reason: 'rights_dependent_source',
    })
    expect(t1Projected.sourceDependencies).toHaveLength(2)
    expect(t1Projected.starterCode).toContain('SELECT department')
    expect(t1Projected.seedFixture).not.toBeNull()

    const listed = listSafeWasmLabTemplates()
    expect(listed).toHaveLength(3)
    expect(listed.every(t => t.availability === 'available' && t.executable === true && t.graded === false && t.awardsMastery === false)).toBe(true)
  })

  test('fails closed on canonical rights-withdrawal (case/slash/queryless/reordered-query/port/fragment) with zero starterCode, seedFixture, or attribution leaked', () => {
    const t0Template = buildRightsDependentWasmTemplate('T0')

    const withdrawalVariants = [
      // Uppercase scheme/host + stripped trailing slash
      'HTTPS://OPEN-SQL.EXAMPLE.ORG/chapters/group-by',
      // Queryless tombstone suppresses query-bearing dep `?v=2&lang=en`
      'https://open-sql.example.org/datasets/courses',
      // Reordered query params `?lang=en&v=2`
      'https://open-sql.example.org/datasets/courses?lang=en&v=2',
      // Explicit default port `:443` + fragment
      'https://open-sql.example.org:443/chapters/group-by/#aggregation',
    ]

    for (const withdrawnUrl of withdrawalVariants) {
      const suppressed = projectSafeWasmLabTemplate(t0Template, [withdrawnUrl])

      expect(suppressed.availability).toBe('source_withdrawn_suppressed')
      expect(suppressed.executable).toBe(false)
      expect(suppressed.withdrawnSourceCount).toBe(1)
      expect(suppressed.suppressionNotice).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
      expect(suppressed.summary).toBeNull()
      expect(suppressed.prompt).toBeNull()
      expect(suppressed.starterCode).toBeNull()
      expect(suppressed.seedFixture).toBeNull()
      expect(suppressed.sourceDependencies).toEqual([])
      expect(suppressed.graded).toBe(false)
      expect(suppressed.awardsMastery).toBe(false)
      expect(suppressed.cacheControl).toBe('no-store')
      expect(suppressed.offlineCacheExcluded).toBe(true)
      expect(suppressed.offlineCachePolicy.reason).toBe('source_withdrawn_suppressed')

      const serialized = JSON.stringify(suppressed)
      expect(serialized).not.toContain('open-sql.example.org')
      expect(serialized).not.toContain('Open SQL Textbook Collective')
      expect(serialized).not.toContain('SELECT department')
      expect(serialized).not.toContain('Computer Science')
      expect(assertWasmSandboxStandard20Clean(suppressed)).toBeUndefined()
    }

    // RFC 3986 path/query case sensitivity: withdrawing a different-cased path or query must NOT suppress /chapters/group-by or ?v=2&lang=en
    const caseMismatchedPath = projectSafeWasmLabTemplate(t0Template, ['https://open-sql.example.org/chapters/Group-By'])
    expect(caseMismatchedPath.availability).toBe('available')
    expect(caseMismatchedPath.executable).toBe(true)
    const caseMismatchedQuery = projectSafeWasmLabTemplate(t0Template, ['https://open-sql.example.org/datasets/courses?V=2&lang=en'])
    expect(caseMismatchedQuery.availability).toBe('available')
    expect(caseMismatchedQuery.executable).toBe(true)
  })

  test('Stage 0 regressions: rejects non-ASCII CSP whitespace, port :0, non-loopback cross-port with allowLoopbackDev, backtick/split-field #20 literals, and accepts legal 200x24 tables', () => {
    // 1. Non-ASCII whitespace in CSP headers must fail closed (W3C CSP3 ASCII tokenization)
    const nbspCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src\u00A0'none'`
    const lineSepCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval';\u2028connect-src 'none'`
    const ideographicSpaceCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src\u3000'none'`
    expect(() => validateWasmSandboxCsp(nbspCsp, { target: 'worker' })).toThrow(/printable ASCII/i)
    expect(() => validateWasmSandboxCsp(lineSepCsp, { target: 'worker' })).toThrow(/printable ASCII/i)
    expect(() => validateWasmSandboxCsp(ideographicSpaceCsp, { target: 'worker' })).toThrow(/printable ASCII/i)

    // 2. Legal max-size 200x24 structured table passes verifySandboxMessageEnvelope
    const maxCols = Array.from({ length: WASM_SANDBOX_LIMITS.maxTableColumns }, (_, idx) => `c${idx}`)
    const maxRows = Array.from({ length: WASM_SANDBOX_LIMITS.maxTableRows }, (_, r) =>
      Array.from({ length: WASM_SANDBOX_LIMITS.maxTableColumns }, (_, c) => (r + c) % 9),
    )
    const maxTableEnvelope = buildSafeWasmExecutionResult({
      runId: 'run-max-table-200x24',
      channelToken: 'tok_max_table_verification_0123456789',
      status: 'completed',
      stdout: '',
      stderr: '',
      tables: [{ name: 'grid', columns: maxCols, rows: maxRows }],
      elapsedMs: 120,
    })
    const verifiedMaxTable = verifySandboxMessageEnvelope({
      eventOrigin: 'null',
      sourceMatched: true,
      expectedRunId: 'run-max-table-200x24',
      expectedChannelToken: 'tok_max_table_verification_0123456789',
      payload: maxTableEnvelope,
    })
    expect(verifiedMaxTable.type).toBe('execution_result')
    if (verifiedMaxTable.type === 'execution_result') {
      expect(verifiedMaxTable.tables[0]!.rows).toHaveLength(200)
      expect(verifiedMaxTable.tables[0]!.columns).toHaveLength(24)
    }

    // 3. Invalid port :0 rejected in both production and loopback dev
    expect(() => validateWasmSandboxOrigin('https://budds.app:0', 'appOrigin')).toThrow(/between 1 and 65535/i)
    expect(() => validateWasmSandboxOrigin('http://localhost:0', 'sandboxOrigin', { allowLoopbackDev: true })).toThrow(/between 1 and 65535/i)
    expect(() => validateWasmSandboxOrigin('http://127.0.0.1:0', 'sandboxOrigin', { allowLoopbackDev: true })).toThrow(/between 1 and 65535/i)

    // 4. Same-hostname cross-port HTTPS still rejected even when allowLoopbackDev: true
    expect(() => validateWasmSandboxOrigins({
      appOrigin: 'https://budds.app',
      sandboxOrigin: 'https://budds.app:8443',
      allowLoopbackDev: true,
    })).toThrow(/distinct hostname/i)

    // 5. Backtick template literals and split-across-field structured literals rejected by #20 guard
    const backtickViolations = validateWasmSandboxStandard20({
      starterCode: 'const cfg = { criteria: `must mention eigenvalues` }',
    })
    expect(backtickViolations.length).toBeGreaterThan(0)
    const splitFieldViolations = validateWasmSandboxStandard20({
      summary: 'Review these criteria',
      prompt: ': ["must cite natural frequencies"]',
    })
    expect(splitFieldViolations.length).toBeGreaterThan(0)
  })
})
