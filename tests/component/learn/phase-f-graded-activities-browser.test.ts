// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { checkLayout } from '../../../scripts/design-capture-checks.mjs'

interface BrowserScenarioOptions {
  format: 'keyed' | 'numeric'
  mode: 'standard' | 'test_only'
  preset:
    | 'delivered'
    | 'resumed'
    | 'invalid'
    | 'pending'
    | 'passed'
    | 'review'
    | 'assisted'
    | 'excluded'
    | 'already'
    | 'retry'
    | 'unavailable'
    | 'access_denied'
    | 'worst_case'
}

declare global {
  interface Window {
    __phaseFBrowserTest: {
      mountScenario: (options: BrowserScenarioOptions) => Promise<void>
      setTheme: (theme: 'dark' | 'light') => void
      unmount: () => void
      getEvents: () => string[]
    }
  }
}

const ORIGIN = 'https://phase-f-study-bench.invalid/'
const CAPTURE_DIR = process.env.PHASE_F_CAPTURE_DIR?.trim() || ''

const BUILD_HARNESS_SCRIPT = `
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ENTRY_SPEC = 'virtual:phase-f-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:phase-f-browser-entry.js'
const CSS_SPEC = 'virtual:phase-f-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:phase-f-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, nextTick } from 'vue'
import PhaseFGradedActivityEntry from '~/components/learn-v2/graded-activities/PhaseFGradedActivityEntry.vue'
import { buildLocalDraftStorageKey, writePhaseFLocalDraft } from '~/utils/learn-phase-f-graded-activity'

const OPP_ID = 'opp_browser_f_001'
const GRANT_ID = 'exp_grant_browser_001'
const SUB_ID = 'resp_browser_001'
const DIGEST = 'sha256:' + 'a'.repeat(64)
const ACCEPTED_AT = Date.UTC(2026, 11, 15, 10, 42, 0)
const COMMITTED_AT = Date.UTC(2026, 11, 15, 10, 42, 6)

const KEYED_OPTIONS = [
  { optionId: 'opt_srv_a', text: 'Heat raises collision frequency for both, while at 80 °C Enzyme B loses the folded active-site shape needed to bind substrate.' },
  { optionId: 'opt_srv_b', text: 'Enzyme B consumes all available substrate at 40 °C before the 80 °C assay interval begins.' },
  { optionId: 'opt_srv_c', text: 'At 80 °C, covalent peptide bonds in Enzyme B split apart immediately into separate amino acids.' },
  { optionId: 'opt_srv_d', text: 'Higher temperature raises water viscosity around Enzyme B, blocking substrate diffusion into the active site.' },
]

const WORST_CASE_OPTIONS = [
  { optionId: 'opt_wc_1', text: 'VeryLongUnbreakableEnzymeIdentifier_Thermophilus_Aquaticus_CatalyticDomain_Variant_2026_SuperLongToken_WithoutSpaces destabilizes non-covalent hydrogen bonds above its thermal threshold.' },
  { optionId: 'opt_wc_2', text: '酵素活性の低下は高温による立体構造の変化によるものです — conformational shift in the binding cleft.' },
  { optionId: 'opt_wc_3', text: 'X' },
  { optionId: 'opt_wc_4', text: 'Standard substrate depletion before assay start across extended multi-hour kinetics trials.' },
]

const KEYED_STIMULUS = [
  'Two enzymes are tested in parallel at 40 °C and 80 °C with excess substrate. Enzyme A comes from a hot-spring bacterium (active range up to 85 °C). Enzyme B comes from human liver cells (active range near 37 °C).',
  'Temperatures tested: 40 °C and 80 °C (excess substrate)',
  'Enzyme A (hot-spring bacterium): Active range up to 85 °C',
  'Enzyme B (human liver): Active range near 37 °C',
].join(String.fromCharCode(10))

const NUMERIC_STIMULUS = [
  'During a steady-state enzyme assay with saturating substrate, product concentration rises linearly from 14.0 mmol/L at t = 0 min to 38.0 mmol/L at t = 6 min.',
  'Starting concentration (t = 0 min): 14.0 mmol/L',
  'Ending concentration (t = 6 min): 38.0 mmol/L',
  'Elapsed interval: 6 min (linear steady state)',
].join(String.fromCharCode(10))

const NUMERIC_TABLE_STIMULUS = [
  'Steady-state enzyme assay measurements across temperature intervals:',
  '| Interval | Start | End | Condition |',
  '| --- | --- | --- | --- |',
  '| 0 to 6 min | 14.0 mmol/L | 38.0 mmol/L | Excess substrate |',
  '| 6 to 12 min | 38.0 mmol/L | 62.0 mmol/L | Linear plateau |',
].join(String.fromCharCode(10))

function baseWork(format, feedbackCodes, opts = {}) {
  const payload = format === 'keyed'
    ? { kind: 'keyed', keys: ['opt_srv_a'] }
    : { kind: 'numeric', value: 4, unit: 'mmol/L per min' }
  return {
    version: 'learn-v2.assessment-disclosure.v1',
    submissionId: SUB_ID,
    acceptedAt: ACCEPTED_AT,
    assistanceSnapshot: {
      policyVersion: 'learn-v2.assistance.session-wide.v1',
      state: 'unassisted',
      assistanceRevision: 0,
      substantiveHintUsedAt: null,
      answerRevealedAt: null,
      priorExposure: 'prospectively_unexposed',
      outsideHelp: 'not_reported',
      pasteObserved: false,
      focusLossObserved: false,
      instrumentationVersion: 'learn-v2.instrumentation.v1',
      instrumentationProvenance: 'today.v1',
    },
    validitySnapshot: {
      policyVersion: 'learn-v2.assessment-validity.v1',
      status: opts.excluded ? 'excluded' : 'valid',
      measurementEligible: !opts.excluded,
      masteryEligible: !opts.excluded,
      exclusionReasons: opts.excluded ? ['evidence_unavailable'] : [],
    },
    currentEligibility: opts.excluded ? 'excluded' : 'eligible',
    body: opts.excluded
      ? { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' }
      : { bodyAvailability: 'available', payload },
    result: feedbackCodes
      ? {
          attemptId: 'attempt_browser_1',
          scorePercent: feedbackCodes.includes('pass') ? 100 : 40,
          thresholdPercent: 80,
          scoreCommittedAt: COMMITTED_AT,
          feedbackCodes,
        }
      : null,
  }
}

let activeApp = null
let events = []

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

window.__phaseFBrowserTest = {
  setTheme(theme) {
    const r = document.documentElement
    r.classList.toggle('dark', theme === 'dark')
    r.classList.toggle('light', theme === 'light')
    r.style.colorScheme = theme
  },
  getEvents() {
    return [...events]
  },
  unmount() {
    if (activeApp) {
      activeApp.unmount()
      activeApp = null
    }
    const el = document.getElementById('app')
    if (el) el.innerHTML = ''
  },
  async mountScenario(options) {
    window.__phaseFBrowserTest.unmount()
    events = []
    window.sessionStorage.clear()

    const { format, mode, preset } = options
    const isWorstCase = preset === 'worst_case'
    const isKeyed = format === 'keyed'
    const deliveryOptions = isKeyed ? (isWorstCase ? WORST_CASE_OPTIONS : KEYED_OPTIONS) : null

    if (preset === 'resumed') {
      const key = buildLocalDraftStorageKey(OPP_ID, GRANT_ID, DIGEST)
      writePhaseFLocalDraft(key, {
        format,
        selectedOptionId: isKeyed ? 'opt_srv_c' : null,
        numericText: isKeyed ? '' : '3.8',
        savedAt: ACCEPTED_AT,
      })
    }

    let scoreCallCount = 0
    const isSealedPreset = ['pending', 'passed', 'review', 'assisted', 'excluded', 'retry'].includes(preset)
    const phaseForPreset =
      preset === 'pending' ? 'scoring_pending'
      : preset === 'passed' ? 'scored_pass'
      : preset === 'review' ? 'scored_fail'
      : preset === 'assisted' ? 'scored_pass'
      : preset === 'excluded' ? 'invalid'
      : preset === 'retry' ? 'retryable_failure'
      : 'test_open'

    const feedbackCodesForPreset =
      preset === 'passed' ? ['pass']
      : preset === 'review' ? ['needs_review']
      : preset === 'assisted' ? ['assisted_result']
      : preset === 'excluded' ? ['excluded_result']
      : null

    const client = {
      async grantAssessmentDelivery() {
        return { version: 'learn-v2.public-api.v1', status: 'granted', assessmentOpportunityId: OPP_ID, deliveryGrantId: GRANT_ID, revision: 2, phase: 'test_open' }
      },
      async getAssessmentState() {
        if (preset === 'unavailable') {
          return { version: 'learn-v2.public-api.v1', status: 'unavailable', reasonCodes: ['outside_window'] }
        }
        if (preset === 'access_denied') {
          return { version: 'learn-v2.public-api.v1', status: 'disabled', reasonCodes: ['disabled'] }
        }
        const resolvedPhase = preset === 'retry' && scoreCallCount >= 2 ? 'scored_pass' : phaseForPreset
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          assessmentOpportunityId: OPP_ID,
          revision: isSealedPreset ? 3 : 2,
          phase: resolvedPhase,
          submissionId: isSealedPreset ? SUB_ID : null,
          capabilities: {
            version: 'learn-v2.assessment-capabilities.v1',
            status: 'available',
            canDeliver: false,
            canSubmit: !isSealedPreset,
            canRequestAssistance: isSealedPreset,
            canTeachSeparateCase: isSealedPreset,
            canReadFeedback: preset === 'passed' || preset === 'review' || preset === 'assisted' || (preset === 'retry' && scoreCallCount >= 2),
            reasonCodes: [],
          },
        }
      },
      async getAssessment() {
        return {
          status: 'delivered',
          version: 'learn-v2.assessment-disclosure.v1',
          assessmentOpportunityId: OPP_ID,
          deliveryGrantId: GRANT_ID,
          identity: { kind: 'measurement', itemId: 'item_b_1', itemRevision: 1, promptDigest: DIGEST },
          phase: phaseForPreset,
          prompt: isKeyed
            ? (isWorstCase
              ? 'When VeryLongUnbreakableAssayCondition_TemperatureRamp_40C_to_80C_WithoutAnyWordBreaks shifts abruptly, which molecular mechanism explains divergent catalytic velocity?'
              : 'When the assay moves from 40 °C to 80 °C, which explanation accounts for Enzyme A speeding up while Enzyme B drops near zero?')
            : 'Calculate the average reaction rate over this 6-minute interval.',
          declaredStimulus: isKeyed ? KEYED_STIMULUS : (isWorstCase ? NUMERIC_TABLE_STIMULUS : NUMERIC_STIMULUS),
          instructions: 'Respond using the declared test material.',
          responseSpec: isKeyed
            ? { kind: 'keyed', version: 'response.v1', maxSelections: 1 }
            : { kind: 'numeric', version: 'response.v1', unit: 'mmol/L per min' },
        }
      },
      async acceptResponse() {
        if (preset === 'already') {
          return { kind: 'rejected', version: 'learn-v2.responses.v1', reasonCode: 'already_accepted' }
        }
        return {
          kind: 'accepted',
          version: 'learn-v2.responses.v1',
          target: { assessmentOpportunityId: OPP_ID },
          submissionId: SUB_ID,
          acceptedAt: ACCEPTED_AT,
          revision: 3,
          phase: 'submitted_sealed',
          bodyAvailability: 'available',
        }
      },
      async scoreSubmission() {
        scoreCallCount += 1
        if (preset === 'pending') {
          return {
            version: 'learn-v2.public-api.v1',
            status: 'scoring_pending',
            submissionId: SUB_ID,
            reasonCodes: [],
          }
        }
        if (preset === 'retry' && scoreCallCount === 1) {
          return {
            version: 'learn-v2.public-api.v1',
            status: 'retryable_failure',
            submissionId: SUB_ID,
            reasonCodes: ['provider_timeout'],
          }
        }
        const codes = preset === 'already' || (preset === 'retry' && scoreCallCount >= 2)
          ? ['pass']
          : (feedbackCodesForPreset ?? ['pass'])
        return {
          version: 'learn-v2.public-api.v1',
          status: 'scored',
          submissionId: SUB_ID,
          result: {
            attemptId: 'attempt_browser_score',
            scorePercent: codes.includes('pass') ? 100 : 40,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: codes,
          },
        }
      },
      async getResponseState() {
        // Real backend getResponseState ALWAYS returns work.result: null
        return {
          version: 'learn-v2.public-api.v1',
          status: 'available',
          target: { assessmentOpportunityId: OPP_ID },
          revision: 3,
          state: 'accepted',
          work: baseWork(format, null, { excluded: preset === 'excluded' }),
        }
      },
      async getPostSealTeaching() {
        const feedbackText = preset === 'review'
          ? (isKeyed
            ? 'Revisit which bonds maintain an enzyme’s folded active-site geometry under heat, and how thermal range differs between organisms.'
            : 'Check both the net change in product concentration from start to finish and the full duration of the interval before computing the rate.')
          : (isKeyed
            ? 'Your response links rising thermal energy to faster catalysis within a stable range while distinguishing active-site unfolding above a protein’s thermal limit.'
            : 'Your rate aligns with measuring the net change in product concentration across the full time interval in the stated units.')
        return {
          version: 'learn-v2.post-seal-teaching.v1',
          status: 'available',
          assessmentOpportunityId: OPP_ID,
          feedback: {
            tier: 'T0',
            text: feedbackText,
            citations: [{ sourceRef: 'src_bio_1', label: 'Biology notes: Enzymes and temperature' }],
          },
          lesson: preset === 'review'
            ? {
                tier: 'T0',
                paragraphs: [
                  'Average rate across a linear steady-state interval equals net concentration change divided by elapsed time.',
                  'Check the declared concentration-per-time unit before confirming your numeric calculation.',
                ],
                citations: [{ sourceRef: 'src_lesson_bio_1', label: 'Biology notes: Steady-state reaction rates' }],
              }
            : null,
          practice: null,
          availability: {
            feedback: 'available',
            practice: { status: 'not_opened' },
            help: null,
          },
        }
      },
      async getPostSealCitationSource() {
        if (preset === 'review') {
          return { version: 'learn-v2.post-seal-teaching.v1', status: 'unavailable', reasonCode: 'unavailable' }
        }
        return {
          version: 'learn-v2.post-seal-teaching.v1',
          status: 'available',
          evidence: {
            kind: 'factual',
            activityId: 'act_b_1',
            eligibility: 'historical',
            readOnly: true,
            integrityState: 'accepted',
            claims: [
              {
                claimId: 'claim_b_1',
                claimText: isKeyed
                  ? 'Within an enzyme’s active thermal range, warming raises collision frequency between enzyme and substrate. Past the upper limit of that range, non-covalent bonds stabilizing the active site break, causing rapid loss of catalytic activity.'
                  : 'Average reaction rate over an interval equals the net change in product concentration divided by the elapsed assay time, expressed in the assay’s concentration-per-time units.',
                claimStatus: 'unknown',
                integrityState: 'accepted',
                source: {
                  origin: 'folder_document',
                  locator: 'Biology notes · Section 4.2',
                  sourceSnapshotId: 'snap_b_1',
                  sourceSnapshotRevision: 1,
                  sourceRecordRevision: 1,
                },
              },
            ],
          },
        }
      },
    }

    const host = document.getElementById('app')
    activeApp = createApp({
      render: () => h(PhaseFGradedActivityEntry, {
        assessmentOpportunityId: OPP_ID,
        opportunityMode: mode,
        enabled: true,
        checkingAccess: false,
        subjectTitle: 'Biology 201',
        sessionTitle: isWorstCase
          ? 'ExplainHowThermostablePolymerasesAndMammalianEnzymesDivergeUnderExtremeAssayConditionsAcrossReplicates'
          : 'Explain how temperature changes enzyme reaction rates',
        activityTitle: isKeyed ? 'Enzyme activity across temperatures' : 'Steady-state reaction rate',
        stimulusTitle: isKeyed ? 'Assay observation' : 'Steady-state assay log',
        nextTeachingTitle: preset === 'review'
          ? 'Short review: Why active-site geometry fails above thermal range'
          : 'Apply thermal unfolding to cold-water digestive enzymes',
        nextTeachingDescription: preset === 'review'
          ? 'Walk through the bond interactions with citations from Biology notes before another check.'
          : 'Short worked comparison using a different organism from your Biology 201 sources.',
        deliveredOptions: deliveryOptions,
        client,
        pollIntervalMs: 60_000,
        onLeave: () => events.push('leave'),
        onContinueTeaching: () => events.push('continue-teaching'),
        onOpenReview: () => events.push('open-review'),
      }),
    })
    activeApp.mount(host)
    await settle()

    if (preset === 'invalid') {
      if (!isKeyed) {
        const input = host.querySelector('[data-testid="phase-f-numeric-input"]')
        if (input) {
          input.value = '4.0 mmol/L'
          input.dispatchEvent(new Event('input', { bubbles: true }))
          await settle()
        }
      }
      const btn = host.querySelector('[data-testid="phase-f-submit-button"]')
      if (btn) btn.click()
      await settle()
    }
    else if (preset === 'already') {
      if (isKeyed) {
        const radio = host.querySelector('[data-testid="phase-f-choice-option-A"] input')
        if (radio) {
          radio.checked = true
          radio.dispatchEvent(new Event('change', { bubbles: true }))
        }
      }
      else {
        const input = host.querySelector('[data-testid="phase-f-numeric-input"]')
        if (input) {
          input.value = '4.0'
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      }
      await settle()
      const btn = host.querySelector('[data-testid="phase-f-submit-button"]')
      if (btn) btn.click()
      await settle()
    }
  },
}
\`

const result = await build({
  configFile: false,
  logLevel: 'silent',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'import.meta.client': 'true',
    '__VUE_OPTIONS_API__': true,
    '__VUE_PROD_DEVTOOLS__': false,
    '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
  },
  resolve: {
    alias: {
      '~': resolve('app'),
      '@': resolve('app'),
      '~~': resolve('.'),
      '#shared': resolve('shared'),
      '#convex/api': resolve('convex/_generated/api.js'),
    },
  },
  plugins: [
    tailwindcss(),
    vue(),
    {
      name: 'virtual-phase-f-browser-harness',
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
      name: 'PhaseFBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') throw new Error('Failed to build browser harness JS chunk')
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

let browser: Browser
let bundle: { js: string, css: string }

function buildBundle(): { js: string, css: string } {
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', BUILD_HARNESS_SCRIPT], {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return JSON.parse(stdout) as { js: string, css: string }
}

async function openPage(
  theme: 'dark' | 'light',
  viewport: { width: number, height: number },
): Promise<{ context: BrowserContext, page: Page, consoleErrors: string[], pageErrors: string[] }> {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === ORIGIN) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Phase F Study Bench</title><style>${bundle.css}</style></head><body class="bg-background text-foreground antialiased"><div id="app"></div></body></html>`,
      })
    }
    return route.abort()
  })
  await page.goto(ORIGIN)
  await page.addScriptTag({ content: bundle.js })
  return { context, page, consoleErrors, pageErrors }
}

async function auditRenderedPage(page: Page, label: string, captureName?: string): Promise<void> {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(axe.violations, `axe violations on ${label}: ${JSON.stringify(axe.violations, null, 2)}`).toEqual([])

  const layoutViolations = await page.evaluate(checkLayout)
  expect(layoutViolations, `layout violations on ${label}: ${JSON.stringify(layoutViolations, null, 2)}`).toEqual([])

  const metrics = await page.evaluate(() => {
    const text = document.body.innerText || ''
    const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth
    const smallButtons: Array<{ label: string, height: number }> = []
    for (const el of document.querySelectorAll('button:not([data-testid^="phase-f-cite-inline-"])')) {
      if (!el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue
      const rect = el.getBoundingClientRect()
      if (rect.height < 44) {
        smallButtons.push({ label: (el.textContent || el.getAttribute('aria-label') || '').trim(), height: Math.round(rect.height) })
      }
    }
    return { text, overflow, smallButtons }
  })

  expect(metrics.overflow, `horizontal overflow on ${label}`).toBeLessThanOrEqual(1)
  expect(metrics.smallButtons, `sub-44px standalone buttons on ${label}`).toEqual([])

  // Strict Learn Standard #20 DOM audit
  expect(metrics.text, `no percentages on ${label}`).not.toMatch(/\b\d+(?:\.\d+)?\s*%/)
  expect(metrics.text, `no tier codes on ${label}`).not.toMatch(/\bT[0-2]\b/)
  expect(metrics.text, `no rubric/key terms on ${label}`).not.toMatch(/\b(?:answer key|scoring rubric|criterionResults|weightPercent|numeric tolerance)\b/i)

  if (CAPTURE_DIR && captureName) {
    mkdirSync(CAPTURE_DIR, { recursive: true })
    await page.screenshot({ path: resolve(CAPTURE_DIR, `${captureName}.png`), fullPage: true })
  }
}

describe('M4-06 Phase F Two-Column Study Bench real-browser visual & WCAG AA verification', () => {
  beforeAll(async () => {
    bundle = buildBundle()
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
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  it('verifies asymmetric 58/42 desktop split and clean <880px mobile stacking across Dark & Light themes (1200px, 390px, 320px)', async () => {
    const viewports = [
      { name: 'desktop-1200', width: 1200, height: 900, expectSideBySide: true },
      { name: 'mobile-390', width: 390, height: 844, expectSideBySide: false },
      { name: 'mobile-320', width: 320, height: 780, expectSideBySide: false },
    ] as const

    for (const theme of ['dark', 'light'] as const) {
      for (const vp of viewports) {
        const { context, page, consoleErrors, pageErrors } = await openPage(theme, { width: vp.width, height: vp.height })
        try {
          await page.evaluate(async () => {
            await window.__phaseFBrowserTest.mountScenario({ format: 'keyed', mode: 'standard', preset: 'delivered' })
          })
          await auditRenderedPage(page, `keyed-standard-delivered-${theme}-${vp.name}`, `keyed-delivered-${theme}-${vp.name}`)

          const geom = await page.evaluate(() => {
            const left = document.querySelector('[data-testid="phase-f-reading-sheet"]')?.getBoundingClientRect()
            const right = document.querySelector('[data-testid="phase-f-entry-bench"]')?.getBoundingClientRect()
            const fieldset = document.querySelector('[data-testid="phase-f-keyed-fieldset"]')
            const firstChildTag = fieldset?.firstElementChild?.tagName ?? null
            return left && right ? { left, right, firstChildTag } : null
          })
          expect(geom).not.toBeNull()
          expect(geom!.firstChildTag).toBe('LEGEND')
          if (vp.expectSideBySide) {
            expect(geom!.left.right).toBeLessThanOrEqual(geom!.right.left + 1)
            const ratio = geom!.left.width / (geom!.left.width + geom!.right.width)
            expect(ratio).toBeGreaterThan(0.55)
            expect(ratio).toBeLessThan(0.68)
          }
          else {
            expect(geom!.right.top).toBeGreaterThanOrEqual(geom!.left.bottom - 1)
          }

          // Numeric + test_only check at same viewport/theme
          await page.evaluate(async () => {
            await window.__phaseFBrowserTest.mountScenario({ format: 'numeric', mode: 'test_only', preset: 'delivered' })
          })
          await page.fill('[data-testid="phase-f-numeric-input"]', '4.0')
          await expect.poll(async () => await page.textContent('[data-testid="phase-f-commitment-echo"]')).toContain('4.0 mmol/L per min')
          await auditRenderedPage(page, `numeric-testonly-delivered-${theme}-${vp.name}`, `numeric-testonly-${theme}-${vp.name}`)

          expect(consoleErrors).toEqual([])
          expect(pageErrors).toEqual([])
        }
        finally {
          await context.close()
        }
      }
    }
  }, 120_000)

  it('audits all 9 lifecycle & recovery states, citation expansion, withdrawal, keyboard focus retention, and worst-case long-text stress across Dark & Light', async () => {
    const presets: Array<{ format: 'keyed' | 'numeric', mode: 'standard' | 'test_only', preset: BrowserScenarioOptions['preset'] }> = [
      { format: 'keyed', mode: 'standard', preset: 'resumed' },
      { format: 'numeric', mode: 'standard', preset: 'invalid' },
      { format: 'keyed', mode: 'standard', preset: 'pending' },
      { format: 'keyed', mode: 'standard', preset: 'passed' },
      { format: 'numeric', mode: 'standard', preset: 'review' },
      { format: 'keyed', mode: 'standard', preset: 'assisted' },
      { format: 'keyed', mode: 'standard', preset: 'excluded' },
      { format: 'keyed', mode: 'standard', preset: 'already' },
      { format: 'keyed', mode: 'standard', preset: 'retry' },
      { format: 'keyed', mode: 'standard', preset: 'unavailable' },
      { format: 'keyed', mode: 'standard', preset: 'access_denied' },
      { format: 'keyed', mode: 'standard', preset: 'worst_case' },
      { format: 'numeric', mode: 'test_only', preset: 'worst_case' },
    ]

    for (const theme of ['dark', 'light'] as const) {
      const { context, page, consoleErrors, pageErrors } = await openPage(theme, { width: 1200, height: 900 })
      try {
        for (const item of presets) {
          await page.evaluate(async (opts) => {
            await window.__phaseFBrowserTest.mountScenario(opts)
          }, item)

          // Expand inline citation on passed (shows passage) and review (withdrawn suppresses dependent feedback + opens guided review)
          if (item.preset === 'passed') {
            await page.click('[data-testid="phase-f-cite-inline-1"]')
            await page.waitForSelector('[data-testid="phase-f-citation-passage"]')
          }
          else if (item.preset === 'review') {
            await page.click('[data-testid="phase-f-cite-inline-1"]')
            await page.waitForSelector('[data-testid="phase-f-citation-withdrawn"]')
            expect(await page.locator('[data-testid="phase-f-feedback-prose"]').count()).toBe(0)
            await page.click('[data-testid="phase-f-next-step-cta"]')
            await page.waitForSelector('[data-testid="phase-f-guided-review"]')
            const reviewFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
            expect(reviewFocus).toBe('phase-f-guided-review-heading')
          }

          await auditRenderedPage(
            page,
            `${item.format}-${item.mode}-${item.preset}-${theme}`,
            theme === 'dark' || item.preset === 'passed' || item.preset === 'invalid'
              ? `${item.preset}-${item.format}-${theme}-1200`
              : undefined,
          )

          // Verify interactive recovery on retry state + focus handoff to verdict heading
          if (item.preset === 'retry' && theme === 'dark') {
            await page.click('[data-testid="phase-f-retry-scoring"]')
            await page.waitForFunction(() =>
              document.querySelector('[data-testid="phase-f-verdict-heading"]')?.textContent?.trim() === 'Passed',
            )
            const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
            expect(focusedTestId).toBe('phase-f-verdict-heading')
            await auditRenderedPage(page, 'retry-recovered-passed-dark')
          }

          // Verify invalid numeric submit focuses numeric input
          if (item.preset === 'invalid' && theme === 'dark') {
            const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
            expect(focusedTestId).toBe('phase-f-numeric-input')
          }
        }

        expect(consoleErrors).toEqual([])
        expect(pageErrors).toEqual([])
      }
      finally {
        await context.close()
      }
    }
  }, 120_000)

  it('holds worst-case long unbreakable text and structured observation table with zero overflow at 320px', async () => {
    const { context, page, consoleErrors, pageErrors } = await openPage('dark', { width: 320, height: 780 })
    try {
      await page.evaluate(async () => {
        await window.__phaseFBrowserTest.mountScenario({ format: 'numeric', mode: 'standard', preset: 'worst_case' })
      })
      await auditRenderedPage(page, 'numeric-worst-case-dark-320', 'numeric-worst-case-dark-320')

      await page.evaluate(async () => {
        await window.__phaseFBrowserTest.mountScenario({ format: 'keyed', mode: 'test_only', preset: 'worst_case' })
      })
      await auditRenderedPage(page, 'keyed-worst-case-dark-320', 'keyed-worst-case-dark-320')

      expect(consoleErrors).toEqual([])
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }
  }, 120_000)
})
