// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  deriveForkedTrackDraft,
  publishCreatorTrackDraft,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDraft,
  type CreatorTrackManifest,
  type PublishedCreatorTrackRevision,
} from '../../../shared/learn-m5-creator-tracks'

interface MountMonographOptions {
  enabled?: boolean
  checkingAccess?: boolean
  openTrackSchemaEnabled?: boolean
  trackForkAndPublishEnabled?: boolean
  paidCreatorCommerceEnabled?: boolean
  publishedRevisions?: unknown[] | null
  draft?: unknown
  withdrawalAuthority?: CanonicalWithdrawalAuthority | null
  initialMode?: 'catalog' | 'authoring' | 'publish_review'
  nowMs?: number
}

declare global {
  interface Window {
    __m5CreatorTracksTest: {
      mount: (options: MountMonographOptions) => void
      updateProps: (patch: MountMonographOptions) => void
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

const ENTRY_SPEC = 'virtual:m5-creator-tracks-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m5-creator-tracks-browser-entry.js'
const CSS_SPEC = 'virtual:m5-creator-tracks-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m5-creator-tracks-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import CreatorTrackMonograph from '~/components/learn-v2/creator-tracks/CreatorTrackMonograph.vue'

let activeApp = null
let activeState = null

window.__m5CreatorTracksTest = {
  setTheme(theme) {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.classList.toggle('light', theme === 'light')
    root.style.colorScheme = theme
  },
  unmount() {
    if (activeApp) { activeApp.unmount(); activeApp = null; activeState = null }
    const target = document.getElementById('app')
    if (target) target.innerHTML = ''
  },
  mount(options) {
    if (activeApp) { activeApp.unmount(); activeApp = null; activeState = null }
    const target = document.getElementById('app')
    if (!target) throw new Error('Missing #app mount point')
    target.innerHTML = ''
    activeState = reactive({
      enabled: options.enabled ?? true,
      checkingAccess: options.checkingAccess ?? false,
      openTrackSchemaEnabled: options.openTrackSchemaEnabled ?? true,
      trackForkAndPublishEnabled: options.trackForkAndPublishEnabled ?? true,
      paidCreatorCommerceEnabled: options.paidCreatorCommerceEnabled ?? false,
      publishedRevisions: options.publishedRevisions ?? null,
      draft: options.draft ?? null,
      withdrawalAuthority: 'withdrawalAuthority' in options ? options.withdrawalAuthority : undefined,
      initialMode: options.initialMode ?? 'catalog',
      nowMs: 'nowMs' in options ? options.nowMs : undefined,
    })
    activeApp = createApp({
      render: () => h(CreatorTrackMonograph, {
        enabled: activeState.enabled,
        checkingAccess: activeState.checkingAccess,
        openTrackSchemaEnabled: activeState.openTrackSchemaEnabled,
        trackForkAndPublishEnabled: activeState.trackForkAndPublishEnabled,
        paidCreatorCommerceEnabled: activeState.paidCreatorCommerceEnabled,
        publishedRevisions: activeState.publishedRevisions,
        draft: activeState.draft,
        withdrawalAuthority: activeState.withdrawalAuthority,
        initialMode: activeState.initialMode,
        nowMs: activeState.nowMs,
      }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('Creator Tracks harness not mounted')
    if (patch.enabled !== undefined) activeState.enabled = patch.enabled
    if (patch.checkingAccess !== undefined) activeState.checkingAccess = patch.checkingAccess
    if (patch.openTrackSchemaEnabled !== undefined) activeState.openTrackSchemaEnabled = patch.openTrackSchemaEnabled
    if (patch.trackForkAndPublishEnabled !== undefined) activeState.trackForkAndPublishEnabled = patch.trackForkAndPublishEnabled
    if (patch.paidCreatorCommerceEnabled !== undefined) activeState.paidCreatorCommerceEnabled = patch.paidCreatorCommerceEnabled
    if (patch.publishedRevisions !== undefined) activeState.publishedRevisions = patch.publishedRevisions
    if (patch.draft !== undefined) activeState.draft = patch.draft
    if ('withdrawalAuthority' in patch) activeState.withdrawalAuthority = patch.withdrawalAuthority
    if ('nowMs' in patch) activeState.nowMs = patch.nowMs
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
  resolve: { alias: { '~': resolve('app'), '@': resolve('app'), '#shared': resolve('shared') } },
  plugins: [
    tailwindcss(),
    vue(),
    {
      name: 'virtual-m5-creator-tracks-browser-harness',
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
    lib: { entry: ENTRY_SPEC, name: 'M5CreatorTracksBrowserHarness', formats: ['iife'] },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') throw new Error('Failed to build M5 creator tracks browser harness JS chunk')
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const NOW_MS = 1_795_000_000_000
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const DIGEST_C = 'c'.repeat(64)
const DIGEST_D = 'd'.repeat(64)
const OER_URL_1 = 'https://oer.example.org/math/bayesian-foundations/ch1'
const OER_URL_2 = 'https://oer.example.org/cs/discrete-structures/ch2'
const OER_URL_WORST = 'https://digitalcommons.interdisciplinary-open-educational-resources.example.org/department-of-computational-statistics/monographs/2026/open-bayesian-inference-v4/'
const EMPTY_AUTH: CanonicalWithdrawalAuthority = { status: 'complete', withdrawnCanonicalUrls: [] }

function makeManifest(overrides: Partial<CreatorTrackManifest> = {}): CreatorTrackManifest {
  const trackId = overrides.trackId ?? 'trk_demo_1'
  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    slug: overrides.slug ?? 'applied-bayesian-statistics',
    title: overrides.title ?? 'Applied Bayesian Statistics for Empirical Research',
    subtitle: 'Prior-to-posterior updating, likelihood ratios, and conjugate families from CC-BY-4.0 texts.',
    summary: 'Extends open statistics foundations into sequential Bayesian updating, natural-frequency reasoning, and conjugate posterior inference.',
    discipline: overrides.discipline ?? 'data_and_math',
    language: 'en',
    creatorDisplayName: overrides.creatorDisplayName ?? 'Dr. Amara Osei',
    creatorHandle: overrides.creatorHandle ?? 'amara-osei',
    tags: ['bayesian', 'statistics'],
    learningOutcomes: [
      'Translate diagnostic base rates into natural-frequency trees and likelihood ratios.',
      'Update Beta-Binomial conjugate posteriors cleanly across sequential empirical trials.',
    ],
    cadence: overrides.cadence ?? { estimatedWeeks: 6, weeklyMinutes: 180, minimumDayMinutes: 15 },
    pricing: { model: 'free', currency: null, priceCents: 0 },
    milestones: overrides.milestones ?? [
      { key: 'ms-base-rates', order: 0, title: 'Base Rates & Conditional Inversion', description: 'Translate conditional probabilities into natural-frequency trees.' },
      { key: 'ms-conjugates', order: 1, title: 'Sequential & Conjugate Updating', description: 'Apply conjugate updates across sequential evidence observations.' },
    ],
    objectives: overrides.objectives ?? [
      { key: 'obj-natural-freq', milestoneKey: 'ms-base-rates', order: 0, title: 'Natural-frequency trees for diagnostic testing', capability: 'Compute posterior prevalence from natural-frequency trees.', estimatedMinutes: 45, depth: 'foundational', sourceAliases: ['src-oer-bayes'] },
      { key: 'obj-beta-binomial', milestoneKey: 'ms-conjugates', order: 1, title: 'Beta-binomial conjugate posteriors from sequential trials', capability: 'Update prior parameters sequentially as new observations arrive.', estimatedMinutes: 60, depth: 'working', sourceAliases: ['src-oer-bayes'] },
    ],
    prerequisiteEdges: overrides.prerequisiteEdges ?? [{ fromObjectiveKey: 'obj-natural-freq', toObjectiveKey: 'obj-beta-binomial' }],
    instructionalMaterials: overrides.instructionalMaterials ?? [
      { materialId: `mat-${trackId}-1`, objectiveKey: 'obj-natural-freq', kind: 'reading_pointer', title: 'Odds Form & Likelihood Ratios', summary: 'Open-licensed reading pointer covering odds-form Bayes updates.', mediaDescription: null, sourceAlias: 'src-oer-bayes', awardsMastery: false, disjointFromScoredAssessments: true },
    ],
    sources: overrides.sources ?? [{
      sourceAlias: 'src-oer-bayes',
      origin: 'oer_t0',
      title: 'Open Bayesian Reasoning Foundations',
      creator: 'Open Math Collective',
      publisher: 'Open Educational Press',
      canonicalUrl: OER_URL_1,
      licenseId: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      licenseVersion: '4.0',
      attribution: 'Open Math Collective, Open Bayesian Reasoning Foundations, CC-BY-4.0.',
      rightsStatus: 'permitted',
      rightsVerificationStatus: 'verified_t0',
      provenanceTier: 'T0',
      licenseEvidenceDigest: DIGEST_A,
      snapshotContentDigest: DIGEST_B,
      rightsDependent: true,
    }],
    attributionChain: overrides.attributionChain ?? [{
      entryId: `attr-${trackId}-r1`,
      trackId,
      revisionNumber: 1,
      creatorDisplayName: overrides.creatorDisplayName ?? 'Dr. Amara Osei',
      licenseId: 'CC-BY-4.0',
      licenseVersion: '4.0',
      attributionText: 'Curated from Open Math Collective under CC-BY-4.0.',
      sourceCanonicalUrls: [OER_URL_1],
      inherited: false,
    }],
  }
}

function makePublished(overrides: Partial<CreatorTrackManifest> = {}, revNum = 1): PublishedCreatorTrackRevision {
  const manifest = makeManifest(overrides)
  const draft: CreatorTrackDraft = {
    status: 'draft',
    draftId: `draft_${manifest.trackId}`,
    trackId: manifest.trackId,
    ownerWorkspaceRef: 'ws_private_demo_1',
    privateAuthorNotes: null,
    basePublishedRevisionNumber: null,
    forkLineage: null,
    manifest,
    updatedAtMs: NOW_MS - 1_000,
  }
  return publishCreatorTrackDraft(draft, {
    revisionId: `rev_${manifest.trackId}_v${revNum}`,
    revisionNumber: revNum,
    publishedAtMs: NOW_MS,
    withdrawalAuthority: EMPTY_AUTH,
  })
}

const ROOT_TRACK = makePublished()
const FORKED_DRAFT = deriveForkedTrackDraft(ROOT_TRACK, {
  newDraftId: 'draft_fork_demo_1',
  newTrackId: 'trk_fork_demo_1',
  newSlug: 'bayesian-applied-fork',
  newTitle: 'Applied Bayesian Statistics (Community Fork)',
  newCreatorDisplayName: 'Maren Lindholm',
  newCreatorHandle: 'maren-lindholm',
  ownerWorkspaceRef: 'ws_private_demo_2',
  updatedAtMs: NOW_MS + 1_000,
  withdrawalAuthority: EMPTY_AUTH,
})
const FORKED_TRACK = publishCreatorTrackDraft(FORKED_DRAFT, {
  revisionId: 'rev_trk_fork_demo_1_v1',
  revisionNumber: 1,
  publishedAtMs: NOW_MS + 2_000,
  withdrawalAuthority: EMPTY_AUTH,
  parentPublishedRevision: ROOT_TRACK,
})
const CS_TRACK = makePublished({
  trackId: 'trk_demo_2',
  slug: 'cs-foundations',
  title: 'Computer Science Foundations',
  discipline: 'computer_science',
  creatorDisplayName: 'Budds Open Curriculum',
  creatorHandle: 'budds-open',
  sources: [{
    sourceAlias: 'src-oer-bayes',
    origin: 'oer_t0',
    title: 'Discrete Mathematics Open Textbook',
    creator: 'Open CS Collective',
    publisher: 'Open CS Press',
    canonicalUrl: OER_URL_2,
    licenseId: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    licenseVersion: '1.0',
    attribution: 'Open CS Collective, Discrete Mathematics Open Textbook, CC0-1.0.',
    rightsStatus: 'permitted',
    rightsVerificationStatus: 'verified_t0',
    provenanceTier: 'T0',
    licenseEvidenceDigest: DIGEST_C,
    snapshotContentDigest: DIGEST_D,
    rightsDependent: true,
  }],
  attributionChain: [{
    entryId: 'attr-trk_demo_2-r1',
    trackId: 'trk_demo_2',
    revisionNumber: 1,
    creatorDisplayName: 'Budds Open Curriculum',
    licenseId: 'CC0-1.0',
    licenseVersion: '1.0',
    attributionText: 'Dedicated by Open CS Collective under CC0-1.0.',
    sourceCanonicalUrls: [OER_URL_2],
    inherited: false,
  }],
})

const DRAFT_WITH_CANDIDATE: CreatorTrackDraft = {
  ...FORKED_DRAFT,
  basePublishedRevisionNumber: 1,
  manifest: {
    ...FORKED_DRAFT.manifest,
    sources: [
      ...FORKED_DRAFT.manifest.sources,
      {
        sourceAlias: 'src-candidate-notes',
        origin: 'oer_t0',
        title: 'Partial Pooling & Hierarchical Priors — Draft Lecture Notes',
        creator: 'Open Syllabus Contributor',
        publisher: 'Open Syllabus Notes',
        canonicalUrl: 'https://notes.example.org/stats/hierarchical-pooling-2026',
        licenseId: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        licenseVersion: '4.0',
        attribution: 'Candidate web reference pending canonical verification.',
        rightsStatus: 'unknown',
        rightsVerificationStatus: 'unverified_hold',
        provenanceTier: 'T1',
        licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
        rightsDependent: true,
      },
    ],
  },
}

const WORST_CASE_TRACK = makePublished({
  trackId: 'trk_worst_demo_1',
  slug: 'quantitative-biostatistics-bayesian-inference-2026',
  title: 'Interdisciplinary Quantitative Biostatistics, Causal Identification & Sequential Bayesian Estimation Methods (2026)',
  creatorDisplayName: 'Prof. Keiko Takahashi (高橋恵子) & Regional OER Consortium',
  creatorHandle: 'biostats-consortium',
  cadence: { estimatedWeeks: 1, weeklyMinutes: 45, minimumDayMinutes: 15 },
  milestones: [{ key: 'ms-single', order: 0, title: 'Counterfactual Identification & Single-Stage Bayesian Updating', description: 'Single milestone stress check with long continuous text.' }],
  objectives: [{ key: 'obj-single', milestoneKey: 'ms-single', order: 0, title: 'Constructing minimal backdoor adjustment sets and propagating prior uncertainty under long-horizon confounding', capability: 'Identify valid backdoor adjustment sets cleanly.', estimatedMinutes: 45, depth: 'advanced', sourceAliases: ['src-worst-oer'] }],
  prerequisiteEdges: [],
  instructionalMaterials: [{ materialId: 'mat-worst-1', objectiveKey: 'obj-single', kind: 'worked_guide', title: 'Causal Identification Monograph Guide', summary: 'Long-title stress fixture confirming singular grammar and zero horizontal overflow.', mediaDescription: null, sourceAlias: 'src-worst-oer', awardsMastery: false, disjointFromScoredAssessments: true }],
  sources: [{
    sourceAlias: 'src-worst-oer',
    origin: 'oer_t0',
    title: 'Open Bayesian Inference, Causal Identification & Epidemiological Estimation Monograph (4th Revised Edition)',
    creator: 'Prof. Keiko Takahashi (高橋恵子)',
    publisher: 'Interdisciplinary Open Educational Resources Consortium Press',
    canonicalUrl: OER_URL_WORST,
    licenseId: 'CC-BY-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    licenseVersion: '4.0',
    attribution: 'Prof. Keiko Takahashi (高橋恵子), Open Bayesian Inference & Causal Estimation Monograph, CC-BY-4.0.',
    rightsStatus: 'permitted',
    rightsVerificationStatus: 'verified_t0',
    provenanceTier: 'T0',
    licenseEvidenceDigest: DIGEST_A,
    snapshotContentDigest: DIGEST_B,
    rightsDependent: true,
  }],
  attributionChain: [{
    entryId: 'attr-trk_worst_demo_1-r1',
    trackId: 'trk_worst_demo_1',
    revisionNumber: 1,
    creatorDisplayName: 'Prof. Keiko Takahashi (高橋恵子)',
    licenseId: 'CC-BY-4.0',
    licenseVersion: '4.0',
    attributionText: 'Curated by Prof. Keiko Takahashi under CC-BY-4.0.',
    sourceCanonicalUrls: [OER_URL_WORST],
    inherited: false,
  }],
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
      '[data-testid="creator-track-monograph"] button, [data-testid="creator-track-monograph"] input, [data-testid="creator-track-monograph"] textarea, [data-testid="creator-track-monograph"] summary',
    ))
    return controls.map(el => ({
      tag: el.tagName.toLowerCase(),
      testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 28) ?? '',
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    }))
  })
}

describe('M5-02B-UI Editorial Track Monograph real Chromium + WCAG 2.1 AA verification', () => {
  beforeAll(async () => {
    const builtJson = execFileSync(process.execPath, ['--input-type=module', '-e', BUILD_HARNESS_SCRIPT], {
      encoding: 'utf8',
      maxBuffer: 40 * 1024 * 1024,
    })
    const { js, css } = JSON.parse(builtJson) as { js: string, css: string }
    if (!css || css.length < 100) throw new Error('Compiled Tailwind CSS asset was unexpectedly empty')

    const executablePath = [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find(candidate => existsSync(candidate))
    if (!executablePath) throw new Error('Chromium or Chrome is required for real browser verification')

    browser = await chromium.launch({ headless: true, executablePath })
    context = await browser.newContext({ viewport: { width: 1200, height: 860 } })
    page = await context.newPage()
    page.setDefaultTimeout(15_000)

    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith('file://') || url.startsWith('data:')) return route.continue()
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
  <title>M5-02B Editorial Track Monograph verification</title>
</head>
<body class="bg-background text-foreground">
  <main id="main-content"><div id="app"></div></main>
</body>
</html>`)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: js })

    expect(pageErrors).toEqual([])
    expect(await page.evaluate(() => Boolean(window.__m5CreatorTracksTest))).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, >= 44px touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const screenshotDir = process.env.M5_CREATOR_TRACKS_SCREENSHOT_DIR
    if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const baseMount: MountMonographOptions = {
      publishedRevisions: [FORKED_TRACK, ROOT_TRACK, CS_TRACK],
      draft: DRAFT_WITH_CANDIDATE,
      withdrawalAuthority: EMPTY_AUTH,
      nowMs: NOW_MS,
    }

    const scenarios: Array<{
      name: string
      options: MountMonographOptions
      afterMount?: () => Promise<void>
      captureScreenshot?: boolean
    }> = [
      { name: 'catalog-directory', options: { ...baseMount, initialMode: 'catalog' }, captureScreenshot: true },
      { name: 'authoring-draft', options: { ...baseMount, initialMode: 'authoring' }, captureScreenshot: true },
      {
        name: 'publish-review-json',
        options: { ...baseMount, initialMode: 'publish_review' },
        afterMount: async () => {
          await page.getByTestId('creator-track-json-unavailable').waitFor({ state: 'visible', timeout: 15_000 })
          await page.getByTestId('creator-track-strip-held-out').click()
          await page.getByTestId('creator-track-toggle-json').click()
          await page.getByTestId('creator-track-json-preview').waitFor({ state: 'visible', timeout: 15_000 })
        },
        captureScreenshot: true,
      },
      {
        name: 'withdrawn-suppressed',
        options: {
          ...baseMount,
          initialMode: 'catalog',
          withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [OER_URL_1] },
        },
        captureScreenshot: true,
      },
      { name: 'empty-draft', options: { ...baseMount, draft: null, initialMode: 'authoring' }, captureScreenshot: true },
      { name: 'checking-access', options: { ...baseMount, initialMode: 'catalog', checkingAccess: true } },
      { name: 'worst-case-long-copy', options: { ...baseMount, publishedRevisions: [WORST_CASE_TRACK], initialMode: 'catalog' } },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m5CreatorTracksTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m5CreatorTracksTest.mount(opts), scenario.options)
          if (scenario.afterMount) await scenario.afterMount()

          const violations = await runAxeAudit(page)
          expect(violations, `axe ${viewport.label} / ${theme} / ${scenario.name}`).toEqual([])

          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          expect(overflow, `overflow ${viewport.label} / ${theme} / ${scenario.name}`).toBeLessThanOrEqual(1)

          const targets = await measureTouchTargets(page)
          for (const target of targets) {
            expect(target.height, `touch target height ${viewport.label} / ${theme} / ${scenario.name} / ${target.tag}:${target.testId}`).toBeGreaterThanOrEqual(44)
          }

          if (scenario.name === 'withdrawn-suppressed') {
            const audit = await page.evaluate(() => ({
              title: document.querySelector('[data-testid="creator-track-suppression-title"]')?.textContent?.trim() ?? '',
              notice: document.querySelector('[data-testid="creator-track-suppression-notice"]')?.textContent?.trim() ?? '',
              html: document.body.innerHTML,
            }))
            expect(audit.title).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
            expect(audit.notice).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE)
            expect(audit.html).not.toContain('Applied Bayesian Statistics')
            expect(audit.html).not.toContain('Community Fork')
            expect(audit.html).not.toContain(OER_URL_1)
          }

          if (scenario.name === 'checking-access') {
            const ctaDisabled = await page.evaluate(() => ({
              enroll: document.querySelector('[data-testid="creator-track-enroll-cta"]')?.getAttribute('aria-disabled'),
              fork: document.querySelector('[data-testid="creator-track-fork-cta"]')?.getAttribute('aria-disabled'),
            }))
            expect(ctaDisabled.enroll).toBe('true')
            expect(ctaDisabled.fork).toBe('true')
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

  it('matches Editorial Track Monograph geometry, executes end-to-end enroll -> fork -> edit -> publish, and preserves keyboard focus across checkingAccess and live withdrawal', async () => {
    await page.setViewportSize({ width: 1200, height: 860 })
    await page.evaluate(() => window.__m5CreatorTracksTest.setTheme('dark'))
    await page.evaluate(opts => window.__m5CreatorTracksTest.mount(opts), {
      publishedRevisions: [FORKED_TRACK, ROOT_TRACK, CS_TRACK],
      draft: DRAFT_WITH_CANDIDATE,
      withdrawalAuthority: EMPTY_AUTH,
      initialMode: 'catalog',
      nowMs: NOW_MS,
    })

    const metrics = await page.evaluate(() => {
      const frame = document.querySelector('[data-testid="creator-track-directory-frame"]') as HTMLElement
      const dock = document.querySelector('[data-testid="creator-track-directory-dock"]') as HTMLElement
      return {
        frameWidth: Math.round(frame.getBoundingClientRect().width),
        frameBg: getComputedStyle(frame).backgroundColor,
        dockBg: getComputedStyle(dock).backgroundColor,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        tablistCount: document.querySelectorAll('[role="tablist"]').length,
      }
    })
    expect(metrics.frameWidth).toBeLessThanOrEqual(780)
    expect(metrics.frameWidth).toBeGreaterThanOrEqual(680)
    expect(metrics.frameBg).not.toBe(metrics.bodyBg)
    expect(metrics.dockBg).toBe(metrics.bodyBg)
    expect(metrics.tablistCount).toBe(0)

    // Focus Enroll CTA -> flip checkingAccess -> true -> Chromium MUST NOT drop focus to document.body
    await page.getByTestId('creator-track-enroll-cta').focus()
    await page.evaluate(() => window.__m5CreatorTracksTest.updateProps({ checkingAccess: true }))
    await page.getByTestId('creator-track-checking-access-banner').waitFor({ state: 'visible', timeout: 15_000 })
    const focusDuringChecking = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="creator-track-monograph"]')
      return Boolean(root && document.activeElement && root.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusDuringChecking).toBe(true)

    // Resolve checkingAccess -> Enroll (Free) -> Fork to Draft -> Edit -> Publish Check -> Publish
    await page.evaluate(() => window.__m5CreatorTracksTest.updateProps({ checkingAccess: false }))
    await page.getByTestId('creator-track-enroll-cta').click()
    expect(await page.getByTestId('creator-track-enroll-cta').textContent()).toContain('Enrolled (Free)')

    await page.getByTestId('creator-track-fork-cta').click()
    await page.getByTestId('creator-track-authoring-frame').waitFor({ state: 'visible', timeout: 15_000 })
    await page.getByTestId('creator-track-draft-title').fill('Bayesian Modeling Field Edition')
    await page.getByTestId('creator-track-review-publish-cta').click()
    await page.getByTestId('creator-track-publish-frame').waitFor({ state: 'visible', timeout: 15_000 })
    await page.getByTestId('creator-track-toggle-json').click()
    const previewJson = await page.getByTestId('creator-track-json-preview').textContent() ?? ''
    expect(previewJson).toContain('Bayesian Modeling Field Edition')
    expect(previewJson).toContain('"instructionalMaterials"')
    expect(previewJson).toContain('"canonicalDigest"')
    expect(previewJson).toContain('"inheritedAttributionChain"')
    await page.getByTestId('creator-track-publish-cta').click()
    await page.getByTestId('creator-track-published-banner').waitFor({ state: 'visible', timeout: 15_000 })

    // Mid-session live canonical rights withdrawal on upstream OER URL moves focus into alert heading
    await page.getByTestId('creator-track-edit-draft-cta').focus()
    await page.evaluate(url => window.__m5CreatorTracksTest.updateProps({
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [url] },
    }), OER_URL_1)
    await page.getByTestId('creator-track-withdrawn-panel').waitFor({ state: 'visible', timeout: 15_000 })
    const focusAfterWithdrawal = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(focusAfterWithdrawal).toBe('creator-track-suppression-title')
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('Bayesian Modeling Field Edition')

    // Transitioning withdrawalAuthority from withdrawn -> null fails closed to unavailable with ZERO restored content
    await page.evaluate(() => window.__m5CreatorTracksTest.updateProps({ withdrawalAuthority: null }))
    await page.getByTestId('creator-track-unavailable-panel').waitFor({ state: 'visible', timeout: 15_000 })
    expect(await page.getByTestId('creator-track-unavailable-panel').getAttribute('data-reason')).toBe('withdrawal_authority_unavailable')
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('Bayesian Modeling Field Edition')
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('Applied Bayesian Statistics')
    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
  }, 60_000)
})
