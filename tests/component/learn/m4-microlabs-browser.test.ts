// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
  getDeclarativeMicroLabTemplateById,
  validateMicroLabTemplateEnvelope,
} from '../../../shared/learn-m4-microlabs'

interface MountMicroLabOptions {
  enabled?: boolean
  checkingAccess?: boolean
  showBackAction?: boolean
  template?: unknown
  withdrawnCanonicalUrls?: string[] | null
  subjectTitle?: string | null
  autoplayIntervalMs?: number
}

declare global {
  interface Window {
    __m4MicroLabTest: {
      mount: (options: MountMicroLabOptions) => void
      updateProps: (patch: MountMicroLabOptions) => void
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

const ENTRY_SPEC = 'virtual:m4-microlab-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m4-microlab-browser-entry.js'
const CSS_SPEC = 'virtual:m4-microlab-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m4-microlab-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import MicroLabQuietVoidSheet from '~/components/learn-v2/microlabs/MicroLabQuietVoidSheet.vue'

let activeApp = null
let activeState = null
let backClicks = 0

window.__m4MicroLabTest = {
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

    activeState = reactive({
      enabled: options.enabled ?? true,
      checkingAccess: options.checkingAccess ?? false,
      showBackAction: options.showBackAction ?? true,
      template: options.template ?? null,
      withdrawnCanonicalUrls: options.withdrawnCanonicalUrls ?? null,
      subjectTitle: options.subjectTitle ?? 'Interactive Lab',
      autoplayIntervalMs: options.autoplayIntervalMs ?? 300,
    })

    activeApp = createApp({
      render: () => h(MicroLabQuietVoidSheet, {
        enabled: activeState.enabled,
        checkingAccess: activeState.checkingAccess,
        showBackAction: activeState.showBackAction,
        template: activeState.template,
        withdrawnCanonicalUrls: activeState.withdrawnCanonicalUrls,
        subjectTitle: activeState.subjectTitle,
        autoplayIntervalMs: activeState.autoplayIntervalMs,
        'onBack-to-session': () => { backClicks += 1 },
      }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('MicroLab harness not mounted')
    if (patch.enabled !== undefined) activeState.enabled = patch.enabled
    if (patch.checkingAccess !== undefined) activeState.checkingAccess = patch.checkingAccess
    if (patch.showBackAction !== undefined) activeState.showBackAction = patch.showBackAction
    if (patch.template !== undefined) activeState.template = patch.template
    if (patch.withdrawnCanonicalUrls !== undefined) activeState.withdrawnCanonicalUrls = patch.withdrawnCanonicalUrls
    if (patch.subjectTitle !== undefined) activeState.subjectTitle = patch.subjectTitle
    if (patch.autoplayIntervalMs !== undefined) activeState.autoplayIntervalMs = patch.autoplayIntervalMs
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
      name: 'virtual-m4-microlab-browser-harness',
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
      name: 'M4MicroLabBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') {
  throw new Error('Failed to build M4 micro-labs browser harness JS chunk')
}
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const CURVE_TEMPLATE = getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')!
const ALGO_TEMPLATE = getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!
const PROB_MC_TEMPLATE = getDeclarativeMicroLabTemplateById('binomial-sampling-simulator')!
const PROB_BAYES_TEMPLATE = getDeclarativeMicroLabTemplateById('diagnostic-bayes-updater')!

const T0_CURVE_TEMPLATE = validateMicroLabTemplateEnvelope({
  ...structuredClone(CURVE_TEMPLATE),
  provenanceTier: 'T0',
  provenanceLabel: MICROLAB_T0_PROVENANCE_LABEL,
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: 'https://openstax.org/details/books/calculus-volume-1',
      license: 'CC BY 4.0',
      attribution: 'OpenStax & Course Notes — Section 3.2 Reference',
    },
  ],
})

const T1_WITHDRAWABLE_ALGO_TEMPLATE = validateMicroLabTemplateEnvelope({
  ...structuredClone(ALGO_TEMPLATE),
  provenanceTier: 'T1',
  provenanceLabel: MICROLAB_T1_PROVENANCE_LABEL,
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: 'https://opendsa.example.edu/books/graphs/bfs/',
      license: 'MIT / CC BY-SA 4.0',
      attribution: 'OpenDSA Interactive Foundations — Graph Traversal Notes',
    },
  ],
})

const WORST_CASE_LONG_TEMPLATE = validateMicroLabTemplateEnvelope({
  ...structuredClone(CURVE_TEMPLATE),
  labId: 'worst-case-long-curve-lab',
  title: 'Quadratic Curvature, Vertex Translation, and Extended Coordinate Plane Behaviour Under Extreme Parameter Ranges',
  summary: 'Explore how steep positive or negative curvature interacts with wide horizontal and vertical offsets across narrow mobile viewports without clipping or overflow.',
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
      '[data-testid="microlab-quiet-void-sheet"] button, [data-testid="microlab-quiet-void-sheet"] input, [data-testid="microlab-quiet-void-sheet"] summary',
    ))
    return controls.map(el => ({
      tag: el.tagName.toLowerCase(),
      testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 24) ?? '',
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    }))
  })
}

describe('M4-03 Declarative Micro-Labs real Chromium + WCAG 2.1 AA + Concept 2 approved.html verification', () => {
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
  <title>M4-03 Micro-Labs Quiet Void Sheet verification</title>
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
    const initialized = await page.evaluate(() => Boolean(window.__m4MicroLabTest))
    expect(initialized).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, zero small touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const scenarios: Array<{
      name: string
      options: MountMicroLabOptions
      afterMount?: () => Promise<void>
    }> = [
      {
        name: 'curve-plotter-t0-ready',
        options: { template: T0_CURVE_TEMPLATE, subjectTitle: 'Algebra Foundations' },
      },
      {
        name: 'curve-plotter-accessible-table',
        options: { template: CURVE_TEMPLATE, subjectTitle: 'Algebra Foundations' },
        afterMount: async () => {
          await page.getByTestId('microlab-fallback-toggle').click()
          await page.getByTestId('microlab-accessible-table').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'algorithm-stepper-t1-graph',
        options: { template: T1_WITHDRAWABLE_ALGO_TEMPLATE, subjectTitle: 'Graph Algorithms' },
      },
      {
        name: 'algorithm-stepper-transcript',
        options: { template: ALGO_TEMPLATE, subjectTitle: 'Graph Algorithms' },
        afterMount: async () => {
          await page.getByTestId('microlab-fallback-toggle').click()
          await page.getByTestId('microlab-algorithm-transcript').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'probability-monte-carlo-chart',
        options: { template: PROB_MC_TEMPLATE, subjectTitle: 'Probability & Reasoning' },
      },
      {
        name: 'probability-monte-carlo-table',
        options: { template: PROB_MC_TEMPLATE, subjectTitle: 'Probability & Reasoning' },
        afterMount: async () => {
          await page.getByTestId('microlab-fallback-toggle').click()
          await page.getByTestId('microlab-accessible-table').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'probability-discrete-bayes',
        options: { template: PROB_BAYES_TEMPLATE, subjectTitle: 'Probability & Reasoning' },
      },
      {
        name: 'pending-access-disabled',
        options: { template: CURVE_TEMPLATE, checkingAccess: true, subjectTitle: 'Algebra Foundations' },
      },
      {
        name: 'rights-withdrawn-suppressed',
        options: {
          template: T1_WITHDRAWABLE_ALGO_TEMPLATE,
          withdrawnCanonicalUrls: ['https://opendsa.example.edu/books/graphs/bfs'],
          subjectTitle: 'Graph Algorithms',
        },
      },
      {
        name: 'empty-state',
        options: { template: null, subjectTitle: 'Algebra Foundations' },
      },
      {
        name: 'worst-case-long-copy',
        options: { template: WORST_CASE_LONG_TEMPLATE, subjectTitle: 'Extended Multivariable Calculus & Analysis' },
      },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m4MicroLabTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m4MicroLabTest.mount(opts), scenario.options)
          if (scenario.afterMount) await scenario.afterMount()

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

          if (scenario.name === 'rights-withdrawn-suppressed') {
            const suppressedAudit = await page.evaluate(() => ({
              notice: document.querySelector('[data-testid="microlab-suppression-notice"]')?.textContent?.trim() ?? '',
              interactiveCount: document.querySelectorAll(
                '[data-testid="microlab-quiet-void-sheet"] button, [data-testid="microlab-quiet-void-sheet"] input, [data-testid="microlab-quiet-void-sheet"] select, [data-testid="microlab-quiet-void-sheet"] textarea, [data-testid="microlab-quiet-void-sheet"] a, [data-testid="microlab-quiet-void-sheet"] details',
              ).length,
              dataVisualCount: document.querySelectorAll(
                '[data-testid="microlab-curve-svg"], [data-testid="microlab-algorithm-svg"], [data-testid="microlab-probability-svg"], [data-testid="microlab-accessible-table"], [data-testid="microlab-algorithm-transcript"]',
              ).length,
            }))
            expect(suppressedAudit.notice).toBe(MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE)
            expect(suppressedAudit.interactiveCount).toBe(0)
            expect(suppressedAudit.dataVisualCount).toBe(0)
          }
        }
      }
    }

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    expect(networkRequests).toEqual([])
  }, 120_000)

  it('matches Concept 2 approved.html Quiet Void Sheet geometry, surface contrast, and preserves keyboard focus across swaps and live suppression', async () => {
    const approvedHtmlPath = resolve('docs/design/learn-m4-interactive-microlabs/approved.html')
    expect(existsSync(approvedHtmlPath)).toBe(true)
    const approvedHtml = readFileSync(approvedHtmlPath, 'utf8')
    expect(approvedHtml).toContain('Concept 2 · Quiet Void Sheet')

    const refPage = await context.newPage()
    try {
      await refPage.setViewportSize({ width: 1200, height: 860 })
      await refPage.goto(pathToFileURL(approvedHtmlPath).href)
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
      await page.evaluate(() => window.__m4MicroLabTest.setTheme('dark'))
      await page.evaluate(opts => window.__m4MicroLabTest.mount(opts), {
        template: CURVE_TEMPLATE,
        subjectTitle: 'Algebra Foundations',
      })

      const liveMetrics = await page.evaluate(() => {
        const frame = document.querySelector('[data-testid="microlab-curve-frame"]') as HTMLElement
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

      // Single-column <= 800px Quiet Void Sheet frame, distinct card vs background dock surface, matching radius, zero tablist
      expect(liveMetrics.frameWidth).toBeLessThanOrEqual(refMetrics.sheetMaxWidth)
      expect(liveMetrics.frameWidth).toBeGreaterThanOrEqual(700)
      expect(liveMetrics.frameBg).not.toBe(liveMetrics.bodyBg)
      expect(liveMetrics.dockBg).toBe(liveMetrics.bodyBg)
      expect(liveMetrics.frameRadius).toBe(refMetrics.frameRadius)
      expect(liveMetrics.tablistCount).toBe(0)

      // Keyboard focus retention across fallback toggle
      const fallbackToggle = page.getByTestId('microlab-fallback-toggle')
      await fallbackToggle.focus()
      await page.keyboard.press('Enter')
      await page.getByTestId('microlab-accessible-table').waitFor({ state: 'visible' })
      const focusAfterToggle = await page.evaluate(() =>
        document.activeElement?.getAttribute('data-testid') === 'microlab-fallback-toggle',
      )
      expect(focusAfterToggle).toBe(true)

      // Stepper keyboard focus handoff when Next reaches final step and disables
      await page.evaluate(opts => window.__m4MicroLabTest.mount(opts), {
        template: T1_WITHDRAWABLE_ALGO_TEMPLATE,
        subjectTitle: 'Graph Algorithms',
      })
      const nextBtn = page.getByTestId('microlab-stepper-next')
      await nextBtn.focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      const focusAfterLastStep = await page.evaluate(() => ({
        activeTestId: document.activeElement?.getAttribute('data-testid') ?? null,
        isBody: document.activeElement === document.body,
      }))
      expect(focusAfterLastStep.isBody).toBe(false)
      expect(focusAfterLastStep.activeTestId).toBe('microlab-stepper-back')

      // Mid-session live rights withdrawal hands focus cleanly to suppressed heading (never document.body)
      await page.evaluate(() => window.__m4MicroLabTest.updateProps({
        withdrawnCanonicalUrls: ['https://opendsa.example.edu/books/graphs/bfs'],
      }))
      await page.getByTestId('microlab-suppressed-panel').waitFor({ state: 'visible' })
      const focusAfterSuppression = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="microlab-suppressed-panel"]')
        return Boolean(panel && document.activeElement && panel.contains(document.activeElement) && document.activeElement !== document.body)
      })
      expect(focusAfterSuppression).toBe(true)
    }
    finally {
      await refPage.close()
    }
  }, 60_000)
})
