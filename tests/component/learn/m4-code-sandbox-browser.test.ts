// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  WASM_SANDBOX_REFERENCE_TEMPLATES,
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  validateWasmLabTemplateEnvelope,
} from '../../../shared/learn-m4-wasm-sandbox'

type HarnessDriverMode = 'default' | 'slow' | 'fault_timeout' | 'truncated'

interface MountCodeSandboxOptions {
  enabled?: boolean
  checkingAccess?: boolean
  showBackAction?: boolean
  template?: unknown
  withdrawnCanonicalUrls?: string[] | null
  subjectTitle?: string | null
  driverMode?: HarnessDriverMode
}

declare global {
  interface Window {
    __m4CodeSandboxTest: {
      mount: (options: MountCodeSandboxOptions) => void
      updateProps: (patch: MountCodeSandboxOptions) => void
      unmount: () => void
      setTheme: (theme: 'dark' | 'light') => void
      getBackClickCount: () => number
      resetBackClickCount: () => void
    }
  }
}

const BUILD_HARNESS_SCRIPT = `
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ENTRY_SPEC = 'virtual:m4-code-sandbox-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m4-code-sandbox-browser-entry.js'
const CSS_SPEC = 'virtual:m4-code-sandbox-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m4-code-sandbox-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import CodeSandboxQuietVoidSheet from '~/components/learn-v2/microlabs/CodeSandboxQuietVoidSheet.vue'
import {
  createInProcessWasmSandboxTransportFactory,
} from '~/utils/learn-m4-wasm-host'
import {
  createDefaultWasmSandboxDriverRegistry,
  createWasmSandboxAbortError,
  createWasmSandboxDriverRegistry,
} from '~/utils/learn-m4-wasm-drivers'

let activeApp = null
let activeState = null
let backClicks = 0

function createHostOptionsForMode(mode) {
  const base = {
    appOrigin: 'https://app.budds.app',
    sandboxOrigin: 'https://sandbox.budds.app',
  }
  if (mode === 'slow') {
    const slowDriver = {
      runtime: 'sqlite_wasm',
      displayName: 'Slow SQLite Driver',
      supportsStructuredTables: true,
      execute(request) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({
              status: 'completed',
              stdout: 'Completed slow run',
              stderr: '',
              tables: [],
              elapsedMs: 400,
            })
          }, 5000)
          request.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(createWasmSandboxAbortError('Aborted'))
          }, { once: true })
        })
      },
    }
    return {
      ...base,
      transportFactory: createInProcessWasmSandboxTransportFactory(
        createWasmSandboxDriverRegistry([slowDriver]),
      ),
    }
  }
  if (mode === 'fault_timeout') {
    const hangDriver = {
      runtime: 'python_pyodide',
      displayName: 'Hanging Python Driver',
      supportsStructuredTables: false,
      execute(request) {
        return new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => {
            reject(createWasmSandboxAbortError('Timed out'))
          }, { once: true })
        })
      },
    }
    return {
      ...base,
      resourceLimits: { timeoutMs: 120 },
      transportFactory: createInProcessWasmSandboxTransportFactory(
        createWasmSandboxDriverRegistry([hangDriver]),
      ),
    }
  }
  if (mode === 'truncated') {
    const truncDriver = {
      runtime: 'python_pyodide',
      displayName: 'Truncated Output Driver',
      supportsStructuredTables: false,
      async execute() {
        return {
          status: 'completed',
          stdout: 'Step output line '.repeat(40),
          stderr: 'Note: sample warning',
          tables: [],
          elapsedMs: 19,
        }
      },
    }
    return {
      ...base,
      resourceLimits: { maxOutputBytes: 160 },
      transportFactory: createInProcessWasmSandboxTransportFactory(
        createWasmSandboxDriverRegistry([truncDriver]),
      ),
    }
  }
  return {
    ...base,
    transportFactory: createInProcessWasmSandboxTransportFactory(
      createDefaultWasmSandboxDriverRegistry(),
    ),
  }
}

window.__m4CodeSandboxTest = {
  setTheme(theme) {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.classList.toggle('light', theme === 'light')
    root.style.colorScheme = theme
  },
  getBackClickCount() {
    return backClicks
  },
  resetBackClickCount() {
    backClicks = 0
  },
  unmount() {
    if (activeApp) {
      activeApp.unmount()
      activeApp = null
      activeState = null
    }
    const target = document.getElementById('app')
    if (target) target.innerHTML = ''
  },
  mount(options) {
    if (activeApp) {
      activeApp.unmount()
      activeApp = null
      activeState = null
    }
    const target = document.getElementById('app')
    if (!target) throw new Error('Missing #app mount point')
    target.innerHTML = ''

    const hostOptions = createHostOptionsForMode(options.driverMode ?? 'default')

    activeState = reactive({
      enabled: options.enabled ?? true,
      checkingAccess: options.checkingAccess ?? false,
      showBackAction: options.showBackAction ?? true,
      template: options.template ?? null,
      withdrawnCanonicalUrls: options.withdrawnCanonicalUrls ?? null,
      subjectTitle: options.subjectTitle ?? 'Python, SQL & JS Practice',
    })

    activeApp = createApp({
      render: () => h(CodeSandboxQuietVoidSheet, {
        enabled: activeState.enabled,
        checkingAccess: activeState.checkingAccess,
        showBackAction: activeState.showBackAction,
        template: activeState.template,
        withdrawnCanonicalUrls: activeState.withdrawnCanonicalUrls,
        subjectTitle: activeState.subjectTitle,
        hostOptions,
        'onBack-to-session': () => { backClicks += 1 },
      }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('CodeSandbox harness not mounted')
    if (patch.enabled !== undefined) activeState.enabled = patch.enabled
    if (patch.checkingAccess !== undefined) activeState.checkingAccess = patch.checkingAccess
    if (patch.showBackAction !== undefined) activeState.showBackAction = patch.showBackAction
    if (patch.template !== undefined) activeState.template = patch.template
    if (patch.withdrawnCanonicalUrls !== undefined) activeState.withdrawnCanonicalUrls = patch.withdrawnCanonicalUrls
    if (patch.subjectTitle !== undefined) activeState.subjectTitle = patch.subjectTitle
  },
}
\`

const result = await build({
  configFile: false,
  logLevel: 'silent',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    '__VUE_OPTIONS_API__': true,
    '__VUE_PROD_DEVTOOLS__': false,
    '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
  },
  resolve: {
    alias: {
      '~': resolve('app'),
      '@': resolve('app'),
      '#shared': resolve('shared'),
    },
  },
  plugins: [
    tailwindcss(),
    vue(),
    {
      name: 'virtual-m4-code-sandbox-browser-harness',
      enforce: 'pre',
      resolveId(id) {
        if (id === ENTRY_SPEC || id.endsWith(ENTRY_SPEC)) return VIRTUAL_ENTRY
        if (id === CSS_SPEC || id.endsWith(CSS_SPEC)) return VIRTUAL_CSS
        return null
      },
      load(id) {
        if (id === VIRTUAL_ENTRY) return entrySource
        if (id === VIRTUAL_CSS) return rawCss
        return null
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    lib: {
      entry: ENTRY_SPEC,
      name: 'M4CodeSandboxBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') {
  throw new Error('Failed to build M4 code sandbox browser harness JS chunk')
}
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const PYTHON_TEMPLATE = WASM_SANDBOX_REFERENCE_TEMPLATES.find(t => t.labId === 'wasm-python-moving-average')!
const SQLITE_TEMPLATE = WASM_SANDBOX_REFERENCE_TEMPLATES.find(t => t.labId === 'wasm-sqlite-group-by-having')!
const JS_TEMPLATE = WASM_SANDBOX_REFERENCE_TEMPLATES.find(t => t.labId === 'wasm-js-recursion-trace')!

const T0_SQLITE_TEMPLATE = validateWasmLabTemplateEnvelope({
  ...structuredClone(SQLITE_TEMPLATE),
  provenanceTier: 'T0',
  provenanceLabel: MICROLAB_T0_PROVENANCE_LABEL,
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: 'https://openstax.org/details/books/sql-foundations',
      license: 'CC BY 4.0',
      attribution: 'OpenStax Relational Foundations — Section 4.1 Courses Dataset',
    },
  ],
})

const T1_WITHDRAWABLE_SQLITE_TEMPLATE = validateWasmLabTemplateEnvelope({
  ...structuredClone(SQLITE_TEMPLATE),
  provenanceTier: 'T1',
  provenanceLabel: MICROLAB_T1_PROVENANCE_LABEL,
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: 'https://open-sql.example.edu/books/group-by/',
      license: 'MIT / CC BY-SA 4.0',
      attribution: 'OpenSQL Practice Notes — GROUP BY and HAVING Reference',
    },
  ],
})

const WORST_CASE_LONG_TEMPLATE = validateWasmLabTemplateEnvelope({
  ...structuredClone(PYTHON_TEMPLATE),
  labId: 'worst-case-long-python-sandbox',
  title: 'Sliding-Window Moving Average Smoothing, Boundary Window Alignment, and Numeric Precision Exploration Sandbox',
  prompt: 'Adjust the moving-average window width and sample sequence across narrow mobile viewports to confirm readable code wrapping, clean byte counting, and accessible console output without overflow.',
})

let browser: Browser
let context: BrowserContext
let page: Page
const networkRequests: string[] = []
const consoleErrors: string[] = []
const pageErrors: string[] = []

async function runAxeAudit(targetPage: Page) {
  const results = await new AxeBuilder({ page: targetPage })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  return results.violations
}

async function measureTouchTargets(targetPage: Page) {
  return targetPage.evaluate(() => {
    const controls = Array.from(document.querySelectorAll<HTMLElement>(
      '[data-testid="code-sandbox-quiet-void-sheet"] button, [data-testid="code-sandbox-quiet-void-sheet"] summary',
    ))
    return controls.map(el => ({
      tag: el.tagName.toLowerCase(),
      testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 28) ?? '',
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    }))
  })
}

describe('M4-04C Credential-Free Code Sandbox real Chromium + WCAG 2.1 AA + Concept 2 approved.html verification', () => {
  beforeAll(async () => {
    const builtJson = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', BUILD_HARNESS_SCRIPT],
      { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 },
    )
    const { js, css } = JSON.parse(builtJson) as { js: string, css: string }
    if (!css || css.length < 100) {
      throw new Error('Compiled Tailwind CSS asset was unexpectedly empty')
    }

    const executablePath = [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find(candidate => existsSync(candidate))
    if (!executablePath) {
      throw new Error('Chromium or Chrome is required for real browser verification')
    }

    browser = await chromium.launch({ headless: true, executablePath })
    context = await browser.newContext({ viewport: { width: 1200, height: 860 } })
    page = await context.newPage()

    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith('file://') || url.startsWith('data:')) {
        return route.continue()
      }
      networkRequests.push(url)
      return route.abort()
    })

    page.on('pageerror', err => pageErrors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    await page.setContent(`<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>M4-04C Code Sandbox Quiet Void Sheet verification</title>
</head>
<body class="bg-background text-foreground">
  <main id="main-content">
    <div id="app"></div>
  </main>
</body>
</html>`)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: js })

    expect(pageErrors).toEqual([])
    const initialized = await page.evaluate(() => Boolean(window.__m4CodeSandboxTest))
    expect(initialized).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, >= 44px touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const captureDir = process.env.M4_SANDBOX_CAPTURE_DIR
    if (captureDir) {
      mkdirSync(captureDir, { recursive: true })
    }

    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const scenarios: Array<{
      name: string
      capture?: boolean
      options: MountCodeSandboxOptions
      afterMount?: () => Promise<void>
    }> = [
      {
        name: 'sqlite-t0-completed-table',
        capture: true,
        options: { template: T0_SQLITE_TEMPLATE, subjectTitle: 'SQL & Relational Practice' },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-result-table').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'python-t2-transcript-open',
        capture: true,
        options: { template: PYTHON_TEMPLATE, subjectTitle: 'Python Numerical Practice' },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-stdout').waitFor({ state: 'visible' })
          await page.getByTestId('code-sandbox-transcript-toggle').click()
          await page.getByTestId('code-sandbox-transcript-panel').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'javascript-t2-completed',
        options: { template: JS_TEMPLATE, subjectTitle: 'JavaScript Recursion Practice' },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-stdout').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'pending-access-disabled',
        options: { template: PYTHON_TEMPLATE, checkingAccess: true, subjectTitle: 'Python Practice' },
      },
      {
        name: 'running-with-cancel',
        options: {
          template: T1_WITHDRAWABLE_SQLITE_TEMPLATE,
          subjectTitle: 'SQL Practice',
          driverMode: 'slow',
        },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-cancel-button').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'fault-timeout-recovery',
        capture: true,
        options: {
          template: PYTHON_TEMPLATE,
          subjectTitle: 'Python Practice',
          driverMode: 'fault_timeout',
        },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-fault-banner').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'truncated-output-banner',
        options: {
          template: PYTHON_TEMPLATE,
          subjectTitle: 'Python Practice',
          driverMode: 'truncated',
        },
        afterMount: async () => {
          await page.getByTestId('code-sandbox-run-button').click()
          await page.getByTestId('code-sandbox-truncation-banner').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'rights-withdrawn-suppressed',
        capture: true,
        options: {
          template: T1_WITHDRAWABLE_SQLITE_TEMPLATE,
          withdrawnCanonicalUrls: ['https://open-sql.example.edu/books/group-by'],
          subjectTitle: 'SQL Practice',
        },
      },
      {
        name: 'empty-state',
        options: { template: null, subjectTitle: 'Python Practice' },
      },
      {
        name: 'worst-case-long-copy',
        options: {
          template: WORST_CASE_LONG_TEMPLATE,
          subjectTitle: 'Extended Multivariable Numerical Computation & Algorithmic Analysis',
        },
      },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m4CodeSandboxTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m4CodeSandboxTest.mount(opts), scenario.options)
          if (scenario.afterMount) await scenario.afterMount()

          if (captureDir && scenario.capture) {
            await page.screenshot({
              path: resolve(captureDir, `${scenario.name}__${viewport.label}__${theme}.png`),
              fullPage: true,
            })
          }

          const violations = await runAxeAudit(page)
          expect(violations, `axe ${viewport.label} / ${theme} / ${scenario.name}`).toEqual([])

          const overflow = await page.evaluate(() =>
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          )
          expect(overflow, `overflow ${viewport.label} / ${theme} / ${scenario.name}`).toBeLessThanOrEqual(1)

          const targets = await measureTouchTargets(page)
          for (const target of targets) {
            expect(
              target.height,
              `touch target height ${viewport.label} / ${theme} / ${scenario.name} / ${target.tag}:${target.testId}`,
            ).toBeGreaterThanOrEqual(44)
          }

          if (scenario.name === 'pending-access-disabled') {
            const runDisabled = await page.getByTestId('code-sandbox-run-button').isDisabled()
            expect(runDisabled).toBe(true)
          }

          if (scenario.name === 'rights-withdrawn-suppressed') {
            const suppressedAudit = await page.evaluate(() => ({
              notice: document.querySelector('[data-testid="code-sandbox-suppression-notice"]')?.textContent?.trim() ?? '',
              fullText: document.body.textContent ?? '',
              interactiveCount: document.querySelectorAll(
                '[data-testid="code-sandbox-quiet-void-sheet"] button, [data-testid="code-sandbox-quiet-void-sheet"] input, [data-testid="code-sandbox-quiet-void-sheet"] select, [data-testid="code-sandbox-quiet-void-sheet"] textarea, [data-testid="code-sandbox-quiet-void-sheet"] a, [data-testid="code-sandbox-quiet-void-sheet"] details, [data-testid="code-sandbox-quiet-void-sheet"] table, [data-testid="code-sandbox-quiet-void-sheet"] pre',
              ).length,
            }))
            expect(suppressedAudit.notice).toBe(WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE)
            expect(suppressedAudit.interactiveCount).toBe(0)
            expect(suppressedAudit.fullText).not.toContain(T1_WITHDRAWABLE_SQLITE_TEMPLATE.title)
            expect(suppressedAudit.fullText).not.toContain('SELECT department')
            expect(suppressedAudit.fullText).not.toContain('Computer Science')
          }
        }
      }
    }

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    expect(networkRequests).toEqual([])
  }, 120_000)

  it('matches Concept 2 approved.html Quiet Void Sheet geometry and preserves keyboard focus across transcript toggle, cancel, and mid-run withdrawal', async () => {
    const approvedHtmlPath = resolve('docs/design/learn-m4-interactive-microlabs/approved.html')
    expect(existsSync(approvedHtmlPath)).toBe(true)
    const approvedHtml = readFileSync(approvedHtmlPath, 'utf8')
    expect(approvedHtml).toContain('Concept 2 · Quiet Void Sheet')

    const refPage = await context.newPage()
    try {
      await refPage.setViewportSize({ width: 1200, height: 860 })
      await refPage.goto(pathToFileURL(approvedHtmlPath).href)
      await refPage.evaluate(() => {
        const win = window as unknown as { __setPreviewState?: (patch: Record<string, unknown>) => void }
        win.__setPreviewState?.({ lab: 'sandbox', theme: 'dark', lifecycle: 'ready', sandboxRuntime: 'sqlite_wasm' })
      })
      await refPage.locator('.void-frame').waitFor({ state: 'visible' })

      const refMetrics = await refPage.evaluate(() => {
        const sheet = document.querySelector('.void-sheet') as HTMLElement
        const frame = document.querySelector('.void-frame') as HTMLElement
        const dock = document.querySelector('.void-dock') as HTMLElement
        return {
          sheetMaxWidth: Math.round(sheet.getBoundingClientRect().width),
          frameBg: getComputedStyle(frame).backgroundColor,
          dockBg: getComputedStyle(dock).backgroundColor,
          bodyBg: getComputedStyle(document.body).backgroundColor,
          frameRadius: getComputedStyle(frame).borderRadius,
          tablistCount: document.querySelectorAll('[role="tablist"]').length,
        }
      })

      await page.setViewportSize({ width: 1200, height: 860 })
      await page.evaluate(() => window.__m4CodeSandboxTest.setTheme('dark'))
      await page.evaluate(opts => window.__m4CodeSandboxTest.mount(opts), {
        template: T1_WITHDRAWABLE_SQLITE_TEMPLATE,
        subjectTitle: 'SQL Practice',
        driverMode: 'slow',
      })

      const liveMetrics = await page.evaluate(() => {
        const frame = document.querySelector('[data-testid="code-sandbox-frame"]') as HTMLElement
        const dock = frame.lastElementChild as HTMLElement
        return {
          frameWidth: Math.round(frame.getBoundingClientRect().width),
          frameBg: getComputedStyle(frame).backgroundColor,
          dockBg: getComputedStyle(dock).backgroundColor,
          bodyBg: getComputedStyle(document.body).backgroundColor,
          frameRadius: getComputedStyle(frame).borderRadius,
          tablistCount: document.querySelectorAll('[role="tablist"]').length,
        }
      })

      expect(liveMetrics.frameWidth).toBeLessThanOrEqual(refMetrics.sheetMaxWidth)
      expect(liveMetrics.frameWidth).toBeGreaterThanOrEqual(700)
      expect(liveMetrics.frameBg).not.toBe(liveMetrics.bodyBg)
      expect(liveMetrics.dockBg).toBe(liveMetrics.bodyBg)
      expect(liveMetrics.frameRadius).toBe(refMetrics.frameRadius)
      expect(liveMetrics.tablistCount).toBe(0)

      // 1. Keyboard focus retention on accessible transcript toggle
      const transcriptToggle = page.getByTestId('code-sandbox-transcript-toggle')
      await transcriptToggle.focus()
      await page.keyboard.press('Enter')
      await page.getByTestId('code-sandbox-transcript-panel').waitFor({ state: 'visible' })
      const focusAfterToggle = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid') === 'code-sandbox-transcript-toggle',
      )
      expect(focusAfterToggle).toBe(true)

      // 2. Keyboard focus handoff: Run -> Cancel while running -> Run after Cancel
      const runBtn = page.getByTestId('code-sandbox-run-button')
      await runBtn.focus()
      await page.keyboard.press('Enter')
      await page.getByTestId('code-sandbox-cancel-button').waitFor({ state: 'visible' })
      const focusWhileRunning = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid'),
      )
      expect(focusWhileRunning).toBe('code-sandbox-cancel-button')

      await page.keyboard.press('Enter')
      await page.getByTestId('code-sandbox-empty-output').waitFor({ state: 'visible' })
      const focusAfterCancel = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid'),
      )
      expect(focusAfterCancel).toBe('code-sandbox-run-button')

      // 3. Mid-run canonical rights withdrawal hands focus cleanly into suppression panel
      await page.keyboard.press('Enter')
      await page.getByTestId('code-sandbox-cancel-button').waitFor({ state: 'visible' })
      await page.evaluate(() => window.__m4CodeSandboxTest.updateProps({
        withdrawnCanonicalUrls: ['https://open-sql.example.edu/books/group-by'],
      }))
      await page.getByTestId('code-sandbox-suppressed-panel').waitFor({ state: 'visible' })

      const focusAfterSuppression = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="code-sandbox-suppressed-panel"]')
        return Boolean(
          panel
          && document.activeElement
          && panel.contains(document.activeElement)
          && document.activeElement !== document.body,
        )
      })
      expect(focusAfterSuppression).toBe(true)
    }
    finally {
      await refPage.close()
    }
  }, 60_000)
})
