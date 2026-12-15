// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  type AudioMilestoneLecture,
  type AudioMilestoneQuotaInput,
  type M3BillingEntitlementSnapshot,
  type MaintenanceDrillCandidate,
} from '../../../shared/learn-m4-multimodal-voids'

interface MountStudioOptions {
  enabled?: boolean
  checkingAccess?: boolean
  showBackAction?: boolean
  audioLecture?: unknown
  audioChapters?: unknown
  slideGuide?: unknown
  activeViewingLesson?: unknown
  drillItems?: unknown
  quotaInput?: AudioMilestoneQuotaInput | null
  withdrawnCanonicalUrls?: string[] | null
  subjectTitle?: string | null
  milestoneTitle?: string | null
  initialMode?: 'audio' | 'slides' | 'drill'
  nowMs?: number
  playbackTickMs?: number
}

declare global {
  interface Window {
    __m4MultimodalStudioTest: {
      mount: (options: MountStudioOptions) => void
      updateProps: (patch: MountStudioOptions) => void
      unmount: () => void
      setTheme: (theme: 'dark' | 'light') => void
    }
  }
}

const BUILD_HARNESS_SCRIPT = `
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ENTRY_SPEC = 'virtual:m4-multimodal-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m4-multimodal-browser-entry.js'
const CSS_SPEC = 'virtual:m4-multimodal-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m4-multimodal-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import MultimodalStudioQuietVoidFolio from '~/components/learn-v2/multimodal/MultimodalStudioQuietVoidFolio.vue'

let activeApp = null
let activeState = null

window.__m4MultimodalStudioTest = {
  setTheme(theme) {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.classList.toggle('light', theme === 'light')
    root.style.colorScheme = theme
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
      showBackAction: options.showBackAction ?? false,
      audioLecture: options.audioLecture ?? null,
      audioChapters: options.audioChapters ?? null,
      slideGuide: options.slideGuide ?? null,
      activeViewingLesson: options.activeViewingLesson ?? null,
      drillItems: options.drillItems ?? null,
      quotaInput: options.quotaInput ?? null,
      withdrawnCanonicalUrls: options.withdrawnCanonicalUrls ?? null,
      subjectTitle: options.subjectTitle ?? 'Probability & Bayesian Reasoning',
      milestoneTitle: options.milestoneTitle ?? 'Milestone 2 · Updating Priors Under Base-Rate Shifts',
      initialMode: options.initialMode ?? 'audio',
      nowMs: options.nowMs ?? 1765800000000,
      playbackTickMs: options.playbackTickMs ?? 250,
    })

    activeApp = createApp({
      render: () => h(MultimodalStudioQuietVoidFolio, {
        enabled: activeState.enabled,
        checkingAccess: activeState.checkingAccess,
        showBackAction: activeState.showBackAction,
        audioLecture: activeState.audioLecture,
        audioChapters: activeState.audioChapters,
        slideGuide: activeState.slideGuide,
        activeViewingLesson: activeState.activeViewingLesson,
        drillItems: activeState.drillItems,
        quotaInput: activeState.quotaInput,
        withdrawnCanonicalUrls: activeState.withdrawnCanonicalUrls,
        subjectTitle: activeState.subjectTitle,
        milestoneTitle: activeState.milestoneTitle,
        initialMode: activeState.initialMode,
        nowMs: activeState.nowMs,
        playbackTickMs: activeState.playbackTickMs,
      }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('Multimodal Studio harness not mounted')
    if (patch.enabled !== undefined) activeState.enabled = patch.enabled
    if (patch.checkingAccess !== undefined) activeState.checkingAccess = patch.checkingAccess
    if (patch.showBackAction !== undefined) activeState.showBackAction = patch.showBackAction
    if (patch.audioLecture !== undefined) activeState.audioLecture = patch.audioLecture
    if (patch.audioChapters !== undefined) activeState.audioChapters = patch.audioChapters
    if (patch.slideGuide !== undefined) activeState.slideGuide = patch.slideGuide
    if (patch.activeViewingLesson !== undefined) activeState.activeViewingLesson = patch.activeViewingLesson
    if (patch.drillItems !== undefined) activeState.drillItems = patch.drillItems
    if (patch.quotaInput !== undefined) activeState.quotaInput = patch.quotaInput
    if (patch.withdrawnCanonicalUrls !== undefined) activeState.withdrawnCanonicalUrls = patch.withdrawnCanonicalUrls
    if (patch.subjectTitle !== undefined) activeState.subjectTitle = patch.subjectTitle
    if (patch.milestoneTitle !== undefined) activeState.milestoneTitle = patch.milestoneTitle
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
      name: 'virtual-m4-multimodal-browser-harness',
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
      name: 'M4MultimodalBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') {
  throw new Error('Failed to build M4 multimodal browser harness JS chunk')
}
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const BASE_NOW_MS = 1_765_800_000_000
const SOURCE_URL_1 = 'https://openstax.org/details/books/introductory-statistics-2e'
const SOURCE_URL_2 = 'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022'

const STUDIO_ENTITLEMENT: M3BillingEntitlementSnapshot = {
  policyVersion: 'learn-v2.m3-billing.v1',
  effectiveTier: 'studio',
  displayName: 'Studio',
  subscriptionStatus: 'active',
  reason: 'paid_active',
  isPaidActive: true,
  provider: 'stripe',
  billingInterval: 'monthly',
  cancelAtPeriodEnd: false,
  currentPeriodEndAt: BASE_NOW_MS + 30 * 86_400_000,
  evaluatedAt: BASE_NOW_MS,
  maxActiveSubjects: null,
  effectivePortfolioSubjectCeiling: 64,
  dailyHostedTutorTurns: 300,
  allowedHarnessLanes: ['web_open_weight', 'budds_bridge', 'remote_mcp', 'byok_openrouter'],
  managedFrontierReasoningAllowed: true,
  audioOverviewsAllowed: true,
  oralDefensePacksAllowed: true,
}

const QUOTA_ACTIVE: AudioMilestoneQuotaInput = {
  entitlement: STUDIO_ENTITLEMENT,
  requestedDurationMinutes: 9,
  studioIncludedMinutesLimit: 120,
  studioMinutesUsedThisPeriod: 36,
  mediaPackRemainingMinutes: 0,
}

const QUOTA_EXCEEDED: AudioMilestoneQuotaInput = {
  entitlement: STUDIO_ENTITLEMENT,
  requestedDurationMinutes: 9,
  studioIncludedMinutesLimit: 120,
  studioMinutesUsedThisPeriod: 120,
  mediaPackRemainingMinutes: 0,
}

const SAMPLE_AUDIO_T0: AudioMilestoneLecture = {
  contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  mode: 'audio_milestone_lecture',
  lectureId: 'lec-bayes-m2',
  subjectId: 'subj-probability',
  milestoneId: 'ms-base-rate',
  title: 'Why Rare Base Rates Outweigh High Test Sensitivity',
  summary: 'Two-host grounded walkthrough connecting prior prevalence, Bayes odds form, and sequential evidence updates from your verified sources.',
  conceptIds: ['base-rate-dominance', 'bayes-odds-form', 'specificity-leverage', 'sequential-updating'],
  provenanceTier: 'T0',
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: SOURCE_URL_1,
      license: 'CC-BY-4.0',
      attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
    },
    {
      canonicalUrl: SOURCE_URL_2,
      license: 'CC-BY-4.0',
      attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
    },
  ],
  targetDurationMinutes: 9,
  hostFormat: 'two_host_grounded',
  awardsMastery: false,
  audioUrl: 'https://media.budds.example.org/audio/bayes-m2.mp3',
  transcriptSegments: [
    {
      segmentIndex: 0,
      speaker: 'host_a',
      startSeconds: 0,
      endSeconds: 52,
      text: 'Suppose a screening test catches 95% of true cases and only raises a false alarm 5% of the time.',
      citedSourceUrls: [SOURCE_URL_1],
    },
    {
      segmentIndex: 1,
      speaker: 'host_b',
      startSeconds: 52,
      endSeconds: 105,
      text: 'At 1% prevalence, the 99 unaffected people generate nearly five times as many false alarms as true positives.',
      citedSourceUrls: [SOURCE_URL_1],
    },
    {
      segmentIndex: 2,
      speaker: 'host_a',
      startSeconds: 105,
      endSeconds: 210,
      text: 'Rewriting Bayes rule in odds form exposes the exact trade-off: posterior odds equal prior odds multiplied by the likelihood ratio.',
      citedSourceUrls: [SOURCE_URL_2],
    },
    {
      segmentIndex: 3,
      speaker: 'host_b',
      startSeconds: 210,
      endSeconds: 315,
      text: 'Cutting the false-alarm rate from 5% to 1% lifts the likelihood ratio fivefold from 19 to 95.',
      citedSourceUrls: [SOURCE_URL_1, SOURCE_URL_2],
    },
  ],
}

const SAMPLE_AUDIO_CHAPTERS = [
  { id: 'ch-1', title: 'The base-rate puzzle', startSeconds: 0, endSeconds: 105 },
  { id: 'ch-2', title: 'Reading Bayes in odds form', startSeconds: 105, endSeconds: 210 },
  { id: 'ch-3', title: 'Specificity leverage on rare events', startSeconds: 210, endSeconds: 315 },
]

const SAMPLE_SLIDE_GUIDE = {
  contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  guideId: 'guide-bayes-m2',
  title: 'Visual Guide to Bayesian Prior Updating',
  summary: 'Conceptual slides connecting prior prevalence, odds multiplication, and conditional independence.',
  provenanceTier: 'T0',
  rightsDependent: true,
  sourceDependencies: [
    {
      canonicalUrl: SOURCE_URL_1,
      license: 'CC-BY-4.0',
      attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
    },
    {
      canonicalUrl: SOURCE_URL_2,
      license: 'CC-BY-4.0',
      attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
    },
  ],
  awardsMastery: false,
  slides: [
    {
      slideId: 'slide-1',
      shortTitle: 'Odds & likelihood ratio',
      title: 'Odds Form of Bayes Rule & Likelihood Ratios',
      focalHeading: 'Multiplicative odds update',
      focalExpression: 'Posterior Odds = Prior Odds x [ P(E | H) / P(E | not-H) ]',
      diagramItems: [
        { id: 'd-1', label: '1. Prior odds', value: '1 : 99', detail: 'P(H) = 1.0%', emphasis: 'neutral' },
        { id: 'd-2', label: '2. Likelihood ratio', value: 'LR = 19.0', detail: '0.95 / 0.05', emphasis: 'secondary' },
        { id: 'd-3', label: '3. Posterior odds', value: '19 : 99', detail: 'P(H | E) ~ 16.1%', emphasis: 'primary' },
      ],
      takeaways: [
        'Posterior Odds = Prior Odds x Likelihood Ratio, where LR = P(E | H) / P(E | not-H).',
        'A 1:99 prior updated by LR = 19 yields 19:99 odds, converting to ~16.1%.',
      ],
      speakerNotes: 'Odds form turns normalization into a single multiplication, separating test quality cleanly from base rate.',
      fallbackText: 'Posterior Odds = Prior Odds (1 : 99) multiplied by Likelihood Ratio (19) equals 19 : 99, converting to 16.1%.',
      citedSourceUrls: [SOURCE_URL_2],
    },
    {
      slideId: 'slide-2',
      shortTitle: 'Specificity leverage',
      title: 'Why False-Positive Rate Dominates Rare-Event Precision',
      focalHeading: 'Comparing specificity vs. sensitivity gains',
      diagramItems: [
        { id: 'd-4', label: '5% false alarm', value: '16.1%', detail: 'Baseline posterior', emphasis: 'neutral' },
        { id: 'd-5', label: '1% false alarm', value: '49.0%', detail: 'LR rises 5x to 95', emphasis: 'primary' },
      ],
      takeaways: [
        'Reducing false alarms from 5% to 1% lifts LR from 19 to 95 and posterior to 49.0%.',
        'Raising sensitivity from 95% to 99% nudges posterior only to 16.7%.',
      ],
      speakerNotes: 'When unaffected cases dominate the denominator, shrinking false positives drives the largest precision gain.',
      fallbackText: 'At 1% prior, lowering false alarms from 5% to 1% raises posterior probability from 16.1% to 49.0%.',
      citedSourceUrls: [SOURCE_URL_1, SOURCE_URL_2],
    },
  ],
}

const SAMPLE_DRILL_CARDS: Array<{ card: MaintenanceDrillCandidate, conceptLabel: string, explanation: string }> = [
  {
    card: {
      contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
      mode: 'maintenance_drill',
      cardId: 'card-base-rate',
      conceptId: 'base-rate-dominance',
      masteryRung: 'retained',
      evidenceAvailability: 'available',
      prompt: 'Why can a 95%-sensitive test still yield fewer than 1 in 5 true positives when applied to a 1% prevalence population?',
      estimatedSeconds: 40,
      dueAtMs: BASE_NOW_MS - 7_200_000,
      stabilityDays: 6,
      easeFactor: 2.5,
      repetitions: 1,
      intervalDays: 1,
      provenanceTier: 'T0',
      rightsDependent: true,
      sourceDependencies: [
        {
          canonicalUrl: SOURCE_URL_1,
          license: 'CC-BY-4.0',
          attribution: 'OpenStax Introductory Statistics 2e — Section 3.3 Bayes Rule',
        },
      ],
      awardsMastery: false,
    },
    conceptLabel: 'Base-rate dominance',
    explanation: 'Because 99% of tested cases do not have the condition, a 5% false-alarm rate generates ~49.5 false alarms per 1,000 people versus ~9.5 true positives.',
  },
  {
    card: {
      contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
      mode: 'maintenance_drill',
      cardId: 'card-odds-form',
      conceptId: 'bayes-odds-form',
      masteryRung: 'independent',
      evidenceAvailability: 'available',
      prompt: 'In odds form, how do prior odds of 1:99 change after observing evidence with a likelihood ratio of 19?',
      estimatedSeconds: 45,
      dueAtMs: BASE_NOW_MS - 3_600_000,
      stabilityDays: 6,
      easeFactor: 2.4,
      repetitions: 2,
      intervalDays: 6,
      provenanceTier: 'T0',
      rightsDependent: true,
      sourceDependencies: [
        {
          canonicalUrl: SOURCE_URL_2,
          license: 'CC-BY-4.0',
          attribution: 'MIT OpenCourseWare 18.05 — Odds Form & Likelihood Ratios',
        },
      ],
      awardsMastery: false,
    },
    conceptLabel: 'Bayes odds form',
    explanation: 'Multiply prior odds directly by the likelihood ratio: (1:99) x 19 = 19:99, giving posterior probability 19 / 118 or ~16.1%.',
  },
]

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
      '[data-testid="multimodal-quiet-void-folio"] button, [data-testid="multimodal-quiet-void-folio"] input, [data-testid="multimodal-quiet-void-folio"] summary',
    ))
    return controls.map(el => ({
      tag: el.tagName.toLowerCase(),
      testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 28) ?? '',
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    }))
  })
}

describe('M4-05C Multimodal Studio real Chromium + WCAG 2.1 AA + Quiet Void Folio verification', () => {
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
  <title>M4-05C Multimodal Studio Quiet Void Folio verification</title>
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
    const initialized = await page.evaluate(() => Boolean(window.__m4MultimodalStudioTest))
    expect(initialized).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, >= 44px touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const screenshotDir = process.env.M4_STUDIO_SCREENSHOT_DIR
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true })
    }

    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const baseMount: MountStudioOptions = {
      audioLecture: SAMPLE_AUDIO_T0,
      audioChapters: SAMPLE_AUDIO_CHAPTERS,
      slideGuide: SAMPLE_SLIDE_GUIDE,
      drillItems: SAMPLE_DRILL_CARDS,
      quotaInput: QUOTA_ACTIVE,
      subjectTitle: 'Probability & Bayesian Reasoning',
      milestoneTitle: 'Milestone 2 · Updating Priors Under Base-Rate Shifts',
    }

    const scenarios: Array<{
      name: string
      options: MountStudioOptions
      afterMount?: () => Promise<void>
      captureScreenshot?: boolean
    }> = [
      {
        name: 'audio-brief-active',
        options: { ...baseMount, initialMode: 'audio' },
        captureScreenshot: true,
      },
      {
        name: 'audio-brief-quota-exceeded',
        options: { ...baseMount, initialMode: 'audio', quotaInput: QUOTA_EXCEEDED },
      },
      {
        name: 'audio-brief-pending-access',
        options: { ...baseMount, initialMode: 'audio', checkingAccess: true },
      },
      {
        name: 'audio-brief-suppressed',
        options: {
          ...baseMount,
          initialMode: 'audio',
          withdrawnCanonicalUrls: [SOURCE_URL_1, SOURCE_URL_2],
        },
        captureScreenshot: true,
      },
      {
        name: 'slide-guide-visual',
        options: { ...baseMount, initialMode: 'slides' },
        captureScreenshot: true,
      },
      {
        name: 'slide-guide-text-fallback',
        options: { ...baseMount, initialMode: 'slides' },
        afterMount: async () => {
          await page.getByTestId('multimodal-slide-fallback-toggle').click()
          await page.getByTestId('multimodal-slide-text-fallback').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'maintenance-drill-revealed',
        options: { ...baseMount, initialMode: 'drill' },
        afterMount: async () => {
          await page.getByTestId('multimodal-drill-reveal').click()
          await page.getByTestId('multimodal-drill-revealed').waitFor({ state: 'visible' })
        },
        captureScreenshot: true,
      },
      {
        name: 'worst-case-long-copy',
        options: {
          ...baseMount,
          initialMode: 'audio',
          subjectTitle: 'Applied Mathematical Statistics, Stochastic Processes & Bayesian Diagnostic Reasoning',
          milestoneTitle: 'Milestone 4 · Evaluating Posterior Calibration Across Extreme Rare-Prevalence Regimes & Sequential Evidence Chains',
        },
      },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m4MultimodalStudioTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m4MultimodalStudioTest.mount(opts), scenario.options)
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

          if (scenario.name === 'audio-brief-active') {
            const activeAudioAudit = await page.evaluate(() => {
              const el = document.querySelector('[data-testid="multimodal-audio-element"]')
              return {
                exists: Boolean(el),
                preload: el?.getAttribute('preload') ?? null,
                src: el?.getAttribute('src') ?? null,
              }
            })
            expect(activeAudioAudit.exists).toBe(true)
            expect(activeAudioAudit.preload).toBe('none')
            expect(activeAudioAudit.src).toBe('https://media.budds.example.org/audio/bayes-m2.mp3')
          }

          if (scenario.name === 'audio-brief-quota-exceeded' || scenario.name === 'audio-brief-pending-access') {
            const blockedAudioAudit = await page.evaluate(() => {
              const el = document.querySelector('[data-testid="multimodal-audio-element"]')
              return {
                src: el?.getAttribute('src') ?? null,
                html: document.body.innerHTML,
              }
            })
            expect(blockedAudioAudit.src).toBeNull()
            expect(blockedAudioAudit.html).not.toContain('media.budds.example.org')
          }

          if (scenario.name === 'audio-brief-suppressed') {
            const suppressedAudit = await page.evaluate(() => ({
              title: document.querySelector('[data-testid="multimodal-suppression-title"]')?.textContent?.trim() ?? '',
              notice: document.querySelector('[data-testid="multimodal-suppression-notice"]')?.textContent?.trim() ?? '',
              bodyText: document.body.textContent ?? '',
              bodyHtml: document.body.innerHTML,
              audioFrameCount: document.querySelectorAll('[data-testid="multimodal-audio-frame"]').length,
              audioElementCount: document.querySelectorAll('[data-testid="multimodal-audio-element"]').length,
              sourcesCount: document.querySelectorAll('[data-testid="multimodal-audio-sources"]').length,
            }))
            expect(suppressedAudit.title).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.audio_milestone_lecture)
            expect(suppressedAudit.notice).toBe(MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.audio_milestone_lecture)
            expect(suppressedAudit.audioFrameCount).toBe(0)
            expect(suppressedAudit.audioElementCount).toBe(0)
            expect(suppressedAudit.sourcesCount).toBe(0)
            expect(suppressedAudit.bodyText).not.toContain('Why Rare Base Rates Outweigh High Test Sensitivity')
            expect(suppressedAudit.bodyText).not.toContain('Suppose a screening test catches')
            expect(suppressedAudit.bodyHtml).not.toContain('media.budds.example.org')
          }

          if (screenshotDir && scenario.captureScreenshot) {
            await page.screenshot({
              path: resolve(screenshotDir, `${viewport.label}-${theme}-${scenario.name}.png`),
              fullPage: true,
            })
          }
        }
      }
    }

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    expect(networkRequests).toEqual([])
  }, 120_000)

  it('matches Concept 1 Quiet Void Folio geometry and preserves keyboard focus across swaps, drill rating, and live suppression', async () => {
    await page.setViewportSize({ width: 1200, height: 860 })
    await page.evaluate(() => window.__m4MultimodalStudioTest.setTheme('dark'))
    await page.evaluate(opts => window.__m4MultimodalStudioTest.mount(opts), {
      audioLecture: SAMPLE_AUDIO_T0,
      audioChapters: SAMPLE_AUDIO_CHAPTERS,
      slideGuide: SAMPLE_SLIDE_GUIDE,
      drillItems: SAMPLE_DRILL_CARDS,
      quotaInput: QUOTA_ACTIVE,
      initialMode: 'audio',
    })

    const metrics = await page.evaluate(() => {
      const frame = document.querySelector('[data-testid="multimodal-audio-frame"]') as HTMLElement
      const dock = document.querySelector('[data-testid="multimodal-audio-dock"]') as HTMLElement
      return {
        frameWidth: Math.round(frame.getBoundingClientRect().width),
        frameBg: getComputedStyle(frame).backgroundColor,
        dockBg: getComputedStyle(dock).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        tablistCount: document.querySelectorAll('[role="tablist"]').length,
      }
    })

    // Centered <= 780px single-column Quiet Void Folio frame, card frame vs background dock, zero tablist
    expect(metrics.frameWidth).toBeLessThanOrEqual(780)
    expect(metrics.frameWidth).toBeGreaterThanOrEqual(680)
    expect(metrics.frameBg).not.toBe(metrics.bodyBg)
    expect(metrics.dockBg).toBe(metrics.bodyBg)
    expect(metrics.tablistCount).toBe(0)

    // Keyboard ArrowRight / ArrowLeft stepping scoped to Slide Guide pane (never hijacks mode switcher)
    await page.getByTestId('multimodal-mode-slides').click()
    await page.getByTestId('multimodal-slides-frame').waitFor({ state: 'visible' })
    await page.keyboard.press('ArrowRight')
    expect(await page.getByTestId('multimodal-slide-counter').textContent()).toContain('Slide 1 of 2')
    await page.getByTestId('multimodal-slides-pane').focus()
    await page.keyboard.press('ArrowRight')
    expect(await page.getByTestId('multimodal-slide-counter').textContent()).toContain('Slide 2 of 2')
    await page.keyboard.press('ArrowLeft')
    expect(await page.getByTestId('multimodal-slide-counter').textContent()).toContain('Slide 1 of 2')

    // Maintenance Drill keyboard reveal -> focus moves to Good button -> rating advances cleanly to Reveal on card 2
    await page.getByTestId('multimodal-mode-drill').click()
    const revealBtn = page.getByTestId('multimodal-drill-reveal')
    await revealBtn.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('multimodal-drill-revealed').waitFor({ state: 'visible' })
    const activeAfterReveal = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(activeAfterReveal).toBe('multimodal-drill-rate-good')

    await page.keyboard.press('Enter')
    expect(await page.getByTestId('multimodal-drill-counter').textContent()).toContain('Card 2 of 2')
    const activeAfterRate = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(activeAfterRate).toBe('multimodal-drill-reveal')

    // Mid-session live canonical rights withdrawal hands focus cleanly to suppression heading (never document.body)
    await page.evaluate(() => window.__m4MultimodalStudioTest.updateProps({
      withdrawnCanonicalUrls: [
        'https://openstax.org/details/books/introductory-statistics-2e',
        'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022',
      ],
    }))
    await page.getByTestId('multimodal-suppressed-panel').waitFor({ state: 'visible' })
    const focusAfterSuppression = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="multimodal-suppressed-panel"]')
      return Boolean(panel && document.activeElement && panel.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusAfterSuppression).toBe(true)
  }, 60_000)
})
