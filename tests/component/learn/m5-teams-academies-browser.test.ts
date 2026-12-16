// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  ORG_BYOK_ENVELOPE_PURPOSE,
  ORG_SEAT_PRICE_CENTS_MONTHLY,
  type OrgByokEnvelopeMetadata,
  type OrgCohortDashboardInput,
  type OrgMembership,
  type OrgRecord,
  type OrgSeatAllocation,
  type OrgSsoIdentityBinding,
} from '../../../shared/learn-m5-teams-academies'
import type {
  OrgPrivateTrackSummary,
  OrgScimSeatGroupSummary,
  OrgSsoScimPostureSummary,
  TeamsGovernancePane,
} from '../../../app/composables/useLearnM5TeamsAcademies'

interface MountDeskOptions {
  enabled?: boolean
  checkingAccess?: boolean
  orgTenancyEnabled?: boolean
  orgPrivateTracksEnabled?: boolean
  anonymizedCohortDashboardsEnabled?: boolean
  orgByokZdrEnabled?: boolean
  ssoScimEnabled?: boolean
  authenticatedTokenIdentifier?: string | null
  requestedOrgId?: string | null
  organization?: unknown
  membership?: unknown
  seat?: unknown
  activeSeatCount?: number
  cohortDashboard?: unknown
  privateTracks?: readonly unknown[] | null
  seatGroups?: readonly unknown[] | null
  orgCredential?: unknown
  ssoBindings?: readonly unknown[] | null
  ssoScimPosture?: unknown
  nowMs?: number | null
  initialPane?: TeamsGovernancePane
}

declare global {
  interface Window {
    __m5TeamsDeskTest: {
      mount: (options: MountDeskOptions) => void
      updateProps: (patch: MountDeskOptions) => void
      unmount: () => void
      setTheme: (theme: 'dark' | 'light') => void
      getSubmittedByokCount: () => number
    }
  }
}

const BUILD_HARNESS_SCRIPT = `
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ENTRY_SPEC = 'virtual:m5-teams-academies-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m5-teams-academies-browser-entry.js'
const CSS_SPEC = 'virtual:m5-teams-academies-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m5-teams-academies-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import TeamsSplitGovernanceDesk from '~/components/learn-v2/teams-academies/TeamsSplitGovernanceDesk.vue'

let activeApp = null
let activeState = null
let submittedByokCount = 0

window.__m5TeamsDeskTest = {
  setTheme(theme) {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark')
    root.classList.toggle('light', theme === 'light')
    root.style.colorScheme = theme
  },
  getSubmittedByokCount() {
    return submittedByokCount
  },
  unmount() {
    if (activeApp) { activeApp.unmount(); activeApp = null; activeState = null }
    const target = document.getElementById('app')
    if (target) target.innerHTML = ''
  },
  mount(options) {
    if (activeApp) { activeApp.unmount(); activeApp = null; activeState = null }
    submittedByokCount = 0
    const target = document.getElementById('app')
    if (!target) throw new Error('Missing #app mount point')
    target.innerHTML = ''
    activeState = reactive({
      enabled: options.enabled ?? true,
      checkingAccess: options.checkingAccess ?? false,
      orgTenancyEnabled: options.orgTenancyEnabled ?? true,
      orgPrivateTracksEnabled: options.orgPrivateTracksEnabled ?? true,
      anonymizedCohortDashboardsEnabled: options.anonymizedCohortDashboardsEnabled ?? true,
      orgByokZdrEnabled: options.orgByokZdrEnabled ?? true,
      ssoScimEnabled: options.ssoScimEnabled ?? true,
      authenticatedTokenIdentifier: 'authenticatedTokenIdentifier' in options ? options.authenticatedTokenIdentifier : undefined,
      requestedOrgId: 'requestedOrgId' in options ? options.requestedOrgId : undefined,
      organization: 'organization' in options ? options.organization : undefined,
      membership: 'membership' in options ? options.membership : undefined,
      seat: 'seat' in options ? options.seat : undefined,
      activeSeatCount: 'activeSeatCount' in options ? options.activeSeatCount : 0,
      cohortDashboard: 'cohortDashboard' in options ? options.cohortDashboard : null,
      privateTracks: 'privateTracks' in options ? options.privateTracks : [],
      seatGroups: 'seatGroups' in options ? options.seatGroups : [],
      orgCredential: 'orgCredential' in options ? options.orgCredential : null,
      ssoBindings: 'ssoBindings' in options ? options.ssoBindings : [],
      ssoScimPosture: 'ssoScimPosture' in options ? options.ssoScimPosture : null,
      nowMs: 'nowMs' in options ? options.nowMs : undefined,
      initialPane: options.initialPane ?? 'mastery',
    })
    activeApp = createApp({
      render: () => h(TeamsSplitGovernanceDesk, {
        enabled: activeState.enabled,
        checkingAccess: activeState.checkingAccess,
        orgTenancyEnabled: activeState.orgTenancyEnabled,
        orgPrivateTracksEnabled: activeState.orgPrivateTracksEnabled,
        anonymizedCohortDashboardsEnabled: activeState.anonymizedCohortDashboardsEnabled,
        orgByokZdrEnabled: activeState.orgByokZdrEnabled,
        ssoScimEnabled: activeState.ssoScimEnabled,
        authenticatedTokenIdentifier: activeState.authenticatedTokenIdentifier,
        requestedOrgId: activeState.requestedOrgId,
        organization: activeState.organization,
        membership: activeState.membership,
        seat: activeState.seat,
        activeSeatCount: activeState.activeSeatCount,
        cohortDashboard: activeState.cohortDashboard,
        privateTracks: activeState.privateTracks,
        seatGroups: activeState.seatGroups,
        orgCredential: activeState.orgCredential,
        ssoBindings: activeState.ssoBindings,
        ssoScimPosture: activeState.ssoScimPosture,
        nowMs: activeState.nowMs,
        initialPane: activeState.initialPane,
        onSubmitByokKey: () => { submittedByokCount += 1 },
      }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('Teams desk harness not mounted')
    for (const [k, v] of Object.entries(patch)) {
      if (k in activeState) activeState[k] = v
    }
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
      name: 'virtual-m5-teams-academies-browser-harness',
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
    lib: { entry: ENTRY_SPEC, name: 'M5TeamsAcademiesBrowserHarness', formats: ['iife'] },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') throw new Error('Failed to build M5 teams academies browser harness JS chunk')
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const NOW_MS = 1_795_000_000_000
const ADMIN_TOKEN = 'idp.meridian.example|admin-01'
const ORG_ID = 'org-meridian-01'
const IDP_ISSUER = 'https://meridian.okta.com/oauth2/aus4x9v2k8p1'

const STANDARD_ORG: OrgRecord = {
  orgId: ORG_ID,
  slug: 'meridian-systems-academy',
  displayName: 'Meridian Systems Academy',
  status: 'active',
  allowedTenantDomains: ['meridian.example'],
  seatLimit: 50,
  seatUnitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
  billingCurrency: 'USD',
  mandatoryZdr: true,
  createdAtMs: NOW_MS - 30 * 86_400_000,
  updatedAtMs: NOW_MS - 60_000,
}

const STANDARD_MEMBERSHIP: OrgMembership = {
  membershipId: 'mem-admin-01',
  orgId: ORG_ID,
  tokenIdentifier: ADMIN_TOKEN,
  role: 'org_admin',
  status: 'active',
  seatId: 'seat-admin-01',
  assignedAtMs: NOW_MS - 10 * 86_400_000,
}

const STANDARD_SEAT: OrgSeatAllocation = {
  seatId: 'seat-admin-01',
  orgId: ORG_ID,
  assignedTokenIdentifier: ADMIN_TOKEN,
  status: 'active',
  unitPriceCents: ORG_SEAT_PRICE_CENTS_MONTHLY,
  billingInterval: 'month',
  billingCurrency: 'USD',
  allocatedAtMs: NOW_MS - 10 * 86_400_000,
  expiresAtMs: NOW_MS + 90 * 86_400_000,
}

const STANDARD_CRED: OrgByokEnvelopeMetadata = {
  orgId: ORG_ID,
  purpose: ORG_BYOK_ENVELOPE_PURPOSE,
  provider: 'openrouter',
  keyId: 'org-byok-key-8f2a',
  keyVersion: 3,
  zdrVerified: true,
  zdrVerifiedAtMs: NOW_MS - 3 * 86_400_000,
  status: 'active',
  allowedModels: ['anthropic/claude-sonnet-4', 'openai/gpt-5'],
}

const STANDARD_COHORT: OrgCohortDashboardInput = {
  orgId: ORG_ID,
  cohortId: 'cohort-202601',
  formalMultiViewerDisclosureApproved: true,
  cohortTotalDistinctLearners: 38,
  publishedPopulation: {
    distinctLearnerCount: 38,
    masteryRatePercent: 74,
    retention30dRatePercent: 68,
    activeWeeklyRatePercent: 86,
    medianSessionsCompleted: 11,
  },
  approvedFilterSliceLabels: {
    'slice-01': 'Engineering Core',
    'slice-02': 'Security Fellows Pilot',
  },
  approvedTrackTitles: {
    'track-01': 'Distributed Systems & Consensus',
    'track-02': 'Production Observability & Tracing',
    'track-03': 'Zero-Trust Cryptography Pilot',
  },
  filterSlices: [
    {
      sliceId: 'slice-01',
      label: 'Engineering Core',
      partitionId: 'part-01',
      partitionRelation: 'independent_overlap',
      distinctLearnerCount: 24,
      masteryRatePercent: 79,
      retention30dRatePercent: 73,
      activeWeeklyRatePercent: 90,
    },
    {
      sliceId: 'slice-02',
      label: 'Security Fellows Pilot',
      partitionId: 'part-02',
      partitionRelation: 'independent_overlap',
      distinctLearnerCount: 4,
      masteryRatePercent: 61,
      retention30dRatePercent: 53,
      activeWeeklyRatePercent: 70,
    },
  ],
  trackCells: [
    {
      trackId: 'track-01',
      trackTitle: 'Distributed Systems & Consensus',
      partitionId: 'part-03',
      partitionRelation: 'independent_overlap',
      distinctLearnerCount: 24,
      masteryRatePercent: 79,
      retention30dRatePercent: 73,
      completionRatePercent: 84,
    },
    {
      trackId: 'track-02',
      trackTitle: 'Production Observability & Tracing',
      partitionId: 'part-04',
      partitionRelation: 'independent_overlap',
      distinctLearnerCount: 14,
      masteryRatePercent: 76,
      retention30dRatePercent: 70,
      completionRatePercent: 81,
    },
    {
      trackId: 'track-03',
      trackTitle: 'Zero-Trust Cryptography Pilot',
      partitionId: 'part-05',
      partitionRelation: 'independent_overlap',
      distinctLearnerCount: 3,
      masteryRatePercent: 62,
      retention30dRatePercent: 54,
      completionRatePercent: 60,
    },
  ],
}

const STANDARD_TRACKS: OrgPrivateTrackSummary[] = [
  {
    trackId: 'org-trk-dist-01',
    orgId: ORG_ID,
    slug: 'distributed-systems-consensus',
    title: 'Distributed Systems & Consensus',
    groundingLabel: 'T0 · Internal RFCs + OER',
    conceptCount: 12,
    cohortLabel: 'Engineering Core',
    status: 'published',
    cohortSuppressed: false,
  },
  {
    trackId: 'org-trk-obs-02',
    orgId: ORG_ID,
    slug: 'production-observability-tracing',
    title: 'Production Observability & Tracing',
    groundingLabel: 'T0 · Engineering Handbook',
    conceptCount: 9,
    cohortLabel: 'Engineering Core',
    status: 'published',
    cohortSuppressed: false,
  },
  {
    trackId: 'org-trk-zt-03',
    orgId: ORG_ID,
    slug: 'zero-trust-crypto-pilot',
    title: 'Zero-Trust Cryptography Pilot',
    groundingLabel: 'T0 · Security Standards',
    conceptCount: 6,
    cohortLabel: 'Security Fellows',
    status: 'pilot_suppressed',
    cohortSuppressed: true,
  },
]

const STANDARD_GROUPS: OrgScimSeatGroupSummary[] = [
  {
    groupId: 'grp-eng-01',
    orgId: ORG_ID,
    name: 'Engineering Core',
    scimGroupKey: 'scim-grp-eng-core',
    assignedSeatCount: 24,
    assignedTrackCount: 3,
    note: 'SCIM synced · Personal mastery stays portable',
  },
  {
    groupId: 'grp-sec-02',
    orgId: ORG_ID,
    name: 'Security Fellows',
    scimGroupKey: 'scim-grp-sec-fellows',
    assignedSeatCount: 4,
    assignedTrackCount: 1,
    note: 'SCIM synced · Pilot metrics withheld until at least 5 contributors',
  },
]

const STANDARD_BINDING: OrgSsoIdentityBinding = {
  bindingId: 'sso-bind-01',
  orgId: ORG_ID,
  idpId: 'idp-okta-01',
  idpIssuer: IDP_ISSUER,
  externalSubject: '00u8f9a1b2c3d4e5',
  protocol: 'oidc',
  canonicalTokenIdentifier: ADMIN_TOKEN,
  status: 'active',
  verifiedAtMs: NOW_MS - 5 * 86_400_000,
}

const STANDARD_POSTURE: OrgSsoScimPostureSummary = {
  orgId: ORG_ID,
  idpDisplayName: 'Okta Workforce Identity',
  idpIssuer: IDP_ISSUER,
  protocols: ['oidc', 'saml2'],
  scimEnabled: true,
  scimTokenSuffix: '4c9d',
  lastSyncedLabel: 'Synced 18m ago',
}

const WORST_CASE_ORG: OrgRecord = {
  ...STANDARD_ORG,
  slug: 'northbridge-biomedical-distributed-systems-fellowship-2026',
  displayName: 'Northbridge Biomedical & Distributed Systems Continuing Education Consortium — EMEA/APAC Fellowship Academy',
  seatLimit: 150,
}

const WORST_CASE_TRACKS: OrgPrivateTrackSummary[] = [
  {
    trackId: 'org-trk-worst-01',
    orgId: ORG_ID,
    slug: 'distributed-consensus-clinical-pharmacokinetics-2026-fall',
    title: 'Longitudinal Distributed Consensus, Clinical Pharmacokinetics & Regulatory Audit Verification Curriculum (2026 Fall Cohort B)',
    groundingLabel: 'T0 · Verified Clinical & Engineering Standards Corpus',
    conceptCount: 18,
    cohortLabel: 'EMEA/APAC Clinical Infrastructure Fellows',
    status: 'published',
    cohortSuppressed: false,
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

async function measureVisibleTouchTargets(targetPage: Page) {
  return targetPage.evaluate(() => {
    const controls = Array.from(document.querySelectorAll<HTMLElement>(
      '[data-testid="teams-governance-desk"] button, [data-testid="teams-governance-desk"] select, [data-testid="teams-governance-desk"] input',
    ))
    return controls
      .filter((el) => {
        const rect = el.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'
      })
      .map(el => ({
        tag: el.tagName.toLowerCase(),
        testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 28) ?? '',
        height: Math.round(el.getBoundingClientRect().height * 10) / 10,
        width: Math.round(el.getBoundingClientRect().width * 10) / 10,
      }))
  })
}

const BASE_MOUNT: MountDeskOptions = {
  authenticatedTokenIdentifier: ADMIN_TOKEN,
  requestedOrgId: ORG_ID,
  organization: STANDARD_ORG,
  membership: STANDARD_MEMBERSHIP,
  seat: STANDARD_SEAT,
  activeSeatCount: 38,
  cohortDashboard: STANDARD_COHORT,
  privateTracks: STANDARD_TRACKS,
  seatGroups: STANDARD_GROUPS,
  orgCredential: STANDARD_CRED,
  ssoBindings: [STANDARD_BINDING],
  ssoScimPosture: STANDARD_POSTURE,
  nowMs: NOW_MS,
}

describe('M5-03B-UI Teams & Academies Split Governance Desk real Chromium + WCAG 2.1 AA verification', () => {
  beforeAll(async () => {
    const builtJson = execFileSync(process.execPath, ['--input-type=module', '-e', BUILD_HARNESS_SCRIPT], {
      encoding: 'utf8',
      maxBuffer: 40 * 1024 * 1024,
    })
    const { js, css } = JSON.parse(builtJson) as { js: string; css: string }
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
  <title>M5-03B Teams & Academies Split Governance Desk verification</title>
</head>
<body class="bg-background text-foreground">
  <main id="main-content"><div id="app"></div></main>
</body>
</html>`)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: js })

    expect(pageErrors).toEqual([])
    expect(await page.evaluate(() => Boolean(window.__m5TeamsDeskTest))).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, >= 44px touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const screenshotDir = process.env.M5_TEAMS_SCREENSHOT_DIR
    if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const scenarios: Array<{ name: string; options: MountDeskOptions; captureScreenshot?: boolean }> = [
      { name: 'dashboard_active', options: { ...BASE_MOUNT, initialPane: 'mastery' }, captureScreenshot: true },
      {
        name: 'cohort_suppressed',
        options: {
          ...BASE_MOUNT,
          initialPane: 'mastery',
          cohortDashboard: {
            ...STANDARD_COHORT,
            cohortTotalDistinctLearners: 4,
            publishedPopulation: { distinctLearnerCount: 4, masteryRatePercent: 81, retention30dRatePercent: 72, activeWeeklyRatePercent: 85, medianSessionsCompleted: 7 },
            filterSlices: [],
            trackCells: [],
          },
        },
        captureScreenshot: true,
      },
      {
        name: 'disclosure_hold',
        options: {
          ...BASE_MOUNT,
          initialPane: 'mastery',
          cohortDashboard: { ...STANDARD_COHORT, formalMultiViewerDisclosureApproved: false },
        },
      },
      { name: 'tracks_seats', options: { ...BASE_MOUNT, initialPane: 'tracks' }, captureScreenshot: true },
      { name: 'byok_zdr_sso', options: { ...BASE_MOUNT, initialPane: 'policy' }, captureScreenshot: true },
      {
        name: 'zdr_blocked',
        options: { ...BASE_MOUNT, initialPane: 'policy', orgCredential: null },
        captureScreenshot: true,
      },
      {
        name: 'empty',
        options: {
          ...BASE_MOUNT,
          organization: { ...STANDARD_ORG, mandatoryZdr: false, seatLimit: 25 },
          activeSeatCount: 0,
          cohortDashboard: null,
          privateTracks: [],
          seatGroups: [],
          orgCredential: null,
        },
        captureScreenshot: true,
      },
      {
        name: 'worst_case',
        options: {
          ...BASE_MOUNT,
          checkingAccess: true,
          organization: WORST_CASE_ORG,
          activeSeatCount: 148,
          privateTracks: WORST_CASE_TRACKS,
          initialPane: 'tracks',
        },
      },
      { name: 'disabled', options: { ...BASE_MOUNT, enabled: false } },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m5TeamsDeskTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m5TeamsDeskTest.mount(opts), scenario.options)

          if (scenario.name === 'disabled') {
            expect(await page.locator('[data-testid="teams-governance-desk"]').count()).toBe(0)
            continue
          }

          const violations = await runAxeAudit(page)
          expect(violations, `axe ${viewport.label} / ${theme} / ${scenario.name}`).toEqual([])

          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
          expect(overflow, `overflow ${viewport.label} / ${theme} / ${scenario.name}`).toBeLessThanOrEqual(1)

          const targets = await measureVisibleTouchTargets(page)
          for (const target of targets) {
            expect(target.height, `touch height ${viewport.label} / ${theme} / ${scenario.name} / ${target.tag}:${target.testId}`).toBeGreaterThanOrEqual(44)
          }

          if (scenario.name === 'cohort_suppressed') {
            const html = await page.evaluate(() => document.body.innerHTML)
            expect(html).toContain('insufficient_data_suppressed')
            expect(html).not.toContain('81%')
          }

          if (scenario.name === 'worst_case') {
            const disabledState = await page.evaluate(() => ({
              createTrack: document.querySelector('[data-testid="teams-create-track-cta"]')?.getAttribute('aria-disabled'),
              adjustSeats: document.querySelector('[data-testid="teams-adjust-seats-cta"]')?.getAttribute('aria-disabled'),
            }))
            expect(disabledState.createTrack).toBe('true')
            expect(disabledState.adjustSeats).toBe('true')
          }

          if (screenshotDir && scenario.captureScreenshot && viewport.label !== 'mobile-320') {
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

  it('matches Split Governance Desk geometry, collapses mobile rail via Browse sections, pins zdr_blocked across panes, wipes write-only key, and retains keyboard focus', async () => {
    // 1. Desktop 1200px geometry: 316px left rail + <= 860px right inspector + zero role="tablist"
    await page.setViewportSize({ width: 1200, height: 860 })
    await page.evaluate(() => window.__m5TeamsDeskTest.setTheme('dark'))
    await page.evaluate(opts => window.__m5TeamsDeskTest.mount(opts), { ...BASE_MOUNT, initialPane: 'mastery', orgCredential: null })

    const desktopMetrics = await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="teams-governance-rail"]') as HTMLElement
      const inspector = document.querySelector('[data-testid="teams-inspector"]') as HTMLElement
      const mobileBtn = document.querySelector('[data-testid="teams-mobile-browse-btn"]') as HTMLElement
      return {
        railWidth: Math.round(rail.getBoundingClientRect().width),
        inspectorWidth: Math.round(inspector.getBoundingClientRect().width),
        mobileBtnVisible: mobileBtn.getBoundingClientRect().width > 0,
        tablistCount: document.querySelectorAll('[role="tablist"]').length,
      }
    })
    expect(desktopMetrics.railWidth).toBe(316)
    expect(desktopMetrics.inspectorWidth).toBeLessThanOrEqual(860)
    expect(desktopMetrics.mobileBtnVisible).toBe(false)
    expect(desktopMetrics.tablistCount).toBe(0)

    // Pinned zdr_blocked alert visible across mastery -> tracks -> policy panes
    expect(await page.getByTestId('teams-zdr-blocked-alert').isVisible()).toBe(true)
    await page.getByTestId('teams-rail-btn-tracks').click()
    expect(await page.getByTestId('teams-pane-tracks').isVisible()).toBe(true)
    expect(await page.getByTestId('teams-zdr-blocked-alert').isVisible()).toBe(true)

    // Click "Configure ZDR-verified org key" -> jumps to policy pane, opens & focuses write-only password input, submits & clears secret immediately
    await page.getByTestId('teams-zdr-configure-cta').click()
    await page.getByTestId('teams-byok-key-input').waitFor({ state: 'visible' })
    const secretVal = 'sk-or-v1-browser-ephemeral-secret-5544'
    await page.getByTestId('teams-byok-key-input').fill(secretVal)
    await page.getByTestId('teams-submit-byok-cta').click()
    expect(await page.evaluate(() => window.__m5TeamsDeskTest.getSubmittedByokCount())).toBe(1)
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(secretVal)
    expect(await page.getByTestId('teams-zdr-blocked-alert').isVisible()).toBe(true)

    // 2. Focus retention when checkingAccess flips false -> true while focused on gated button
    await page.getByTestId('teams-rotate-key-cta').focus()
    await page.evaluate(() => window.__m5TeamsDeskTest.updateProps({ checkingAccess: true }))
    await page.getByTestId('teams-checking-access-banner').waitFor({ state: 'visible' })
    const focusHeldOnChecking = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="teams-governance-desk"]')
      return Boolean(root && document.activeElement && root.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusHeldOnChecking).toBe(true)
    await page.evaluate(() => window.__m5TeamsDeskTest.updateProps({ checkingAccess: false }))

    // 3. Mobile 390px disclosure collapse via "Browse sections" + keyboard navigation + focus retention
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(opts => window.__m5TeamsDeskTest.mount(opts), { ...BASE_MOUNT, initialPane: 'mastery' })
    const browseBtn = page.getByTestId('teams-mobile-browse-btn')
    expect(await browseBtn.isVisible()).toBe(true)
    expect(await browseBtn.getAttribute('aria-expanded')).toBe('false')
    expect(await page.getByTestId('teams-rail-body').isVisible()).toBe(false)

    await browseBtn.focus()
    await page.keyboard.press('Enter')
    expect(await browseBtn.getAttribute('aria-expanded')).toBe('true')
    expect(await page.getByTestId('teams-rail-body').isVisible()).toBe(true)

    // Rapid keyboard/click switches collapse rail and never drop focus to document.body
    await page.getByTestId('teams-rail-btn-tracks').click()
    expect(await page.getByTestId('teams-pane-tracks').isVisible()).toBe(true)
    expect(await browseBtn.getAttribute('aria-expanded')).toBe('false')
    const focusAfterMobileSwitch = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="teams-governance-desk"]')
      return Boolean(root && document.activeElement && root.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusAfterMobileSwitch).toBe(true)

    // 4. Mid-session revocation wipes org text immediately and moves focus into access-denied alert
    await page.evaluate(revokedMembership => window.__m5TeamsDeskTest.updateProps({
      membership: revokedMembership,
    }), { ...STANDARD_MEMBERSHIP, status: 'revoked', seatId: null, revokedAtMs: NOW_MS })
    await page.getByTestId('teams-access-denied-panel').waitFor({ state: 'visible' })
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('Meridian Systems Academy')
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain('Distributed Systems & Consensus')

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    expect(networkRequests).toEqual([])
  }, 60_000)
})
