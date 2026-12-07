// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { LEARN_V2_PREREQUISITE_READINESS_VERSION } from '../../../shared/learn-v2-prerequisites'

interface HarnessActionLog {
  retries: number
  reloads: number
  leaves: number
  resumes: number
  starts: number
  reviews: Array<string | null>
  studies: string[]
  checkLoads: string[]
  checkSubmits: Array<{ objectiveId: string, checkId: string, answer: string, confidence: number }>
  checkRetries: Array<{ objectiveId: string, submissionId: string }>
}

interface MountScenarioOptions {
  host?: 'today' | 'canvas'
  headingTag?: 'h1' | 'h2' | 'h3' | 'h4'
  showHeader?: boolean
  sessionTitle?: string | null
  voidTitle?: string | null
  estimatedMinutes?: number | null
  payload?: unknown
  objectiveTitles?: Record<string, string>
  throughTitles?: Record<string, string>
  studyTargets?: Record<string, string>
  reviewSourcesHref?: string | null
  resumeHref?: string | null
  enableRetry?: boolean
  retryDelayMs?: number
  retryFails?: boolean
  enableReload?: boolean
  reloadDelayMs?: number
  enableLeave?: boolean
  enableStudyCallback?: boolean
  studyDelayMs?: number
  studyFails?: boolean
  enableReviewSourcesCallback?: boolean
  enableStartCallback?: boolean
  enableResumeCallback?: boolean
  skipAheadMode?: 'none' | 'unauthorized_object' | 'authorized_flow' | 'authorized_fail' | 'authorized_pending_unconfirmed' | 'authorized_load_fails'
}

declare global {
  interface Window {
    __prereqRecoveryTest: {
      mount: (options: MountScenarioOptions) => void
      unmount: () => void
      setTheme: (theme: 'dark' | 'light') => void
      getLog: () => HarnessActionLog
      resetLog: () => void
    }
  }
}

const BUILD_HARNESS_SCRIPT = `
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ENTRY_SPEC = 'virtual:prereq-recovery-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:prereq-recovery-browser-entry.js'
const CSS_SPEC = 'virtual:prereq-recovery-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:prereq-recovery-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  // Remove Google Fonts remote @import so browser verification makes zero network requests
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h } from 'vue'
import PrerequisiteRecovery from '~/components/learn/PrerequisiteRecovery.vue'
import { LEARN_V2_PREREQUISITE_READINESS_VERSION } from '#shared/learn-v2-prerequisites'

let activeApp = null
const log = {
  retries: 0,
  reloads: 0,
  leaves: 0,
  resumes: 0,
  starts: 0,
  reviews: [],
  studies: [],
  checkLoads: [],
  checkSubmits: [],
  checkRetries: [],
}

function resetLog() {
  log.retries = 0
  log.reloads = 0
  log.leaves = 0
  log.resumes = 0
  log.starts = 0
  log.reviews = []
  log.studies = []
  log.checkLoads = []
  log.checkSubmits = []
  log.checkRetries = []
}

function delay(ms) {
  return ms > 0 ? new Promise(resolveTimer => setTimeout(resolveTimer, ms)) : Promise.resolve()
}

function buildSkipAheadController(mode) {
  if (!mode || mode === 'none') return null
  if (mode === 'unauthorized_object') {
    return {
      authorized: false,
      loadQuestion: () => ({ objectiveId: 'obj_1', checkId: 'chk_bad', prompt: 'Should not load' }),
      submitCheck: async () => ({ status: 'passed', submissionId: 'sub_bad', admissionReady: true }),
    }
  }
  if (mode === 'authorized_load_fails') {
    return {
      authorized: true,
      loadQuestion: async (objectiveId) => {
        log.checkLoads.push(objectiveId)
        await delay(30)
        throw new Error('question unavailable')
      },
      submitCheck: async () => ({ status: 'failed', submissionId: 'sub_none' }),
    }
  }
  if (mode === 'authorized_fail') {
    return {
      authorized: true,
      loadQuestion: (objectiveId) => {
        log.checkLoads.push(objectiveId)
        return {
          objectiveId,
          checkId: 'chk_fail_' + objectiveId,
          prompt: 'A trial reports a risk ratio of 0.82, with a 95% confidence interval from 0.70 to 0.97. In two or three sentences, say what the interval tells you about the treatment’s effect.',
        }
      },
      submitCheck: async (input) => {
        log.checkSubmits.push({ objectiveId: input.objectiveId, checkId: input.checkId, answer: input.answer, confidence: input.confidence })
        await delay(20)
        return {
          status: 'failed',
          submissionId: 'sub_fail_1',
          feedback: 'You read 0.82 as the share of patients it works for. It compares risk between the two groups: risk was 18% lower with the treatment.',
          sourceLine: 'Source 1 · Trial statistics primer, chapter 3',
        }
      },
    }
  }
  if (mode === 'authorized_pending_unconfirmed') {
    let calls = 0
    return {
      authorized: true,
      loadQuestion: (objectiveId) => {
        log.checkLoads.push(objectiveId)
        return {
          objectiveId,
          checkId: 'chk_pu_' + objectiveId,
          prompt: 'Explain what the confidence interval says about the treatment effect.',
        }
      },
      submitCheck: async (input) => {
        log.checkSubmits.push({ objectiveId: input.objectiveId, checkId: input.checkId, answer: input.answer, confidence: input.confidence })
        await delay(20)
        return {
          status: 'pending',
          submissionId: 'sub_pending_1',
          savedWhenLabel: 'Tuesday',
        }
      },
      retryResult: async (input) => {
        log.checkRetries.push({ objectiveId: input.objectiveId, submissionId: input.submissionId })
        calls++
        await delay(20)
        if (calls === 1) {
          return {
            status: 'retryable_failure',
            submissionId: input.submissionId,
            savedWhenLabel: 'Tuesday',
          }
        }
        return {
          status: 'unconfirmed',
          submissionId: input.submissionId,
          recheckAtLabel: 'tomorrow morning',
        }
      },
    }
  }
  // authorized_flow: passes 1st objective -> next blocker, passes 2nd objective -> admissionReady
  let passStep = 0
  return {
    authorized: true,
    loadQuestion: (objectiveId) => {
      log.checkLoads.push(objectiveId)
      return {
        objectiveId,
        checkId: 'chk_ok_' + objectiveId,
        prompt: 'A trial reports a risk ratio of 0.82, with a 95% confidence interval from 0.70 to 0.97. In two or three sentences, say what the interval tells you about the treatment’s effect.',
      }
    },
    submitCheck: async (input) => {
      log.checkSubmits.push({ objectiveId: input.objectiveId, checkId: input.checkId, answer: input.answer, confidence: input.confidence })
      await delay(20)
      passStep++
      if (passStep === 1 && input.objectiveId === 'obj_rand') {
        return {
          status: 'passed',
          submissionId: 'sub_pass_1',
          nextBlock: {
            status: 'blocked',
            code: 'prerequisites_not_ready',
            predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
            studySessionId: 'study_session_browser_1',
            blueprintRevisionId: 'blueprint_rev_browser_1',
            blockingPrerequisites: [
              { objectiveId: 'obj_risk', state: 'learning', reason: 'state_insufficient' },
              { objectiveId: 'obj_ci', state: 'needs_review', reason: 'state_insufficient' },
            ],
            canRetryGeneration: false,
          },
        }
      }
      return {
        status: 'passed',
        submissionId: 'sub_pass_final',
        feedback: 'You read the interval as a range of likely effects and saw that it stays below 1.',
        sourceLine: 'Source 1 · Trial statistics primer, chapter 3',
        admissionReady: true,
        readySummary: 'Six short parts on hazard ratios.',
      }
    },
  }
}

window.__prereqRecoveryTest = {
  setTheme(theme) {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.classList.toggle('light', theme === 'light')
    root.style.colorScheme = theme
  },
  getLog() {
    return JSON.parse(JSON.stringify(log))
  },
  resetLog,
  unmount() {
    if (activeApp) {
      activeApp.unmount()
      activeApp = null
    }
    const target = document.getElementById('app')
    if (target) target.innerHTML = ''
  },
  mount(options) {
    if (activeApp) {
      activeApp.unmount()
      activeApp = null
    }
    const target = document.getElementById('app')
    if (!target) throw new Error('Missing #app mount point')
    target.innerHTML = ''

    const props = {
      host: options.host ?? 'today',
      headingTag: options.headingTag ?? 'h1',
      showHeader: options.showHeader ?? true,
      sessionTitle: options.sessionTitle ?? null,
      voidTitle: options.voidTitle ?? null,
      estimatedMinutes: options.estimatedMinutes ?? null,
      payload: options.payload ?? null,
      objectiveTitles: options.objectiveTitles ?? null,
      throughTitles: options.throughTitles ?? null,
      studyTargets: options.studyTargets ?? null,
      reviewSourcesHref: options.reviewSourcesHref ?? null,
      resumeHref: options.resumeHref ?? null,
      skipAheadCheck: buildSkipAheadController(options.skipAheadMode),
      onRetry: options.enableRetry ? async () => {
        log.retries++
        await delay(options.retryDelayMs ?? 0)
        if (options.retryFails) throw new Error('retry failed')
      } : null,
      onReload: options.enableReload ? async () => {
        log.reloads++
        await delay(options.reloadDelayMs ?? 0)
      } : null,
      onLeave: options.enableLeave ? async () => {
        log.leaves++
      } : null,
      onStudyPrerequisite: options.enableStudyCallback ? async (blocker) => {
        log.studies.push(blocker.objectiveId)
        await delay(options.studyDelayMs ?? 0)
        if (options.studyFails) throw new Error('study failed')
      } : null,
      onReviewSources: options.enableReviewSourcesCallback ? async (blocker) => {
        log.reviews.push(blocker?.objectiveId ?? null)
      } : null,
      onStartSession: options.enableStartCallback ? async () => {
        log.starts++
      } : null,
      onResumeSession: options.enableResumeCallback ? async () => {
        log.resumes++
      } : null,
    }

    activeApp = createApp({
      render: () => h(PrerequisiteRecovery, props),
    })
    activeApp.mount(target)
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
      name: 'virtual-prereq-browser-harness',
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
      name: 'PrereqRecoveryBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') {
  throw new Error('Failed to build browser harness JS chunk')
}
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const THREE_GAP_PAYLOAD = {
  status: 'blocked' as const,
  code: 'prerequisites_not_ready' as const,
  predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
  studySessionId: 'study_session_browser_1',
  blueprintRevisionId: 'blueprint_rev_browser_1',
  blockingPrerequisites: [
    { objectiveId: 'obj_rand', state: 'needs_review' as const, reason: 'state_insufficient' as const },
    { objectiveId: 'obj_risk', state: 'learning' as const, reason: 'state_insufficient' as const },
    { objectiveId: 'obj_ci', state: 'needs_review' as const, reason: 'state_insufficient' as const },
  ],
  canRetryGeneration: false as const,
}

const SINGLE_GAP_PAYLOAD = {
  status: 'blocked' as const,
  code: 'prerequisites_not_ready' as const,
  predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
  studySessionId: 'study_session_browser_1',
  blueprintRevisionId: 'blueprint_rev_browser_1',
  blockingPrerequisites: [
    { objectiveId: 'obj_ci', state: 'needs_review' as const, reason: 'state_insufficient' as const },
  ],
  canRetryGeneration: false as const,
}

const SOURCE_LOSS_PAYLOAD = {
  status: 'blocked' as const,
  code: 'prerequisites_not_ready' as const,
  predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
  studySessionId: 'study_session_browser_1',
  blueprintRevisionId: 'blueprint_rev_browser_1',
  blockingPrerequisites: [
    { objectiveId: 'obj_ci', state: 'independent' as const, reason: 'evidence_unavailable' as const },
  ],
  canRetryGeneration: false as const,
}

const STALE_CONFLICT_PAYLOAD = {
  status: 'blocked' as const,
  code: 'stale_brief_input' as const,
  predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
  studySessionId: 'study_session_browser_1',
  blueprintRevisionId: 'blueprint_rev_browser_1',
  blockingPrerequisites: [],
  staleReasonCodes: ['source_dependency_changed' as const],
  canRetryGeneration: false as const,
}

const SHARED_TITLES = {
  obj_rand: 'Explain what randomisation protects a trial against',
  obj_risk: 'Explain relative and absolute risk',
  obj_ci: 'Read a confidence interval',
}

const SHARED_STUDY_TARGETS = {
  obj_rand: '/app/learn/void-1/session-rand',
  obj_risk: '/app/learn/void-1/session-risk',
  obj_ci: '/app/learn/void-1/session-ci',
}

let browser: Browser
let context: BrowserContext
let page: Page
const networkRequests: string[] = []

async function runAxeAudit(targetPage: Page) {
  const results = await new AxeBuilder({ page: targetPage })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  return results.violations
}

describe('PrerequisiteRecovery real Chromium + WCAG AA + approved.html verification', () => {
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
    context = await browser.newContext({ viewport: { width: 1280, height: 832 } })
    page = await context.newPage()
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith('file://') || url.startsWith('data:')) {
        return route.continue()
      }
      networkRequests.push(url)
      return route.abort()
    })

    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    await page.setContent(`<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>PrerequisiteRecovery browser verification</title>
</head>
<body class="bg-background text-foreground">
  <main class="mx-auto w-full max-w-3xl px-4 pb-8 pt-4 sm:px-6 sm:pt-6">
    <div id="app"></div>
  </main>
</body>
</html>`)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: js })

    if (pageErrors.length > 0) {
      throw new Error(`Browser harness page errors: ${pageErrors.join('\n')}`)
    }
    const initialized = await page.evaluate(() => Boolean(window.__prereqRecoveryTest))
    expect(initialized).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA with 0 axe violations across desktop 1280px and mobile 390px in both light and dark themes', async () => {
    const viewports = [
      { label: 'desktop-1280', width: 1280, height: 832 },
      { label: 'mobile-390', width: 390, height: 844 },
    ] as const
    const themes = ['dark', 'light'] as const

    const scenarios: Array<{ name: string, options: MountScenarioOptions, afterMount?: () => Promise<void> }> = [
      {
        name: 'single-blocker-today',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          voidTitle: 'Read and interpret clinical trial results',
          estimatedMinutes: 25,
          payload: SINGLE_GAP_PAYLOAD,
          objectiveTitles: SHARED_TITLES,
          studyTargets: SHARED_STUDY_TARGETS,
          skipAheadMode: 'authorized_flow',
          enableLeave: true,
        },
      },
      {
        name: 'multi-blocker-see-all-open',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          voidTitle: 'Read and interpret clinical trial results',
          estimatedMinutes: 25,
          payload: THREE_GAP_PAYLOAD,
          objectiveTitles: SHARED_TITLES,
          throughTitles: { obj_rand: 'relative and absolute risk' },
          studyTargets: SHARED_STUDY_TARGETS,
          skipAheadMode: 'authorized_flow',
          enableLeave: true,
        },
        afterMount: async () => {
          await page.getByTestId('prerequisite-recovery-see-all').click()
          await page.getByTestId('prerequisite-see-all-dialog').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'canvas-two-gaps',
        options: {
          host: 'canvas',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          voidTitle: 'Read and interpret clinical trial results',
          payload: {
            ...THREE_GAP_PAYLOAD,
            blockingPrerequisites: THREE_GAP_PAYLOAD.blockingPrerequisites.slice(1),
          },
          objectiveTitles: SHARED_TITLES,
          studyTargets: SHARED_STUDY_TARGETS,
          skipAheadMode: 'authorized_flow',
        },
      },
      {
        name: 'skip-ahead-check-question',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          payload: SINGLE_GAP_PAYLOAD,
          objectiveTitles: SHARED_TITLES,
          studyTargets: SHARED_STUDY_TARGETS,
          skipAheadMode: 'authorized_flow',
        },
        afterMount: async () => {
          await page.getByTestId('prerequisite-recovery-check-lead').click()
          await page.getByTestId('prerequisite-check-card').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'removed-source',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          payload: SOURCE_LOSS_PAYLOAD,
          objectiveTitles: SHARED_TITLES,
          reviewSourcesHref: '/app/learn/void-1/sources',
          enableLeave: true,
        },
      },
      {
        name: 'read-error',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          payload: { status: 'error' },
          enableRetry: true,
          enableLeave: true,
        },
      },
      {
        name: 'stale-conflict',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          payload: STALE_CONFLICT_PAYLOAD,
          enableReload: true,
          enableLeave: true,
        },
      },
      {
        name: 'already-admitted-resumable',
        options: {
          host: 'today',
          sessionTitle: 'Interpret a hazard ratio and its confidence interval',
          payload: {
            alreadyAdmitted: true,
            resumeHref: '/app/learn/void-1/session-active',
          },
          enableResumeCallback: true,
        },
      },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__prereqRecoveryTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), scenario.options)
          if (scenario.afterMount) await scenario.afterMount()

          const violations = await runAxeAudit(page)
          expect(violations, `${viewport.label} / ${theme} / ${scenario.name}`).toEqual([])

          // No horizontal overflow at desktop or 390px phone widths
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          expect(overflow, `overflow ${viewport.label} / ${theme} / ${scenario.name}`).toBeLessThanOrEqual(1)
        }
      }
    }
    expect(networkRequests).toEqual([])
  }, 60_000)

  it('enforces keyboard Tab trap, Escape dismiss, focus restoration, and Learn Standard #17 focus handoff on disabled buttons & scoped dialog errors', async () => {
    await page.setViewportSize({ width: 1280, height: 832 })
    await page.evaluate(() => window.__prereqRecoveryTest.setTheme('dark'))

    // 1. Modal Tab trap + immediate Shift+Tab from dialog heading (P1-2) + scoped dialog row error + focus handoff
    await page.evaluate(() => {
      const outerBefore = document.createElement('button')
      outerBefore.id = 'outer-chrome-before'
      outerBefore.type = 'button'
      outerBefore.textContent = 'Outer page chrome'
      document.body.prepend(outerBefore)
    })
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: THREE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      enableStudyCallback: true,
      studyDelayMs: 60,
      studyFails: true,
      skipAheadMode: 'authorized_load_fails',
    })

    const seeAllTrigger = page.getByTestId('prerequisite-recovery-see-all')
    await seeAllTrigger.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('prerequisite-see-all-dialog').waitFor({ state: 'visible' })

    // Initial focus is on the dialog heading (tabindex="-1") inside the dialog
    const insideAfterOpen = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement))
    })
    expect(insideAfterOpen).toBe(true)

    // P1-2: Pressing Shift+Tab IMMEDIATELY after opening "See all" must wrap to Done inside dialog, never escape to #outer-chrome-before
    await page.keyboard.press('Shift+Tab')
    const wrappedToDoneOnImmediateShiftTab = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
      return {
        inDialog: Boolean(dialog && document.activeElement && dialog.contains(document.activeElement)),
        testId: document.activeElement?.getAttribute('data-testid') ?? null,
        activeId: document.activeElement?.id ?? null,
      }
    })
    expect(wrappedToDoneOnImmediateShiftTab.inDialog).toBe(true)
    expect(wrappedToDoneOnImmediateShiftTab.testId).toBe('prerequisite-see-all-done')
    expect(wrappedToDoneOnImmediateShiftTab.activeId).not.toBe('outer-chrome-before')

    // Tab forward through the entire dialog and verify focus wraps strictly inside the dialog
    for (let step = 0; step < 18; step++) {
      await page.keyboard.press('Tab')
      const inDialog = await page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement) && document.activeElement !== document.body)
      })
      expect(inDialog, `Tab step ${step}`).toBe(true)
    }

    // Shift+Tab wraps backward strictly inside the dialog
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press('Shift+Tab')
      const inDialog = await page.evaluate(() => {
        const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement) && document.activeElement !== document.body)
      })
      expect(inDialog, `Shift+Tab step ${step}`).toBe(true)
    }

    // Trigger failing row action inside dialog -> while busy AND after failure, focus stays inside dialog (never document.body)
    const studyRow1 = page.getByTestId('prerequisite-see-all-study-1')
    await studyRow1.focus()
    await studyRow1.click()
    const duringBusyInDialog = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(duringBusyInDialog).toBe(true)

    // P1-2: Shift+Tab during busy handoff (when focus sits on dialogHeadingRef) also stays trapped inside dialog
    await page.keyboard.press('Shift+Tab')
    const duringBusyShiftTabInDialog = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement) && document.activeElement?.id !== 'outer-chrome-before')
    })
    expect(duringBusyShiftTabInDialog).toBe(true)

    await page.getByTestId('prerequisite-see-all-error').waitFor({ state: 'visible' })
    const afterErrorInDialog = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="prerequisite-see-all-dialog"]')
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(afterErrorInDialog).toBe(true)
    // Error never bleeds onto the underlying card
    expect(await page.getByTestId('prerequisite-recovery-card-error').count()).toBe(0)

    // Press Escape -> dialog closes, error clears, focus restores to "See all" trigger
    await page.keyboard.press('Escape')
    await page.getByTestId('prerequisite-see-all-dialog').waitFor({ state: 'detached' })
    expect(await page.getByTestId('prerequisite-recovery-card-error').count()).toBe(0)
    const restoredToTrigger = await page.evaluate(() =>
      document.activeElement?.getAttribute('data-testid') === 'prerequisite-recovery-see-all',
    )
    expect(restoredToTrigger).toBe(true)
    await page.evaluate(() => document.getElementById('outer-chrome-before')?.remove())

    // 2. Card disabled-button focus handoff during async Retry failure + Learn Standard #16 live region
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: { status: 'error' },
      enableRetry: true,
      retryDelayMs: 60,
      retryFails: true,
    })

    const retryBtn = page.getByTestId('prerequisite-recovery-retry')
    await retryBtn.focus()
    await retryBtn.click()
    const focusNotBodyDuringRetry = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="prerequisite-recovery"]')
      return Boolean(root && document.activeElement && root.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusNotBodyDuringRetry).toBe(true)

    await page.getByTestId('prerequisite-recovery-card-error').waitFor({ state: 'visible' })
    const focusRestoredAfterRetryFail = await page.evaluate(() =>
      document.activeElement?.getAttribute('data-testid') === 'prerequisite-recovery-retry',
    )
    expect(focusRestoredAfterRetryFail).toBe(true)

    // 3. P1-4: Focus moved outside component during async Retry is never stolen on settlement
    await page.evaluate(() => {
      const btn = document.createElement('button')
      btn.id = 'external-focus-target'
      btn.type = 'button'
      btn.textContent = 'External navigation'
      document.body.appendChild(btn)
    })
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: { status: 'error' },
      enableRetry: true,
      retryDelayMs: 80,
      retryFails: false,
    })
    await page.getByTestId('prerequisite-recovery-retry').focus()
    await page.getByTestId('prerequisite-recovery-retry').click()
    await page.locator('#external-focus-target').focus()
    await page.waitForTimeout(140)
    const externalFocusPreserved = await page.evaluate(() => document.activeElement?.id === 'external-focus-target')
    expect(externalFocusPreserved).toBe(true)
    await page.evaluate(() => document.getElementById('external-focus-target')?.remove())
  })

  it('runs authorized skip-ahead check end-to-end and fails closed when unauthorized', async () => {
    await page.setViewportSize({ width: 1280, height: 832 })
    await page.evaluate(() => {
      window.__prereqRecoveryTest.setTheme('dark')
      window.__prereqRecoveryTest.resetLog()
    })

    // Fail-closed when unauthorized controller object is supplied + unsafe study URLs
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: SINGLE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      studyTargets: { obj_ci: 'javascript:alert(1)' },
      skipAheadMode: 'unauthorized_object',
    })
    expect(await page.getByTestId('prerequisite-recovery-check-lead').count()).toBe(0)
    expect(await page.getByTestId('prerequisite-recovery-study-lead').count()).toBe(0)

    // Authorized 3-gap progression: pass #1 -> card moves to 2 of 3 -> pass #2 -> ready -> Start session
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: THREE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      studyTargets: SHARED_STUDY_TARGETS,
      skipAheadMode: 'authorized_flow',
      enableStartCallback: true,
    })

    await page.getByTestId('prerequisite-recovery-check-lead').focus()
    await page.getByTestId('prerequisite-recovery-check-lead').click()
    await page.getByTestId('prerequisite-check-card').waitFor({ state: 'visible' })
    // P1-3: focus lands inside the newly mounted check view (never drops to document.body)
    const focusInCheckOnOpen = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="prerequisite-check-card"]')
      return Boolean(card && document.activeElement && card.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusInCheckOnOpen).toBe(true)

    await page.getByTestId('prerequisite-check-answer').fill('Randomisation prevents selection bias by balancing confounders.')
    await page.getByTestId('prerequisite-check-confidence-4').click({ force: true })
    await page.getByTestId('prerequisite-check-submit').click()

    await page.getByTestId('prerequisite-recovery-passed-banner').waitFor({ state: 'visible' })
    // P1-3: after State 7 advance, focus lands inside the newly mounted blocker card (never document.body)
    const focusInCardAfterAdvance = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="prerequisite-recovery-card"]')
      return Boolean(card && document.activeElement && card.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusInCardAfterAdvance).toBe(true)
    expect(await page.getByTestId('prerequisite-recovery-caption').textContent()).toContain('Next topic to review · 2 of 3')
    expect(await page.getByTestId('prerequisite-recovery-lead-title').textContent()).toContain('Explain relative and absolute risk')

    // Pass second check -> admissionReady -> Start session triggers server retry/start
    await page.getByTestId('prerequisite-recovery-check-lead').click()
    await page.getByTestId('prerequisite-check-card').waitFor({ state: 'visible' })
    await page.getByTestId('prerequisite-check-answer').fill('Relative risk compares ratios; absolute risk is the raw difference.')
    await page.getByTestId('prerequisite-check-confidence-5').click({ force: true })
    await page.getByTestId('prerequisite-check-submit').click()

    await page.getByTestId('prerequisite-check-passed').waitFor({ state: 'visible' })
    // P1-3: after passing to State 6, focus lands inside the newly mounted passed card
    const focusInPassedCard = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="prerequisite-check-passed"]')
      return Boolean(card && document.activeElement && card.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusInPassedCard).toBe(true)
    expect(await runAxeAudit(page)).toEqual([])
    await page.getByTestId('prerequisite-recovery-start-session').click()
    const log = await page.evaluate(() => window.__prereqRecoveryTest.getLog())
    expect(log.checkSubmits).toHaveLength(2)
    expect(log.starts).toBe(1)

    // P1-3: clicking Back from check view hands focus cleanly to the restored blocker card heading
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: SINGLE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      skipAheadMode: 'authorized_flow',
    })
    await page.getByTestId('prerequisite-recovery-check-lead').click()
    await page.getByTestId('prerequisite-check-card').waitFor({ state: 'visible' })
    await page.getByTestId('prerequisite-check-back').click()
    await page.getByTestId('prerequisite-recovery-card').waitFor({ state: 'visible' })
    const focusAfterBack = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="prerequisite-recovery-card"]')
      return Boolean(card && document.activeElement && card.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusAfterBack).toBe(true)

    // Pending -> retryable -> unconfirmed check outcomes with 0 axe violations
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: SINGLE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      skipAheadMode: 'authorized_pending_unconfirmed',
    })
    await page.getByTestId('prerequisite-recovery-check-lead').click()
    await page.getByTestId('prerequisite-check-answer').fill('The interval shows likely reduction between 3% and 30%.')
    await page.getByTestId('prerequisite-check-confidence-3').click({ force: true })
    await page.getByTestId('prerequisite-check-submit').click()
    await page.getByTestId('prerequisite-check-pending').waitFor({ state: 'visible' })
    expect(await runAxeAudit(page)).toEqual([])

    await page.getByTestId('prerequisite-check-retry-result').click()
    await page.getByTestId('prerequisite-check-retryable').waitFor({ state: 'visible' })
    expect(await runAxeAudit(page)).toEqual([])

    await page.getByTestId('prerequisite-check-retry-result').click()
    await page.getByTestId('prerequisite-check-unconfirmed').waitFor({ state: 'visible' })
    expect(await page.getByTestId('prerequisite-check-unconfirmed').textContent()).toContain('Look again tomorrow morning.')
    expect(await runAxeAudit(page)).toEqual([])

    // Failed ("Not yet") check outcome with 0 axe violations
    await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
      host: 'today',
      sessionTitle: 'Interpret a hazard ratio and its confidence interval',
      payload: SINGLE_GAP_PAYLOAD,
      objectiveTitles: SHARED_TITLES,
      studyTargets: SHARED_STUDY_TARGETS,
      skipAheadMode: 'authorized_fail',
    })
    await page.getByTestId('prerequisite-recovery-check-lead').click()
    await page.getByTestId('prerequisite-check-answer').fill('It works for 82% of patients.')
    await page.getByTestId('prerequisite-check-confidence-2').click({ force: true })
    await page.getByTestId('prerequisite-check-submit').click()
    await page.getByTestId('prerequisite-check-failed').waitFor({ state: 'visible' })
    expect(await runAxeAudit(page)).toEqual([])
  })

  it('matches docs/design/learn-session-recovery/approved.html geometry, touch targets, surface separation, and mobile bottom-sheet / desktop modal behavior', async () => {
    const approvedHtmlPath = resolve('docs/design/learn-session-recovery/approved.html')
    expect(existsSync(approvedHtmlPath)).toBe(true)
    const approvedHtml = readFileSync(approvedHtmlPath, 'utf8')
    expect(approvedHtml).toContain('data-concept="see-all"')

    // Open approved.html in a reference page to verify live parity on surface separation, touch targets, and structure
    const refPage = await context.newPage()
    try {
      await refPage.setViewportSize({ width: 1280, height: 832 })
      await refPage.goto(pathToFileURL(approvedHtmlPath).href)
      await refPage.locator('main[data-ready="true"][data-concept="see-all"]').waitFor()

      const refCardMetrics = await refPage.evaluate(() => {
        const card = document.querySelector('#p-one figure:first-of-type .bg-card') as HTMLElement | null
        const primaryBtn = document.querySelector('#p-one figure:first-of-type button.bg-primary') as HTMLElement | null
        const checkCard = document.querySelector('#p-check figure:first-of-type [data-separation="card"]') as HTMLElement | null
        if (!card || !primaryBtn || !checkCard) return null
        return {
          cardRadius: getComputedStyle(card).borderRadius,
          primaryMinHeight: primaryBtn.getBoundingClientRect().height,
          checkCardBg: getComputedStyle(checkCard).backgroundColor,
          bodyBg: getComputedStyle(document.body).backgroundColor,
        }
      })
      expect(refCardMetrics).not.toBeNull()

      // Compare live PrerequisiteRecovery.vue in desktop dark mode
      await page.setViewportSize({ width: 1280, height: 832 })
      await page.evaluate(() => window.__prereqRecoveryTest.setTheme('dark'))
      await page.evaluate(opts => window.__prereqRecoveryTest.mount(opts), {
        host: 'today',
        sessionTitle: 'Interpret a hazard ratio and its confidence interval',
        voidTitle: 'Read and interpret clinical trial results',
        estimatedMinutes: 25,
        payload: THREE_GAP_PAYLOAD,
        objectiveTitles: SHARED_TITLES,
        studyTargets: SHARED_STUDY_TARGETS,
        skipAheadMode: 'authorized_flow',
      })

      const liveDesktopMetrics = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="prerequisite-recovery-card"]') as HTMLElement
        const studyBtn = document.querySelector('[data-testid="prerequisite-recovery-study-lead"]') as HTMLElement
        const checkBtn = document.querySelector('[data-testid="prerequisite-recovery-check-lead"]') as HTMLElement
        const seeAllBtn = document.querySelector('[data-testid="prerequisite-recovery-see-all"]') as HTMLElement
        return {
          cardRadius: getComputedStyle(card).borderRadius,
          cardBg: getComputedStyle(card).backgroundColor,
          bodyBg: getComputedStyle(document.body).backgroundColor,
          studyHeight: studyBtn.getBoundingClientRect().height,
          checkHeight: checkBtn.getBoundingClientRect().height,
          seeAllHeight: seeAllBtn.getBoundingClientRect().height,
        }
      })

      expect(liveDesktopMetrics.cardRadius).toBe(refCardMetrics!.cardRadius)
      expect(liveDesktopMetrics.cardBg).not.toBe(liveDesktopMetrics.bodyBg)
      expect(liveDesktopMetrics.studyHeight).toBeGreaterThanOrEqual(44)
      expect(liveDesktopMetrics.checkHeight).toBeGreaterThanOrEqual(44)
      expect(liveDesktopMetrics.seeAllHeight).toBeGreaterThanOrEqual(44)

      // Desktop "See all" dialog is centered (does not span full viewport width)
      await page.getByTestId('prerequisite-recovery-see-all').click()
      await page.getByTestId('prerequisite-see-all-dialog').waitFor({ state: 'visible' })
      const desktopDialogBox = await page.getByTestId('prerequisite-see-all-dialog').boundingBox()
      expect(desktopDialogBox).not.toBeNull()
      expect(desktopDialogBox!.width).toBeLessThanOrEqual(520)
      expect(desktopDialogBox!.x).toBeGreaterThan(200)

      // Mobile 390px "See all" dialog renders as a bottom sheet anchored to bottom edge
      await page.setViewportSize({ width: 390, height: 844 })
      const mobileDialogBox = await page.getByTestId('prerequisite-see-all-dialog').boundingBox()
      expect(mobileDialogBox).not.toBeNull()
      expect(mobileDialogBox!.width).toBeGreaterThanOrEqual(388)
      expect(Math.abs((mobileDialogBox!.y + mobileDialogBox!.height) - 844)).toBeLessThanOrEqual(2)

      // Mobile 320px narrow width check: zero horizontal overflow
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 320, height: 640 })
      const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(narrowOverflow).toBeLessThanOrEqual(1)
    }
    finally {
      await refPage.close()
    }
  })
})
