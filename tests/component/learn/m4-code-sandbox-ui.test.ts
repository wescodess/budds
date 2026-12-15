import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  WASM_SANDBOX_REFERENCE_TEMPLATES,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  buildSafeWasmExecutionResult,
  projectSafeWasmLabTemplate,
  validateWasmLabTemplateEnvelope,
  type WasmLabTemplateEnvelope,
} from '~~/shared/learn-m4-wasm-sandbox'
import { LearnInputValidationError } from '~~/shared/learn-v2-errors'
import CodeSandboxQuietVoidSheet from '~/components/learn-v2/microlabs/CodeSandboxQuietVoidSheet.vue'
import {
  CodeSandboxQuietVoidSheetEntry,
  LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
} from '~/lib/learn-m4-code-sandbox-entry'
import {
  CODE_SANDBOX_NEUTRAL_HEADING,
  CODE_SANDBOX_UNGRADED_LABEL,
  computeCodeSandboxTemplateFingerprint,
  evaluateCodeSandboxTemplateGate,
} from '~/utils/learn-m4-code-sandbox-ui'
import {
  createWasmSandboxAbortError,
  createWasmSandboxDriverRegistry,
  type WasmSandboxRuntimeDriver,
} from '~/utils/learn-m4-wasm-drivers'
import {
  createInProcessWasmSandboxTransportFactory,
  createWasmSandboxHost,
  type WasmSandboxHost,
  type WasmSandboxHostOptions,
} from '~/utils/learn-m4-wasm-host'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const TEST_APP_ORIGIN = 'https://app.budds.app'
const TEST_SANDBOX_ORIGIN = 'https://sandbox.budds.app'

const activeWrappers: Array<{ unmount: () => void }> = []

afterEach(() => {
  while (activeWrappers.length > 0) {
    activeWrappers.pop()?.unmount()
  }
})

function cloneReferenceTemplate(labId: string): Record<string, unknown> {
  const found = WASM_SANDBOX_REFERENCE_TEMPLATES.find(tpl => tpl.labId === labId)
  if (!found) {
    throw new Error(`Missing WASM reference template: ${labId}`)
  }
  return structuredClone(found) as unknown as Record<string, unknown>
}

function buildRightsDependentTemplate(
  labId = 'wasm-sqlite-group-by-having',
  tier: 'T0' | 'T1' = 'T1',
): WasmLabTemplateEnvelope {
  const base = cloneReferenceTemplate(labId)
  base.provenanceTier = tier
  base.provenanceLabel = tier === 'T0' ? MICROLAB_T0_PROVENANCE_LABEL : MICROLAB_T1_PROVENANCE_LABEL
  base.rightsDependent = true
  base.sourceDependencies = [
    {
      canonicalUrl: 'https://open-sql.example.org/datasets/courses/?v=1&lang=en',
      license: 'CC-BY-4.0',
      attribution: 'Open SQL Curriculum Collective, Courses Table Dataset, CC-BY-4.0.',
    },
    {
      canonicalUrl: 'https://open-sql.example.org/chapters/group-by-having/',
      license: 'CC0-1.0',
      attribution: 'Open Relational Practice Guide, GROUP BY & HAVING, CC0-1.0.',
    },
  ]
  return validateWasmLabTemplateEnvelope(base)
}

function createTestHostOptions(overrides: Partial<WasmSandboxHostOptions> = {}): WasmSandboxHostOptions {
  return {
    appOrigin: TEST_APP_ORIGIN,
    sandboxOrigin: TEST_SANDBOX_ORIGIN,
    transportFactory: createInProcessWasmSandboxTransportFactory(),
    ...overrides,
  }
}

const DEFAULT_WAIT_OPTIONS = {
  timeout: 2_000,
  interval: 5,
} as const

async function waitForAssertion(
  assertion: () => void,
  timeout = DEFAULT_WAIT_OPTIONS.timeout,
): Promise<void> {
  await vi.waitFor(async () => {
    await nextTick()
    assertion()
  }, { timeout, interval: DEFAULT_WAIT_OPTIONS.interval })
  await nextTick()
}

async function waitForLifecycle(
  wrapper: ReturnType<typeof mountSandbox>,
  expected: string,
  timeout = DEFAULT_WAIT_OPTIONS.timeout,
): Promise<void> {
  await waitForAssertion(() => {
    expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe(expected)
  }, timeout)
}

async function flushPendingMicrotasks(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

function mountSandbox(
  overrides: Partial<{
    enabled: boolean
    checkingAccess: boolean
    showBackAction: boolean
    template: unknown
    withdrawnCanonicalUrls: ReadonlySet<string> | ReadonlyArray<string> | null
    subjectTitle: string | null
    hostOptions: WasmSandboxHostOptions
    createHost: (options: WasmSandboxHostOptions) => WasmSandboxHost
    attachTo: HTMLElement
  }> = {},
) {
  const wrapper = mount(CodeSandboxQuietVoidSheet, {
    attachTo: overrides.attachTo,
    props: {
      enabled: overrides.enabled ?? true,
      checkingAccess: overrides.checkingAccess ?? false,
      showBackAction: overrides.showBackAction ?? true,
      template: overrides.template !== undefined
        ? overrides.template
        : cloneReferenceTemplate('wasm-python-moving-average'),
      withdrawnCanonicalUrls: overrides.withdrawnCanonicalUrls ?? null,
      subjectTitle: overrides.subjectTitle ?? 'Python, SQL & JS Practice',
      hostOptions: overrides.hostOptions ?? createTestHostOptions(),
      createHost: overrides.createHost,
    },
  })
  activeWrappers.push(wrapper)
  return wrapper
}

describe('M4-04C Credential-Free Code Sandbox UI on Quiet Void Sheet', () => {
  describe('Default-off entry seam & static design/guardrail invariants (G-07 / G-08)', () => {
    it('exports a default-off literal false tree-shaking seam with null entry component', () => {
      expect(LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED).toBe(false)
      expect(CodeSandboxQuietVoidSheetEntry).toBeNull()
    })

    it('renders nothing when enabled is false and wipes hydrated state synchronously on true -> false', async () => {
      const sqlTemplate = cloneReferenceTemplate('wasm-sqlite-group-by-having')
      const offWrapper = mountSandbox({ enabled: false, template: sqlTemplate })
      expect(offWrapper.find('[data-testid="code-sandbox-quiet-void-sheet"]').exists()).toBe(false)
      expect(offWrapper.findAll('button, textarea, table, pre')).toHaveLength(0)
      expect(offWrapper.text()).toBe('')

      const wrapper = mountSandbox({ enabled: true, template: sqlTemplate })
      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('ready')
      expect(wrapper.vm.controller.code.value).toContain('SELECT department')
      expect(wrapper.vm.controller.seedFixture.value?.tables?.[0]?.name).toBe('courses')
      expect(wrapper.vm.controller.templateFingerprint.value).toMatch(/^csfp_[0-9a-f]{32}$/)

      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')
      expect(wrapper.vm.controller.lifecycle.value).toBe('completed')
      expect(wrapper.vm.controller.tables.value).toHaveLength(1)

      const epochBefore = wrapper.vm.controller.controllerEpoch.value
      await wrapper.setProps({ enabled: false })

      expect(wrapper.find('[data-testid="code-sandbox-quiet-void-sheet"]').exists()).toBe(false)
      expect(wrapper.vm.controller.lifecycle.value).toBe('disabled')
      expect(wrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(epochBefore)
      expect(wrapper.vm.controller.code.value).toBe('')
      expect(wrapper.vm.controller.seedFixture.value).toBeNull()
      expect(wrapper.vm.controller.stdout.value).toBe('')
      expect(wrapper.vm.controller.tables.value).toEqual([])
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
    })

    it('enforces zero optional boolean props, zero 100vh/100dvh, zero role=tablist, zero raw hex, zero <style>, and zero Math.random', () => {
      const componentsDir = resolve(REPO_ROOT, 'app/components/learn-v2/microlabs')
      const sandboxVueFiles = readdirSync(componentsDir)
        .filter(name => name.startsWith('CodeSandbox') && name.endsWith('.vue'))
        .sort()
        .map(name => resolve(componentsDir, name))
      expect(sandboxVueFiles).toHaveLength(3)

      for (const filePath of sandboxVueFiles) {
        const source = readFileSync(filePath, 'utf8')
        expect(source, filePath).not.toMatch(/\?\s*:\s*boolean\b/u)
        expect(source, filePath).not.toMatch(/100d?vh|min-h-screen|h-screen/u)
        expect(source, filePath).not.toMatch(/role=["']tablist["']/u)
        expect(source, filePath).not.toMatch(/<style\b/iu)
        expect(source, filePath).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/iu)
      }

      const logicFiles = [
        resolve(REPO_ROOT, 'app/utils/learn-m4-code-sandbox-ui.ts'),
        resolve(REPO_ROOT, 'app/lib/learn-m4-code-sandbox-entry.ts'),
      ]
      for (const filePath of logicFiles) {
        const source = readFileSync(filePath, 'utf8')
        const codeOnly = source
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/^\s*\/\/.*$/gmu, '')
        expect(codeOnly, filePath).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
      }
    })
  })

  describe('All 3 local WASM runtimes end-to-end (Python Pyodide, SQLite WASM, JavaScript)', () => {
    it('executes Python (Pyodide), supports Cmd/Ctrl+Enter shortcut, updates metrics, toggles accessible transcript, and resets starter code', async () => {
      const wrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-python-moving-average'),
        subjectTitle: 'Python Numerical Practice',
      })

      expect(wrapper.get('[data-testid="code-sandbox-ungraded-pill"]').text()).toBe(CODE_SANDBOX_UNGRADED_LABEL)
      expect(wrapper.get('[data-testid="code-sandbox-provenance-pill"]').text()).toContain('T2')
      expect(wrapper.get('[data-testid="code-sandbox-runtime-pill"]').text()).toBe('Python (Pyodide)')
      expect(wrapper.get('[data-testid="code-sandbox-byte-counter"]').text()).toContain('4 lines')
      expect(wrapper.get('[data-testid="code-sandbox-byte-counter"]').text()).toContain('32,768 bytes')

      // Run starter Python snippet
      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')

      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Smoothed: [19.5, 21.5, 21.83, 22.17]')
      expect(wrapper.get('[data-testid="code-sandbox-elapsed-ms"]').text()).toMatch(/\d+\s+ms/u)

      // Edit code and trigger Cmd/Ctrl + Enter keyboard shortcut
      const editor = wrapper.get('[data-testid="code-sandbox-editor"]')
      await editor.setValue('readings = [10.0, 21.0, 30.0]\nwindow = 2\nprint("Avg:", [15.5, 25.5])')
      await editor.trigger('keydown', { key: 'Enter', metaKey: true })
      await waitForAssertion(() => {
        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
        expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Avg: [15.5, 25.5]')
      })
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Avg: [15.5, 25.5]')

      // Toggle inline Accessible text & output transcript in frame header
      const transcriptToggle = wrapper.get('[data-testid="code-sandbox-transcript-toggle"]')
      expect(transcriptToggle.attributes('aria-expanded')).toBe('false')
      await transcriptToggle.trigger('click')
      expect(transcriptToggle.attributes('aria-expanded')).toBe('true')
      const transcriptPanel = wrapper.get('[data-testid="code-sandbox-transcript-panel"]')
      expect(transcriptPanel.attributes('aria-live')).toBe('polite')
      expect(transcriptPanel.text()).toContain('Python (Pyodide WASM)')
      expect(transcriptPanel.text()).toContain('Avg: [15.5, 25.5]')

      // Reset starter code restores original code and clears console output
      await wrapper.get('[data-testid="code-sandbox-reset-button"]').trigger('click')
      expect((editor.element as HTMLTextAreaElement).value).toContain('readings = [18.0, 21.5')
      expect(wrapper.find('[data-testid="code-sandbox-stdout"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="code-sandbox-live-region"]').text()).toContain('Starter code restored')
    })

    it('renders SQLite (WASM) read-only seed fixture summary and structured semantic result tables', async () => {
      const wrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-sqlite-group-by-having'),
        subjectTitle: 'Relational SQL Practice',
      })

      expect(wrapper.get('[data-testid="code-sandbox-runtime-pill"]').text()).toBe('SQLite (WASM)')
      const seedFixture = wrapper.get('[data-testid="code-sandbox-seed-fixture"]')
      expect(seedFixture.text()).toContain('Read-only seed data · table courses (4 rows)')
      const seedHeaders = wrapper.findAll('[data-testid="code-sandbox-seed-table"] thead th')
      expect(seedHeaders.map(th => th.text())).toEqual(['course_id', 'department', 'enrolled'])
      for (const th of seedHeaders) {
        expect(th.attributes('scope')).toBe('col')
      }

      // Execute SQLite query
      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')

      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      const resultTable = wrapper.get('[data-testid="code-sandbox-result-table"]')
      const resultHeaders = resultTable.findAll('thead th')
      expect(resultHeaders.map(th => th.text())).toEqual(['department', 'course_count', 'total_enrolled'])
      for (const th of resultHeaders) {
        expect(th.attributes('scope')).toBe('col')
      }
      const resultRows = resultTable.findAll('tbody tr')
      expect(resultRows).toHaveLength(1)
      expect(resultRows[0]!.text()).toContain('Computer Science')
      expect(resultRows[0]!.text()).toContain('77')

      // Lower HAVING threshold to >= 20 -> returns 2 departments
      await wrapper.get('[data-testid="code-sandbox-editor"]').setValue([
        'SELECT department, COUNT(*) AS course_count, SUM(enrolled) AS total_enrolled',
        'FROM courses',
        'GROUP BY department',
        'HAVING SUM(enrolled) >= 20',
        'ORDER BY total_enrolled DESC;',
      ].join('\n'))
      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForAssertion(() => {
        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
        expect(wrapper.get('[data-testid="code-sandbox-result-table"]').findAll('tbody tr')).toHaveLength(2)
      })

      const updatedRows = wrapper.get('[data-testid="code-sandbox-result-table"]').findAll('tbody tr')
      expect(updatedRows).toHaveLength(2)
      expect(updatedRows[0]!.text()).toContain('Computer Science')
      expect(updatedRows[1]!.text()).toContain('Mathematics')
    })

    it('executes JavaScript runtime and enforces maxCodeInputBytes pre-flight limit in the editor', async () => {
      const jsTemplate = cloneReferenceTemplate('wasm-js-recursion-trace')
      jsTemplate.resourceLimits = {
        maxCodeInputBytes: 320,
        timeoutMs: 4_000,
        memoryLimitBytes: 64 * 1024 * 1024,
        maxOutputBytes: 16_384,
        maxTableRows: 200,
        maxTableColumns: 24,
        maxTableCellChars: 256,
        workerLifetime: 'single_run',
        maxFaultsBeforeRecycle: 1,
      }
      const wrapper = mountSandbox({
        template: jsTemplate,
        subjectTitle: 'Recursion Practice',
      })

      expect(wrapper.get('[data-testid="code-sandbox-runtime-pill"]').text()).toBe('JavaScript')

      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Result: 24')

      // Exceed 320-byte code limit -> disables Run and renders accessible alert
      const oversizedCode = `console.log("${'x'.repeat(350)}");`
      await wrapper.get('[data-testid="code-sandbox-editor"]').setValue(oversizedCode)
      expect(wrapper.get('[data-testid="code-sandbox-byte-limit-alert"]').text()).toContain('320-byte')
      expect(wrapper.get('[data-testid="code-sandbox-editor"]').attributes('aria-invalid')).toBe('true')
      expect(wrapper.get('[data-testid="code-sandbox-run-button"]').attributes('disabled')).toBeDefined()
    })
  })

  describe('Pending Access (checkingAccess) & Cancel -> AbortError Recovery (G-06 / G-08)', () => {
    it('strictly disables Run and all action buttons while checkingAccess is true and unlocks cleanly on confirmation', async () => {
      const wrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-python-moving-average'),
        checkingAccess: true,
        showBackAction: true,
      })

      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('pending_access')
      expect(wrapper.get('[data-testid="code-sandbox-pending-access-banner"]').text()).toContain('Confirming workspace access')

      const runBtn = wrapper.get('[data-testid="code-sandbox-run-button"]')
      expect(runBtn.attributes('disabled')).toBeDefined()
      for (const btn of wrapper.findAll('button')) {
        expect(btn.attributes('disabled')).toBeDefined()
      }
      expect(wrapper.get('[data-testid="code-sandbox-editor"]').attributes('readonly')).toBeDefined()

      // Cmd/Ctrl+Enter cannot execute while checkingAccess is true
      await wrapper.get('[data-testid="code-sandbox-editor"]').trigger('keydown', { key: 'Enter', ctrlKey: true })
      await flushPendingMicrotasks()
      expect(wrapper.find('[data-testid="code-sandbox-stdout"]').exists()).toBe(false)
      expect(wrapper.vm.controller.getHostDiagnostics()).toBeNull()

      // Confirm access -> unlocks Run and executes end-to-end
      await wrapper.setProps({ checkingAccess: false })
      expect(wrapper.find('[data-testid="code-sandbox-pending-access-banner"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="code-sandbox-run-button"]').attributes('disabled')).toBeUndefined()

      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Smoothed: [19.5, 21.5, 21.83, 22.17]')
    })

    it('transitions Run -> running -> Cancel -> AbortError recovery cleanly and allows immediate re-run', async () => {
      let driverCalls = 0
      let abortedFirstRun = false
      let markRunStarted: (() => void) | null = null
      const runStarted = new Promise<void>((resolve) => {
        markRunStarted = resolve
      })

      const slowThenFastDriver: WasmSandboxRuntimeDriver = {
        runtime: 'python_pyodide',
        displayName: 'Controllable Python Driver',
        supportsStructuredTables: false,
        execute(request) {
          driverCalls += 1
          if (driverCalls === 1) {
            markRunStarted?.()
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                resolve({
                  status: 'completed',
                  stdout: 'STALE_CANCELLED_OUTPUT\n',
                  stderr: '',
                  tables: [],
                  elapsedMs: 250,
                })
              }, 2_000)
              request.signal.addEventListener('abort', () => {
                clearTimeout(timer)
                abortedFirstRun = true
                reject(createWasmSandboxAbortError('Cancelled by learner'))
              }, { once: true })
            })
          }
          return Promise.resolve({
            status: 'completed',
            stdout: 'Recovered run succeeded\n',
            stderr: '',
            tables: [],
            elapsedMs: 9,
          })
        },
      }

      const wrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-python-moving-average'),
        hostOptions: createTestHostOptions({
          transportFactory: createInProcessWasmSandboxTransportFactory(
            createWasmSandboxDriverRegistry([slowThenFastDriver]),
          ),
        }),
      })

      // Start slow execution
      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await runStarted
      await nextTick()

      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('running')
      expect(wrapper.get('[data-testid="code-sandbox-run-button"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="code-sandbox-cancel-button"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="code-sandbox-running-banner"]').exists()).toBe(true)

      // Click Cancel -> aborts worker cleanly with AbortError recovery
      await wrapper.get('[data-testid="code-sandbox-cancel-button"]').trigger('click')
      await waitForAssertion(() => {
        expect(abortedFirstRun).toBe(true)
        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('terminated')
      })

      expect(abortedFirstRun).toBe(true)
      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('terminated')
      expect(wrapper.find('[data-testid="code-sandbox-cancel-button"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="code-sandbox-run-button"]').attributes('disabled')).toBeUndefined()
      expect(wrapper.get('[data-testid="code-sandbox-empty-output"]').text()).toContain('Execution cancelled')
      expect(wrapper.text()).not.toContain('STALE_CANCELLED_OUTPUT')

      // Immediately re-run -> completes cleanly
      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')
      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Recovered run succeeded')
    })
  })

  describe('Structured output console, truncation banner & recoverable fault banners (G-06)', () => {
    it('renders stdout, stderr, structured tables, elapsedMs, and explicit truncation banner when result.truncated is true', async () => {
      const truncatingDriver: WasmSandboxRuntimeDriver = {
        runtime: 'sqlite_wasm',
        displayName: 'Truncating SQLite Driver',
        supportsStructuredTables: true,
        async execute() {
          return {
            status: 'completed',
            stdout: 'A'.repeat(240),
            stderr: 'Warning: limited preview',
            tables: [
              {
                name: 'department_totals',
                columns: ['department', 'total'],
                rows: [['Computer Science', 77], ['Mathematics', 28]],
              },
            ],
            elapsedMs: 17,
          }
        },
      }

      const wrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-sqlite-group-by-having'),
        hostOptions: createTestHostOptions({
          resourceLimits: { maxOutputBytes: 120 },
          transportFactory: createInProcessWasmSandboxTransportFactory(
            createWasmSandboxDriverRegistry([truncatingDriver]),
          ),
        }),
      })

      await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(wrapper, 'completed')

      expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      expect(wrapper.get('[data-testid="code-sandbox-truncation-banner"]').text()).toContain('Output truncated at 120 bytes')
      expect(wrapper.get('[data-testid="code-sandbox-stdout"]').text()).toBe('A'.repeat(120))
      expect(wrapper.get('[data-testid="code-sandbox-result-table"]').text()).toContain('department_totals')
      expect(wrapper.get('[data-testid="code-sandbox-elapsed-ms"]').text()).toBe('17 ms')

      // Also verify non-truncated stdout + stderr together
      const stderrDriver: WasmSandboxRuntimeDriver = {
        runtime: 'python_pyodide',
        displayName: 'Stdout+Stderr Driver',
        supportsStructuredTables: false,
        async execute() {
          return {
            status: 'completed',
            stdout: 'line 1 ok\n',
            stderr: 'DeprecationWarning: sample note\n',
            tables: [],
            elapsedMs: 14,
          }
        },
      }
      const w2 = mountSandbox({
        template: cloneReferenceTemplate('wasm-python-moving-average'),
        hostOptions: createTestHostOptions({
          transportFactory: createInProcessWasmSandboxTransportFactory(
            createWasmSandboxDriverRegistry([stderrDriver]),
          ),
        }),
      })
      await w2.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(w2, 'completed')
      expect(w2.find('[data-testid="code-sandbox-truncation-banner"]').exists()).toBe(false)
      expect(w2.get('[data-testid="code-sandbox-stdout"]').text()).toContain('line 1 ok')
      expect(w2.get('[data-testid="code-sandbox-stderr"]').text()).toContain('DeprecationWarning: sample note')
    })

    it('renders recoverable fault banners for timeout, worker_crashed (sanitizing secrets/stacks), protocol_violation, and envelope_too_large with Reset & retry recovery', async () => {
      // 1. Timeout fault -> recovers cleanly on Reset & retry
      let timeoutAttempts = 0
      const timeoutThenRecoverDriver: WasmSandboxRuntimeDriver = {
        runtime: 'python_pyodide',
        displayName: 'Timeout Driver',
        supportsStructuredTables: false,
        execute(request) {
          timeoutAttempts += 1
          if (timeoutAttempts === 1) {
            return new Promise((_resolve, reject) => {
              request.signal.addEventListener('abort', () => {
                reject(createWasmSandboxAbortError('timeout'))
              }, { once: true })
            })
          }
          return Promise.resolve({
            status: 'completed',
            stdout: 'Clean retry after timeout\n',
            stderr: '',
            tables: [],
            elapsedMs: 8,
          })
        },
      }

      const timeoutWrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-python-moving-average'),
        hostOptions: createTestHostOptions({
          resourceLimits: { timeoutMs: 120 },
          transportFactory: createInProcessWasmSandboxTransportFactory(
            createWasmSandboxDriverRegistry([timeoutThenRecoverDriver]),
          ),
        }),
      })
      await timeoutWrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForLifecycle(timeoutWrapper, 'fault')

      expect(timeoutWrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('fault')
      expect(timeoutWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('timeout')
      expect(timeoutWrapper.get('[data-testid="code-sandbox-fault-banner"]').text()).toContain('120 ms')

      await timeoutWrapper.get('[data-testid="code-sandbox-recover-button"]').trigger('click')
      await waitForLifecycle(timeoutWrapper, 'completed')
      expect(timeoutWrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      expect(timeoutWrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Clean retry after timeout')

      // 2. worker_crashed with raw secret & stack trace -> sanitized, zero leak, zero duplicate stderr box
      let faultRuns = 0
      const baseHost = createWasmSandboxHost(createTestHostOptions())
      const crashingHost: WasmSandboxHost = {
        ...baseHost,
        async execute(input) {
          faultRuns += 1
          if (faultRuns === 1) {
            return {
              kind: 'fault',
              workerId: 1,
              workerRecycled: true,
              fault: {
                contractVersion: 'learn-v2.m4-wasm-sandbox.v1',
                direction: 'sandbox_to_host',
                type: 'execution_fault',
                runId: 'run_fault_test_0001',
                channelToken: 'tok_fault_channel_0123456789abcdef',
                faultCode: 'worker_crashed',
                message: 'Crash Bearer sk-secret-998877 at runWorker (/Users/dev/internal.ts:42:9)',
                workerRecycled: true,
                awardsMastery: false,
                graded: false,
                provenanceTier: 'T2',
              },
            }
          }
          if (faultRuns === 2) {
            return {
              kind: 'fault',
              workerId: 2,
              workerRecycled: true,
              fault: {
                contractVersion: 'learn-v2.m4-wasm-sandbox.v1',
                direction: 'sandbox_to_host',
                type: 'execution_fault',
                runId: 'run_fault_test_0002',
                channelToken: 'tok_fault_channel_0123456789abcdef',
                faultCode: 'protocol_violation',
                message: 'Rejected unexpected envelope key',
                workerRecycled: true,
                awardsMastery: false,
                graded: false,
                provenanceTier: 'T2',
              },
            }
          }
          if (faultRuns === 3) {
            throw new LearnInputValidationError('Outbound execute_code serialized envelope (70000 bytes) exceeds maxEnvelopeBytes (65536 bytes)')
          }
          return {
            kind: 'result',
            workerId: 4,
            workerRecycled: true,
            result: buildSafeWasmExecutionResult({
              runId: 'run_fault_test_0004',
              channelToken: 'tok_fault_channel_0123456789abcdef',
              status: 'completed',
              stdout: `Recovered ${input.runtime}\n`,
              stderr: '',
              elapsedMs: 5,
            }),
          }
        },
      }

      const faultWrapper = mountSandbox({
        template: cloneReferenceTemplate('wasm-js-recursion-trace'),
        createHost: () => crashingHost,
      })

      // worker_crashed
      await faultWrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
      await waitForAssertion(() => {
        expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('worker_crashed')
      })
      expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('worker_crashed')
      expect(faultWrapper.text()).not.toContain('sk-secret-998877')
      expect(faultWrapper.text()).not.toContain('/Users/dev/internal.ts')
      expect(faultWrapper.find('[data-testid="code-sandbox-stderr"]').exists()).toBe(false)

      // protocol_violation
      await faultWrapper.get('[data-testid="code-sandbox-recover-button"]').trigger('click')
      await waitForAssertion(() => {
        expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('protocol_violation')
      })
      expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('protocol_violation')

      // envelope_too_large
      await faultWrapper.get('[data-testid="code-sandbox-recover-button"]').trigger('click')
      await waitForAssertion(() => {
        expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('envelope_too_large')
      })
      expect(faultWrapper.get('[data-testid="code-sandbox-fault-banner"]').attributes('data-fault-code')).toBe('envelope_too_large')
      expect(faultWrapper.text()).toContain('payload size limit exceeded')

      // Clean recovery
      await faultWrapper.get('[data-testid="code-sandbox-recover-button"]').trigger('click')
      await waitForLifecycle(faultWrapper, 'completed')
      expect(faultWrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('completed')
      expect(faultWrapper.get('[data-testid="code-sandbox-stdout"]').text()).toContain('Recovered js_sandbox')
    })
  })

  describe('Canonical Rights-Withdrawal Suppression (idle & mid-run), Opaque Fingerprint & Focus Retention (G-01 / G-08)', () => {
    it('wipes ALL source-derived title, prompt, code, seedFixture, stdout, tables, and transcript synchronously on idle withdrawal and retains focus', async () => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      try {
        const rightsTemplate = buildRightsDependentTemplate('wasm-sqlite-group-by-having', 'T1')
        const fp = computeCodeSandboxTemplateFingerprint(rightsTemplate)
        expect(fp).toMatch(/^csfp_[0-9a-f]{32}$/)
        expect(fp).not.toContain('SELECT department')
        expect(fp).not.toContain('open-sql.example.org')

        const wrapper = mountSandbox({
          attachTo: container,
          template: rightsTemplate,
          subjectTitle: 'Custom SQL Curriculum Track',
          withdrawnCanonicalUrls: [],
        })

        // Run query & open transcript so stdout, tables, transcript, and liveAnnouncement are all populated
        await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
        await waitForLifecycle(wrapper, 'completed')
        await wrapper.get('[data-testid="code-sandbox-transcript-toggle"]').trigger('click')
        expect(wrapper.get('[data-testid="code-sandbox-result-table"]').text()).toContain('Computer Science')
        expect(wrapper.get('[data-testid="code-sandbox-live-region"]').text().length).toBeGreaterThan(0)

        // Focus editor before withdrawal
        const editorEl = wrapper.get('[data-testid="code-sandbox-editor"]').element as HTMLTextAreaElement
        editorEl.focus()
        expect(document.activeElement).toBe(editorEl)

        const epochBefore = wrapper.vm.controller.controllerEpoch.value

        // Trigger canonical rights withdrawal with normalized case & queryless path
        await wrapper.setProps({
          withdrawnCanonicalUrls: ['HTTPS://OPEN-SQL.EXAMPLE.ORG/datasets/courses'],
        })
        await nextTick()

        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('suppressed')
        expect(wrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(epochBefore)
        expect(wrapper.get('[data-testid="code-sandbox-suppression-notice"]').text()).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
        expect(wrapper.get('[data-testid="code-sandbox-title"]').text()).toBe(CODE_SANDBOX_NEUTRAL_HEADING)

        // liveAnnouncement MUST be cleared synchronously
        expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
        expect(wrapper.get('[data-testid="code-sandbox-live-region"]').text()).toBe('')

        // ZERO interactive controls & ZERO source-derived title, prompt, code, seedFixture, output, or attribution in DOM
        expect(wrapper.findAll('button, input, select, textarea, a, details, table, pre')).toHaveLength(0)
        const renderedHtml = wrapper.html()
        const forbiddenFragments = [
          rightsTemplate.title,
          rightsTemplate.prompt,
          rightsTemplate.summary,
          'SELECT department',
          'CS101',
          'Computer Science',
          'Open SQL Curriculum Collective',
          'open-sql.example.org',
          'Custom SQL Curriculum Track',
        ]
        for (const fragment of forbiddenFragments) {
          expect(renderedHtml, `DOM leaked "${fragment}"`).not.toContain(fragment)
        }

        // Gate result must never retain the raw withdrawn template in reactive state or watcher caches
        const liveSuppressedGate = evaluateCodeSandboxTemplateGate(
          rightsTemplate,
          [rightsTemplate.sourceDependencies[0]!.canonicalUrl],
          'Custom SQL Curriculum Track',
        )
        expect(liveSuppressedGate.status).toBe('suppressed')
        expect(liveSuppressedGate.sandboxTemplate).toBeNull()
        expect(liveSuppressedGate.projection).toBeNull()
        expect(liveSuppressedGate.opaqueFingerprint).toBe('')
        expect(wrapper.vm.controller.sandboxStatus.value).toBe('suppressed')

        // Exposed controller holds ZERO raw JSON / withdrawn data
        expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
        const exposedJson = JSON.stringify({
          fp: wrapper.vm.controller.templateFingerprint.value,
          proj: wrapper.vm.controller.projectedTemplate.value,
          code: wrapper.vm.controller.code.value,
          seed: wrapper.vm.controller.seedFixture.value,
          stdout: wrapper.vm.controller.stdout.value,
          stderr: wrapper.vm.controller.stderr.value,
          tables: wrapper.vm.controller.tables.value,
          announcement: wrapper.vm.controller.liveAnnouncement.value,
          subject: wrapper.vm.controller.safeSubjectTitle.value,
        })
        for (const fragment of forbiddenFragments) {
          expect(exposedJson, `Exposed controller leaked "${fragment}"`).not.toContain(fragment)
        }

        // Keyboard focus retained cleanly inside suppression panel (never dropped to document.body)
        const suppressedPanel = wrapper.get('[data-testid="code-sandbox-suppressed-panel"]').element
        expect(document.activeElement).not.toBe(document.body)
        expect(suppressedPanel.contains(document.activeElement)).toBe(true)
      }
      finally {
        container.remove()
      }
    })

    it('aborts an actively running worker mid-execution, clears liveAnnouncement synchronously, and moves focus cleanly on running -> suppressed', async () => {
      const container = document.createElement('div')
      document.body.appendChild(container)
      try {
        let guestAborted = false
        let markStarted: (() => void) | null = null
        const started = new Promise<void>((resolve) => {
          markStarted = resolve
        })

        const slowSqlDriver: WasmSandboxRuntimeDriver = {
          runtime: 'sqlite_wasm',
          displayName: 'Slow SQLite Driver',
          supportsStructuredTables: true,
          execute(request) {
            markStarted?.()
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                resolve({
                  status: 'completed',
                  stdout: 'LATE_WITHDRAWN_OUTPUT',
                  stderr: '',
                  tables: [],
                  elapsedMs: 300,
                })
              }, 2_000)
              request.signal.addEventListener('abort', () => {
                clearTimeout(timer)
                guestAborted = true
                reject(createWasmSandboxAbortError('Source withdrawn mid-run'))
              }, { once: true })
            })
          },
        }

        const rightsTemplate = buildRightsDependentTemplate('wasm-sqlite-group-by-having', 'T0')
        const wrapper = mountSandbox({
          attachTo: container,
          template: rightsTemplate,
          withdrawnCanonicalUrls: [],
          hostOptions: createTestHostOptions({
            transportFactory: createInProcessWasmSandboxTransportFactory(
              createWasmSandboxDriverRegistry([slowSqlDriver]),
            ),
          }),
        })

        const runBtn = wrapper.get('[data-testid="code-sandbox-run-button"]').element as HTMLButtonElement
        runBtn.focus()
        await wrapper.get('[data-testid="code-sandbox-run-button"]').trigger('click')
        await started
        await nextTick()

        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('running')
        // Focus moved from disabled Run button to active Cancel button
        const cancelBtn = wrapper.get('[data-testid="code-sandbox-cancel-button"]').element as HTMLButtonElement
        expect(document.activeElement).toBe(cancelBtn)

        // Withdraw source mid-run
        await wrapper.setProps({
          withdrawnCanonicalUrls: ['https://open-sql.example.org/chapters/group-by-having'],
        })
        await waitForAssertion(() => {
          expect(guestAborted).toBe(true)
          expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('suppressed')
          const suppressedPanel = wrapper.get('[data-testid="code-sandbox-suppressed-panel"]').element
          expect(suppressedPanel.contains(document.activeElement)).toBe(true)
        })

        expect(guestAborted).toBe(true)
        expect(wrapper.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('suppressed')
        expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
        expect(wrapper.html()).not.toContain('LATE_WITHDRAWN_OUTPUT')
        expect(wrapper.html()).not.toContain(rightsTemplate.title)
        expect(wrapper.html()).not.toContain('SELECT department')

        // Focus retained cleanly inside suppression panel
        const suppressedPanel = wrapper.get('[data-testid="code-sandbox-suppressed-panel"]').element
        expect(document.activeElement).not.toBe(document.body)
        expect(suppressedPanel.contains(document.activeElement)).toBe(true)
      }
      finally {
        container.remove()
      }
    })

    it('fails closed on a pre-projected suppressed DTO even if stale fields are attached', () => {
      const rightsTemplate = buildRightsDependentTemplate('wasm-sqlite-group-by-having', 'T0')
      const suppressedDto = projectSafeWasmLabTemplate(rightsTemplate, [
        'https://open-sql.example.org/datasets/courses',
      ])
      const polluted = {
        ...suppressedDto,
        starterCode: 'SELECT * FROM leaked_table;',
        prompt: 'Leaked stale prompt text',
      }
      const gate = evaluateCodeSandboxTemplateGate(polluted, null, 'SQL Practice')
      expect(gate.status).toBe('suppressed')
      expect(gate.projection).toBeNull()
      expect(gate.sandboxTemplate).toBeNull()
      expect(gate.opaqueFingerprint).toBe('')
      expect(gate.suppressionNotice).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
    })
  })

  describe('Learn Standard #20 Combined Heading Boundary BEFORE Suppression (G-03)', () => {
    it('rejects split #20 disclosure across subjectTitle -> title -> prompt BEFORE withdrawal suppression with zero leaked text', async () => {
      // 1. Split across subjectTitle -> title (even when backing source is withdrawn!)
      const splitSubjectTitle = buildRightsDependentTemplate('wasm-sqlite-group-by-having', 'T1')
      splitSubjectTitle.title = 'is B for this exercise'
      const w1 = mountSandbox({
        template: splitSubjectTitle,
        subjectTitle: 'The correct answer',
        withdrawnCanonicalUrls: [],
      })
      expect(w1.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w1.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w1.text()).not.toContain('The correct answer')
      expect(w1.text()).not.toContain('is B for this exercise')
      expect(w1.vm.controller.code.value).toBe('')
      expect(w1.vm.controller.templateFingerprint.value).toBe('')

      // Withdrawing the backing source MUST keep it disclosure_rejected (never flip to suppressed!)
      await w1.setProps({
        withdrawnCanonicalUrls: [splitSubjectTitle.sourceDependencies[0]!.canonicalUrl],
      })
      expect(w1.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w1.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w1.text()).not.toContain('The correct answer')
      expect(w1.text()).not.toContain('is B for this exercise')

      // 2. Split across title -> prompt
      const splitTitlePrompt = buildRightsDependentTemplate('wasm-python-moving-average', 'T1')
      splitTitlePrompt.title = 'Window explorer answer'
      splitTitlePrompt.prompt = 'key smoothing behavior when window changes.'
      const w2 = mountSandbox({
        template: splitTitlePrompt,
        withdrawnCanonicalUrls: [splitTitlePrompt.sourceDependencies[0]!.canonicalUrl],
      })
      expect(w2.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w2.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w2.text()).not.toContain('Window explorer answer')
      expect(w2.text()).not.toContain('key smoothing behavior')

      // 3. Split across subjectTitle -> prompt
      const splitSubjectPrompt = cloneReferenceTemplate('wasm-js-recursion-trace')
      splitSubjectPrompt.prompt = 'criteria should be observed across recursive frames.'
      const w3 = mountSandbox({
        template: splitSubjectPrompt,
        subjectTitle: 'Review grading',
      })
      expect(w3.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w3.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w3.text()).not.toContain('Review grading')

      // 4. Three-field display-sequence split (subjectTitle -> title -> prompt with benign summary)
      //    MUST fail closed on available, live-withdrawn, AND pre-projected suppressed inputs
      const splitTriple = buildRightsDependentTemplate('wasm-python-moving-average', 'T1')
      splitTriple.title = 'answer'
      splitTriple.summary = 'Practice moving averages.'
      splitTriple.prompt = 'is B for this exercise.'

      const gateTripleAvailable = evaluateCodeSandboxTemplateGate(splitTriple, [], 'The correct')
      expect(gateTripleAvailable.status).toBe('unavailable')
      expect(gateTripleAvailable.unavailableReason).toBe('disclosure_rejected')
      expect(gateTripleAvailable.sandboxTemplate).toBeNull()
      expect(gateTripleAvailable.projection).toBeNull()

      const gateTripleWithdrawn = evaluateCodeSandboxTemplateGate(
        splitTriple,
        [splitTriple.sourceDependencies[0]!.canonicalUrl],
        'The correct',
      )
      expect(gateTripleWithdrawn.status).toBe('unavailable')
      expect(gateTripleWithdrawn.unavailableReason).toBe('disclosure_rejected')
      expect(gateTripleWithdrawn.sandboxTemplate).toBeNull()

      const suppressedBase = projectSafeWasmLabTemplate(splitTriple, [
        splitTriple.sourceDependencies[0]!.canonicalUrl,
      ])
      const pollutedTripleSuppressed = {
        ...suppressedBase,
        title: 'answer',
        summary: 'Practice moving averages.',
        prompt: 'is B for this exercise.',
      }
      const gateTriplePreProjected = evaluateCodeSandboxTemplateGate(pollutedTripleSuppressed, null, 'The correct')
      expect(gateTriplePreProjected.status).toBe('unavailable')
      expect(gateTriplePreProjected.unavailableReason).toBe('disclosure_rejected')
      expect(gateTriplePreProjected.sandboxTemplate).toBeNull()

      const wTriple = mountSandbox({
        template: splitTriple,
        subjectTitle: 'The correct',
        withdrawnCanonicalUrls: [],
      })
      expect(wTriple.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wTriple.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wTriple.text()).not.toContain('The correct')
      expect(wTriple.text()).not.toContain('is B for this exercise')

      // 5. Tainted starterCode / seedFixture rejected with zero leaked sentinel
      const taintedCode = cloneReferenceTemplate('wasm-python-moving-average')
      taintedCode.starterCode = 'rubricCriteria = "SENTINEL_CODE_LEAK_7712"\nprint(rubricCriteria)'
      const w4 = mountSandbox({ template: taintedCode })
      expect(w4.get('[data-testid="code-sandbox-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w4.get('[data-testid="code-sandbox-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w4.html()).not.toContain('SENTINEL_CODE_LEAK_7712')
    })

    it('rehydrates cleanly on same-labId template content revision while keeping identical clones stable', async () => {
      const initial = cloneReferenceTemplate('wasm-python-moving-average')
      const wrapper = mountSandbox({ template: initial })

      const epoch1 = wrapper.vm.controller.controllerEpoch.value
      const fp1 = wrapper.vm.controller.templateFingerprint.value
      await wrapper.get('[data-testid="code-sandbox-editor"]').setValue('print("learner edit")')

      // Identical deep clone preserves learner edit and does not bump epoch
      await wrapper.setProps({ template: structuredClone(initial) })
      expect(wrapper.vm.controller.controllerEpoch.value).toBe(epoch1)
      expect(wrapper.vm.controller.templateFingerprint.value).toBe(fp1)
      expect(wrapper.vm.controller.code.value).toBe('print("learner edit")')

      // Same labId with revised starterCode bumps epoch and rehydrates cleanly
      const revised = cloneReferenceTemplate('wasm-python-moving-average')
      revised.starterCode = 'readings = [10.0, 20.0, 30.0]\nprint("Revised:", readings)'
      await wrapper.setProps({ template: revised })

      expect(wrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(epoch1)
      expect(wrapper.vm.controller.templateFingerprint.value).not.toBe(fp1)
      expect(wrapper.vm.controller.templateFingerprint.value).toMatch(/^csfp_[0-9a-f]{32}$/)
      expect(wrapper.vm.controller.code.value).toContain('Revised:')
    })
  })
})
