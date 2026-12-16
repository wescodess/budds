// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  computeEvidenceCommitmentDigest,
  generateCompetenceSigningKeyPair,
  signCompetenceCertificate,
  verifyCompetenceCertificate,
  type CapstoneDeliverableAttachment,
  type CapstoneLifecycleState,
  type CapstoneLocalLabSummary,
  type CapstoneSealedDefenseVerdict,
  type CapstoneWithdrawalAuthority,
  type PublicCompetenceVerificationProjection,
} from '../../../shared/learn-m5-capstones'

interface MountCapstoneOptions {
  enabled?: boolean
  checkingAccess?: boolean
  showBackAction?: boolean
  linkConsentEnabled?: boolean
  previouslyRevokedOrWithdrawn?: boolean
  lifecycleState?: CapstoneLifecycleState | null
  subjectTitle?: string | null
  milestoneTitle?: string | null
  capstoneTitle?: string | null
  capabilityLabel?: string | null
  deliverable?: unknown
  writeup?: unknown
  localLabSummary?: unknown
  localBridgeMeta?: unknown
  prerequisites?: unknown
  sealedDefense?: unknown
  publicVerification?: unknown
  withdrawalAuthority?: CapstoneWithdrawalAuthority | null
  revocationState?: 'active' | 'revoked' | null
  nowMs?: number
  initialStation?: 'apply' | 'defense' | 'verify'
}

declare global {
  interface Window {
    __m5CapstonesTest: {
      mount: (options: MountCapstoneOptions) => void
      updateProps: (patch: MountCapstoneOptions) => void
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

const ENTRY_SPEC = 'virtual:m5-capstones-browser-entry.js'
const VIRTUAL_ENTRY = '\\0virtual:m5-capstones-browser-entry.js'
const CSS_SPEC = 'virtual:m5-capstones-tailwind.css'
const VIRTUAL_CSS = '\\0virtual:m5-capstones-tailwind.css'

const appDir = resolve('app').replace(/\\\\/g, '/')
const rawCss = readFileSync(resolve('app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\\s+url\\([^)]*\\);?/g, '')
  .replace(/@import\\s+"tailwindcss"\\s+source\\("[^"]*"\\);/, \`@import "tailwindcss" source("\${appDir}");\`)

const entrySource = \`
import '\${CSS_SPEC}'
import { createApp, h, reactive } from 'vue'
import CapstoneQuietVoidFolio from '~/components/learn-v2/capstones/CapstoneQuietVoidFolio.vue'

let activeApp = null
let activeState = null

window.__m5CapstonesTest = {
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
      linkConsentEnabled: options.linkConsentEnabled ?? false,
      previouslyRevokedOrWithdrawn: options.previouslyRevokedOrWithdrawn ?? false,
      lifecycleState: options.lifecycleState ?? null,
      subjectTitle: options.subjectTitle ?? 'Distributed Systems & Storage Engines',
      milestoneTitle: options.milestoneTitle ?? 'Milestone 3 · Consensus & Crash Recovery',
      capstoneTitle: options.capstoneTitle ?? 'Fault-Tolerant Raft Log Replication & Write-Ahead Storage Engine',
      capabilityLabel: options.capabilityLabel ?? 'Applied Distributed Storage · Raft Consensus & WAL Durability',
      deliverable: options.deliverable ?? null,
      writeup: options.writeup ?? null,
      localLabSummary: options.localLabSummary ?? null,
      localBridgeMeta: options.localBridgeMeta ?? null,
      prerequisites: options.prerequisites ?? null,
      sealedDefense: options.sealedDefense ?? null,
      publicVerification: options.publicVerification ?? null,
      withdrawalAuthority: options.withdrawalAuthority,
      revocationState: options.revocationState ?? 'active',
      nowMs: options.nowMs,
      initialStation: options.initialStation,
    })

    activeApp = createApp({
      render: () => h(CapstoneQuietVoidFolio, { ...activeState }),
    })
    activeApp.mount(target)
  },
  updateProps(patch) {
    if (!activeState) throw new Error('Capstones harness not mounted')
    Object.assign(activeState, patch)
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
      name: 'virtual-m5-capstones-browser-harness',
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
      name: 'M5CapstonesBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && String(item.fileName).endsWith('.css'))
if (!jsChunk || jsChunk.type !== 'chunk') throw new Error('Failed to build M5 capstones browser harness JS chunk')
const cssSource = cssAsset && cssAsset.type === 'asset' ? String(cssAsset.source) : ''
process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssSource }))
`

const BASE_NOW_MS = 1_765_800_000_000
const COMMIT_SHA = '9f4c2a8e1b0d7c3f4a19e2d8b6c5a4f3e2d1c0b9'
const DELIVERABLE_SHA256 = '7d3a91c4e802f6b19a03d7e4c5128a6b0f9e4d3c2b1a0987654321fedcbab51f'
const MANIFEST_SHA256 = '1b84e2c9a701d5f3e8c2b4a6901d3e5f7a9c1b3d5e7f9a1c3b5d7e9f1a3c2d8e'
const STDOUT_SHA256 = '2c95f3d0b812e6a4f9d3c5b7012e4f6a8b0d2c4e6f8a0b2d4c6e8f0a2b4d3e9f'
const RUBRIC_SHA256 = '3d06a4e1c923f7b5a0e4d6c8123f5a7b9c1e3d5f7a9b1c3e5d7f9a1b3c5e4f0a'
const SOURCE_SHA256 = '4e17b5f2da34a8c6b1f5e7d9234a6b8cad2f4e6a8b0c2d4f6e8a0b2c4d6f5a1b'
const SOURCE_URL_1 = 'https://raft.github.io/raft.pdf'
const SOURCE_URL_2 = 'https://dataintensive.net/chapters/consensus'
const CAPABILITY_LABEL = 'Applied Distributed Storage · Raft Consensus & WAL Durability'
const MILESTONE_TITLE = 'Milestone 3 · Consensus & Crash Recovery'

const SAMPLE_DELIVERABLE: CapstoneDeliverableAttachment = {
  mode: LEARN_M5_CAPSTONE_MODE,
  capstoneId: 'cap-raft-wal',
  ownerKey: 'usr_owner_demo',
  milestoneId: 'ms-raft-consensus',
  objectiveId: 'obj-raft-wal',
  kind: 'github_repo',
  title: 'Fault-Tolerant Raft Log Replication & Write-Ahead Storage Engine',
  summary: 'Implements leader append pipeline, CRC32-framed WAL segments, and snapshot truncation across 3-node simulated partitions.',
  artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
  revisionPinKind: 'git_commit_sha',
  artifactRevision: COMMIT_SHA,
  deliverableSha256: DELIVERABLE_SHA256,
  attachedAtMs: BASE_NOW_MS - 3_600_000,
}

const SAMPLE_WRITEUP = {
  filename: 'raft-wal-tradeoffs-memo.md',
  wordCountLabel: '1,420 words',
  updatedAtLabel: 'Dec 14, 2026 · 20:15 UTC',
  excerpt: 'Batched fsync per append group cuts write amplification by 4.1x while preserving majority durability before commit index advancement.',
}

const SAMPLE_BRIDGE: CapstoneLocalLabSummary = {
  contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  lane: 'budds_bridge',
  ownerKey: 'usr_owner_demo',
  capstoneId: 'cap-raft-wal',
  objectiveId: 'obj-raft-wal',
  artifactRevision: COMMIT_SHA,
  approvedTestManifestDigest: MANIFEST_SHA256,
  assessmentRevision: 1,
  idempotencyKey: 'bridge_run_raft_001',
  runner: 'typescript',
  passedCount: 14,
  failedCount: 0,
  stdoutSha256: STDOUT_SHA256,
  diffStats: { filesChanged: 11, insertions: 428, deletions: 62 },
  executedAtMs: BASE_NOW_MS - 120_000,
  signedAtMs: BASE_NOW_MS - 115_000,
  expiresAtMs: BASE_NOW_MS + 600_000,
  signature: `sig_${'a'.repeat(48)}`,
}

const SAMPLE_BRIDGE_META = {
  workstationLabel: 'MacBook-Pro-M4.local',
  bridgeVersion: 'budds-bridge v0.9.4 (MIT)',
  commandLabel: 'npx budds-bridge run raft-chaos-suite --commit 9f4c2a8e',
}

const SAMPLE_PREREQS = [
  { objectiveId: 'obj-quorum', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Quorum leader election & split-vote recovery', spanLabel: '38 days · 3 spaced checks', citationIndex: 1 },
  { objectiveId: 'obj-compaction', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Log compaction & snapshot installation', spanLabel: '34 days · 3 spaced checks', citationIndex: 1 },
  { objectiveId: 'obj-read-leases', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Linearizable read leases under network partition', spanLabel: '31 days · 3 spaced checks', citationIndex: 2 },
]

const SAMPLE_DEFENSE: CapstoneSealedDefenseVerdict = {
  submissionId: 'sub-defense-901',
  defenseAttemptId: 'att-defense-901',
  caseId: 'srv_case_raft_01',
  ownerKey: 'usr_owner_demo',
  capstoneId: 'cap-raft-wal',
  objectiveId: 'obj-raft-wal',
  artifactRevisionId: COMMIT_SHA,
  deliverableSha256: DELIVERABLE_SHA256,
  assessmentRevision: 1,
  rubricCommitHash: RUBRIC_SHA256,
  sealedAt: BASE_NOW_MS - 1_800_000,
  independentUnassisted: true,
  passed: true,
  authoritative: true,
  scoringStatus: 'scored',
  assistanceState: 'unassisted',
  scorePercent: 92,
  allEssentialCriteriaMet: true,
  provenanceTier: 'T0',
  t0EvidenceChainValid: true,
  sourceDependencies: [
    { canonicalUrl: SOURCE_URL_1, sourceSnapshotId: 'snap-raft-01' },
    { canonicalUrl: SOURCE_URL_2, sourceSnapshotId: 'snap-ddia-09' },
  ],
  scoredAtMs: BASE_NOW_MS - 900_000,
}

let verifiedProjection: PublicCompetenceVerificationProjection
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
      '[data-testid="capstone-quiet-void-folio"] button, [data-testid="capstone-quiet-void-folio"] input, [data-testid="capstone-quiet-void-folio"] summary, [data-testid="capstone-quiet-void-folio"] [role="switch"]',
    ))
    return controls.map(el => ({
      tag: el.tagName.toLowerCase(),
      testId: el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 28) ?? '',
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    }))
  })
}

describe('M5-01B-UI Applied Capstones real Chromium + WCAG 2.1 AA + Quiet Capstone Folio verification', () => {
  beforeAll(async () => {
    const pair = await generateCompetenceSigningKeyPair()
    const commitment = computeEvidenceCommitmentDigest({
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      capstoneId: 'cap-raft-wal',
      milestoneId: 'ms-raft-consensus',
      artifactRevision: COMMIT_SHA,
      defenseSubmissionId: 'sub-defense-901',
      defenseAttemptId: 'att-defense-901',
      defenseCaseId: 'srv_case_raft_01',
      prerequisiteObjectiveIds: ['obj-quorum', 'obj-compaction', 'obj-read-leases'],
      sourceSnapshotDigests: [SOURCE_SHA256],
    })
    const envelope = await signCompetenceCertificate(
      {
        schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
        issuer: COMPETENCE_LINK_ISSUER,
        credentialRef: 'cred_9k7x2m4q8p1w6n3v8t5y',
        keyId: 'budds-ed25519-2026-q4',
        capabilityLabel: CAPABILITY_LABEL,
        milestoneTitle: MILESTONE_TITLE,
        awardedAt: BASE_NOW_MS - 600_000,
        issuedAt: BASE_NOW_MS - 300_000,
        expiresAt: BASE_NOW_MS + 365 * 86_400_000,
        policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
        evidenceCommitmentDigest: commitment,
      },
      {
        keyId: 'budds-ed25519-2026-q4',
        privateKey: pair.privateKey,
        approvedLabels: { capabilityLabel: CAPABILITY_LABEL, milestoneTitle: MILESTONE_TITLE },
      },
    )
    verifiedProjection = await verifyCompetenceCertificate(envelope, {
      keyRegistry: [{ keyId: 'budds-ed25519-2026-q4', algorithm: 'Ed25519', status: 'active', publicKeyJwk: pair.publicKeyJwk }],
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      nowMs: BASE_NOW_MS,
      ownerDeleted: false,
      revocationState: 'active',
      previouslyRevokedOrWithdrawn: false,
      phaseELadderReady: true,
      allPrerequisitesRetained: true,
      backingSourceUrls: [SOURCE_URL_1, SOURCE_URL_2],
      approvedLabels: { capabilityLabel: CAPABILITY_LABEL, milestoneTitle: MILESTONE_TITLE },
    })

    const builtJson = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', BUILD_HARNESS_SCRIPT],
      { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 },
    )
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
  <title>M5-01B-UI Quiet Capstone Folio verification</title>
</head>
<body class="bg-background text-foreground">
  <main id="main-content"><div id="app"></div></main>
</body>
</html>`)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ content: js })

    expect(pageErrors).toEqual([])
    expect(await page.evaluate(() => Boolean(window.__m5CapstonesTest))).toBe(true)
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1 AA, zero overflow, >= 44px touch targets, and zero console errors across 1200px, 390px, and 320px in Dark and Light themes', async () => {
    const screenshotDir = process.env.M5_CAPSTONES_SCREENSHOT_DIR
    if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

    const viewports = [
      { label: 'desktop-1200', width: 1200, height: 860 },
      { label: 'mobile-390', width: 390, height: 844 },
      { label: 'mobile-320', width: 320, height: 700 },
    ] as const
    const themes = ['dark', 'light'] as const

    const baseMount: MountCapstoneOptions = {
      enabled: true,
      checkingAccess: false,
      showBackAction: false,
      deliverable: SAMPLE_DELIVERABLE,
      writeup: SAMPLE_WRITEUP,
      localLabSummary: SAMPLE_BRIDGE,
      localBridgeMeta: SAMPLE_BRIDGE_META,
      prerequisites: SAMPLE_PREREQS,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      nowMs: BASE_NOW_MS,
    }

    const scenarios: Array<{
      name: string
      options: MountCapstoneOptions
      afterMount?: () => Promise<void>
      captureScreenshot?: boolean
    }> = [
      {
        name: 'empty-unstarted',
        options: { ...baseMount, lifecycleState: null, deliverable: null, writeup: null, localLabSummary: null },
        captureScreenshot: true,
      },
      {
        name: 'bridge-recorded',
        options: { ...baseMount, lifecycleState: 'local_outcome_recorded', initialStation: 'apply' },
        captureScreenshot: true,
      },
      {
        name: 'defense-handoff',
        options: { ...baseMount, lifecycleState: 'defense_pending', initialStation: 'defense' },
        captureScreenshot: true,
      },
      {
        name: 'defense-scored-failed',
        options: {
          ...baseMount,
          lifecycleState: 'defense_scored',
          sealedDefense: { ...SAMPLE_DEFENSE, passed: false, scorePercent: 62, allEssentialCriteriaMet: false },
          initialStation: 'defense',
        },
      },
      {
        name: 'owner-deleted-redacted',
        options: {
          ...baseMount,
          lifecycleState: 'capstone_awarded',
          sealedDefense: SAMPLE_DEFENSE,
          publicVerification: {
            schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
            issuer: COMPETENCE_LINK_ISSUER,
            credentialRef: 'cred_9k7x2m4q8p1w6n3v8t5y',
            status: 'unavailable',
            verified: false,
            reason: 'owner_deleted',
            reissuanceRequired: true,
            verifiedAt: BASE_NOW_MS,
          },
          initialStation: 'apply',
        },
      },
      {
        name: 'awarded-verified',
        options: {
          ...baseMount,
          lifecycleState: 'capstone_awarded',
          sealedDefense: SAMPLE_DEFENSE,
          publicVerification: verifiedProjection,
          linkConsentEnabled: true,
          initialStation: 'verify',
        },
        captureScreenshot: true,
      },
      {
        name: 'awarded-revoke-confirm',
        options: {
          ...baseMount,
          lifecycleState: 'capstone_awarded',
          sealedDefense: SAMPLE_DEFENSE,
          publicVerification: verifiedProjection,
          linkConsentEnabled: true,
          initialStation: 'verify',
        },
        afterMount: async () => {
          await page.getByTestId('capstone-open-revoke-btn').click()
          await page.getByTestId('capstone-revoke-confirm').waitFor({ state: 'visible' })
        },
      },
      {
        name: 'revoked-owner',
        options: {
          ...baseMount,
          lifecycleState: 'capstone_awarded',
          sealedDefense: SAMPLE_DEFENSE,
          publicVerification: verifiedProjection,
          revocationState: 'revoked',
          initialStation: 'verify',
        },
        captureScreenshot: true,
      },
      {
        name: 'withdrawn-source',
        options: {
          ...baseMount,
          lifecycleState: 'capstone_awarded',
          sealedDefense: SAMPLE_DEFENSE,
          publicVerification: verifiedProjection,
          withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [SOURCE_URL_1] },
        },
      },
      {
        name: 'checking-access-worst-case',
        options: {
          ...baseMount,
          checkingAccess: true,
          showBackAction: true,
          lifecycleState: 'local_outcome_recorded',
          milestoneTitle: 'Milestone 3 · Multi-Region Quorum Consensus, Deterministic Snapshot Compaction & Crash Recovery',
          capstoneTitle: 'Distributed Consensus, Multi-Region Quorum Reconfiguration, Snapshot Compaction & Deterministic Crash-Recovery Write-Ahead Storage Engine Capstone (2026-Q4)',
          capabilityLabel: 'Applied Distributed Storage & Consensus Engineering · Deterministic Raft Log Replication & Crash Recovery',
        },
        captureScreenshot: true,
      },
    ]

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const theme of themes) {
        await page.evaluate(t => window.__m5CapstonesTest.setTheme(t), theme)
        for (const scenario of scenarios) {
          await page.evaluate(opts => window.__m5CapstonesTest.mount(opts), scenario.options)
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

          if (scenario.name === 'withdrawn-source' || scenario.name === 'owner-deleted-redacted') {
            const text = await page.evaluate(() => document.body.textContent ?? '')
            expect(text).not.toContain('raft-wal-engine')
            expect(text).not.toContain('raft-wal-tradeoffs-memo.md')
            expect(text).not.toContain(CAPABILITY_LABEL)
            expect(await page.locator('[data-testid="capstone-station-switcher"]').count()).toBe(0)
          }

          if (scenario.name === 'checking-access-worst-case') {
            const gatedState = await page.evaluate(() => {
              const dock = document.querySelector('[data-testid="capstone-dock-primary"]') as HTMLButtonElement | null
              const back = document.querySelector('[data-testid="capstone-back-button"]') as HTMLButtonElement | null
              return {
                dockDisabled: dock?.disabled === true && dock?.getAttribute('aria-disabled') === 'true',
                backDisabled: back?.disabled === true && back?.getAttribute('aria-disabled') === 'true',
              }
            })
            expect(gatedState.dockDisabled).toBe(true)
            expect(gatedState.backDisabled).toBe(true)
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

  it('matches Concept 1 Quiet Capstone Folio geometry and preserves keyboard focus across swaps and live withdrawal', async () => {
    await page.setViewportSize({ width: 1200, height: 860 })
    await page.evaluate(() => window.__m5CapstonesTest.setTheme('dark'))
    await page.evaluate(opts => window.__m5CapstonesTest.mount(opts), {
      enabled: true,
      checkingAccess: false,
      lifecycleState: 'capstone_awarded',
      deliverable: SAMPLE_DELIVERABLE,
      writeup: SAMPLE_WRITEUP,
      localLabSummary: SAMPLE_BRIDGE,
      localBridgeMeta: SAMPLE_BRIDGE_META,
      prerequisites: SAMPLE_PREREQS,
      sealedDefense: SAMPLE_DEFENSE,
      publicVerification: verifiedProjection,
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      nowMs: BASE_NOW_MS,
      linkConsentEnabled: true,
      initialStation: 'verify',
    })

    const metrics = await page.evaluate(() => {
      const frame = document.querySelector('[data-testid="capstone-folio-frame"]') as HTMLElement
      const dock = document.querySelector('[data-testid="capstone-folio-dock"]') as HTMLElement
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

    // Keyboard open revoke -> focus lands on confirm revoke button -> cancel returns focus to open revoke button
    await page.getByTestId('capstone-open-revoke-btn').focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('capstone-revoke-confirm').waitFor({ state: 'visible' })
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('capstone-confirm-revoke-btn')

    await page.getByTestId('capstone-cancel-revoke-btn').click()
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('capstone-open-revoke-btn')

    // Live canonical source withdrawal moves keyboard focus into the alert heading (never document.body)
    await page.evaluate(url => window.__m5CapstonesTest.updateProps({
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [url] },
    }), SOURCE_URL_1)
    await page.getByTestId('capstone-withdrawn-panel').waitFor({ state: 'visible' })
    const focusInsideAlert = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="capstone-withdrawn-panel"]')
      return Boolean(panel && document.activeElement && panel.contains(document.activeElement) && document.activeElement !== document.body)
    })
    expect(focusInsideAlert).toBe(true)

    // Dropping withdrawalAuthority to null after withdrawal stays fail-closed in real browser
    await page.evaluate(() => window.__m5CapstonesTest.updateProps({ withdrawalAuthority: null }))
    await page.getByTestId('capstone-withdrawn-panel').waitFor({ state: 'visible' })
    const afterNullText = await page.evaluate(() => document.body.textContent ?? '')
    expect(afterNullText).not.toContain('raft-wal-engine')
    expect(afterNullText).not.toContain(CAPABILITY_LABEL)
  }, 60_000)
})
