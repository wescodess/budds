// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { checkLayout } from '../../../scripts/design-capture-checks.mjs'

const ROOT = process.cwd()

const BUILD_SCRIPT = `
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ROOT = process.cwd()
const HARNESS_ENTRY = '\\0learn-replacement-recovery-browser-harness'
const HARNESS_SOURCE = \`
import { createApp, h, reactive, ref } from 'vue'
import '\${resolve(ROOT, 'app/assets/css/tailwind.css').replaceAll('\\\\', '/')}'
import RevisionReplacementRecovery from '\${resolve(ROOT, 'app/components/learn/RevisionReplacementRecovery.vue').replaceAll('\\\\', '/')}'

const onlineState = ref(true)
globalThis.__setRecoveryOnline = (v) => { onlineState.value = Boolean(v) }
globalThis.__getRecoveryOnlineRef = () => onlineState

let app = null
const state = reactive({ props: {} })

globalThis.__mountRecovery = (props) => {
  const root = document.getElementById('app')
  if (app) {
    app.unmount()
    app = null
  }
  state.props = props
  app = createApp({
    render() {
      return h('main', { class: 'mx-auto w-full max-w-3xl p-4 sm:p-6' }, [
        h('h1', { class: 'sr-only' }, 'Revision replacement recovery verification'),
        h(RevisionReplacementRecovery, state.props),
      ])
    },
  })
  app.mount(root)
}

globalThis.__updateRecoveryProps = (nextProps) => {
  state.props = { ...state.props, ...nextProps }
}
\`

const built = await build({
  root: ROOT,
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
      '~': resolve(ROOT, 'app'),
      '@': resolve(ROOT, 'app'),
      '#shared': resolve(ROOT, 'shared'),
    },
  },
  plugins: [
    tailwindcss(),
    vue(),
    {
      name: 'recovery-browser-harness',
      enforce: 'pre',
      resolveId(id) {
        if (id === HARNESS_ENTRY) return HARNESS_ENTRY
        if (id === '~/composables/useOnlineStatus' || id.endsWith('/composables/useOnlineStatus')) {
          return '\\0mock-online-status'
        }
        return null
      },
      load(id) {
        if (id === HARNESS_ENTRY) return HARNESS_SOURCE
        if (id === '\\0mock-online-status') {
          return 'export function useOnlineStatus() { return { isOnline: globalThis.__getRecoveryOnlineRef() } }'
        }
        return null
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: HARNESS_ENTRY,
      output: { format: 'iife', name: 'RecoveryBrowserHarness' },
    },
  },
})

const outputs = Array.isArray(built) ? built : [built]
let js = ''
let css = ''
for (const bundle of outputs) {
  for (const item of bundle.output) {
    if (item.type === 'chunk') js += item.code
    if (item.type === 'asset' && item.fileName.endsWith('.css')) css += String(item.source)
  }
}
process.stdout.write(JSON.stringify({ js, css }))
`

let browser: Browser
let context: BrowserContext
let page: Page
const pageErrors: string[] = []

describe('RevisionReplacementRecovery real Chromium & WCAG 2.1/2.2 AA browser audit (D17 / #466)', () => {
  beforeAll(async () => {
    // Build outside Vitest's module transforms; bundle stays strictly in memory.
    const raw = execFileSync(process.execPath, ['--input-type=module', '-e', BUILD_SCRIPT], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    })
    const parsed = JSON.parse(raw) as { js: string, css: string }
    const jsCode = parsed.js
    let cssCode = parsed.css

    const approvedHtml = readFileSync(resolve(ROOT, 'docs/design/learn-session-recovery/approved.html'), 'utf8')
    const fontStyleMatch = approvedHtml.match(/<style>(@font-face[\s\S]*?)<\/style>/)
    const embeddedFontCss = fontStyleMatch ? fontStyleMatch[1] : ''
    cssCode = cssCode.replace(/@import\s+url\([^)]+\);?/g, '')

    const executablePath = [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find(candidate => candidate && existsSync(candidate))
    if (!executablePath) {
      throw new Error('Chromium executable is required for D17 browser verification')
    }

    browser = await chromium.launch({ headless: true, executablePath })
    context = await browser.newContext()
    page = await context.newPage()
    page.on('pageerror', err => pageErrors.push(err.message))
    await page.route('**/*', route => route.abort())

    await page.setContent(`<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>D17 RevisionReplacementRecovery Browser Verification</title>
  <style>${embeddedFontCss}</style>
  <style>${cssCode}</style>
</head>
<body>
  <div id="app"></div>
  <script>${jsCode}</script>
</body>
</html>`)
  }, 60_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('passes WCAG 2.1/2.2 AA, zero horizontal overflow, status-tone, and 44px touch targets across dark/light themes and desktop/mobile viewports', async () => {
    const cases = [
      {
        name: 'open-session',
        offline: false,
        openDialog: false,
        props: {
          showDraftBar: true,
          payload: {
            decision: {
              status: 'blocked',
              code: 'revision_replacement_deferred',
              replacementKind: 'blueprint_replacement',
              guardRevision: 7,
              reasonCodes: ['active_in_progress_session'],
              blockingReferences: [
                { kind: 'live_session', studySessionId: 'sess_1', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
              ],
            },
            displayByReference: [
              { studySessionId: 'sess_1', title: 'Explain how blinding keeps expectations out of the results', startedLabel: 'Monday' },
            ],
          },
        },
      },
      {
        name: 'multi-blocker-see-all-dialog',
        offline: false,
        openDialog: true,
        props: {
          showDraftBar: true,
          payload: {
            decision: {
              status: 'blocked',
              code: 'revision_replacement_deferred',
              replacementKind: 'blueprint_replacement',
              guardRevision: 9,
              reasonCodes: ['active_in_progress_session', 'active_scoring_pending'],
              blockingReferences: [
                { kind: 'live_session', studySessionId: 'sess_1', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
                {
                  kind: 'assessment_opportunity',
                  assessmentOpportunityId: 'opp_2',
                  blueprintRevisionId: 'bp_1',
                  objectiveId: 'obj_2',
                  phase: 'scoring_pending',
                  purposeKind: 'independent_application',
                  submissionId: 'sub_2',
                },
              ],
            },
            displayByReference: [
              { studySessionId: 'sess_1', title: 'Explain how blinding keeps expectations out of the results', startedLabel: 'Monday' },
              { assessmentOpportunityId: 'opp_2', title: 'Explain what randomisation protects a trial against', startedLabel: 'Tuesday' },
            ],
          },
        },
      },
      {
        name: 'retryable-offline',
        offline: true,
        openDialog: false,
        props: {
          showDraftBar: true,
          payload: {
            decision: {
              status: 'blocked',
              code: 'revision_replacement_deferred',
              replacementKind: 'blueprint_replacement',
              guardRevision: 9,
              reasonCodes: ['active_retryable_scoring_failure'],
              blockingReferences: [
                {
                  kind: 'assessment_opportunity',
                  assessmentOpportunityId: 'opp_3',
                  blueprintRevisionId: 'bp_1',
                  objectiveId: 'obj_3',
                  phase: 'retryable_failure',
                  purposeKind: 'independent_application',
                  submissionId: 'sub_3',
                },
              ],
            },
            displayByReference: [{ assessmentOpportunityId: 'opp_3', startedLabel: 'Tuesday' }],
          },
        },
      },
      {
        name: 'unconfirmed-and-ready',
        offline: false,
        openDialog: false,
        props: {
          showDraftBar: true,
          payload: {
            status: 'allowed',
            replacementKind: 'blueprint_replacement',
            guardRevision: 10,
            reasonCodes: [],
            blockingReferences: [],
          },
        },
      },
      {
        name: 'worst-case-14-blockers-unbreakable',
        offline: false,
        openDialog: true,
        props: {
          showDraftBar: true,
          payload: {
            decision: {
              status: 'blocked',
              code: 'revision_replacement_deferred',
              replacementKind: 'blueprint_replacement',
              guardRevision: 11,
              reasonCodes: ['active_in_progress_session', 'active_scoring_pending'],
              blockingReferences: Array.from({ length: 14 }, (_, idx) => (
                idx === 0
                  ? { kind: 'live_session', studySessionId: `sess_${idx}`, studyPlanRevisionId: 'plan_1', status: 'in_progress' }
                  : {
                      kind: 'assessment_opportunity',
                      assessmentOpportunityId: `opp_${idx}`,
                      blueprintRevisionId: 'bp_1',
                      objectiveId: `obj_${idx}`,
                      phase: idx % 3 === 0 ? 'retryable_failure' : idx % 3 === 1 ? 'scoring_pending' : 'reconciliation_required',
                      purposeKind: 'independent_application',
                      submissionId: `sub_${idx}`,
                    }
              )),
            },
            displayByReference: Array.from({ length: 14 }, (_, idx) => ({
              referenceIndex: idx,
              title: idx === 0
                ? 'Superlongunbreakableclinicaltrialrandomisationandblindingprotocolidentifier_2026_section_14'
                : `Objective ${idx + 1}: Interpret longitudinal confidence intervals across multi-arm trials`,
              startedLabel: 'Wednesday',
            })),
          },
        },
      },
    ]

    const viewports = [
      { width: 1280, height: 832 },
      { width: 720, height: 832 },
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]
    const themes = ['dark', 'light'] as const

    for (const theme of themes) {
      await page.evaluate((nextTheme) => {
        document.documentElement.classList.toggle('dark', nextTheme === 'dark')
        document.documentElement.classList.toggle('light', nextTheme === 'light')
        document.documentElement.style.colorScheme = nextTheme
      }, theme)

      for (const vp of viewports) {
        await page.setViewportSize(vp)

        for (const testCase of cases) {
          await page.evaluate(({ props, offline }) => {
            const win = window as unknown as {
              __setRecoveryOnline: (value: boolean) => void
              __mountRecovery: (p: unknown) => void
            }
            win.__setRecoveryOnline(!offline)
            win.__mountRecovery(props)
          }, { props: testCase.props, offline: testCase.offline })

          if (testCase.openDialog) {
            await page.locator('[data-testid="learn-replacement-recovery-see-all"]').click()
          }

          const axe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze()
          expect(axe.violations, `axe violations for ${theme} ${vp.width}px ${testCase.name}`).toEqual([])

          const layoutFindings = await page.evaluate(checkLayout)
          expect(layoutFindings, `layout findings for ${theme} ${vp.width}px ${testCase.name}`).toEqual([])

          const smallTargets = await page.evaluate(() => {
            const bad: Array<{ text: string | undefined, height: number }> = []
            for (const el of document.querySelectorAll('button, a')) {
              if (!el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue
              const rect = el.getBoundingClientRect()
              if (rect.height < 43.5) bad.push({ text: el.textContent?.trim(), height: rect.height })
            }
            return bad
          })
          expect(smallTargets, `touch target < 44px for ${theme} ${vp.width}px ${testCase.name}`).toEqual([])
        }
      }
    }

    expect(pageErrors).toEqual([])
  }, 60_000)

  it('enforces real browser Tab focus trapping and Escape focus restoration on the See all dialog', async () => {
    await page.setViewportSize({ width: 1280, height: 832 })
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 9,
            reasonCodes: ['active_in_progress_session', 'active_scoring_pending'],
            blockingReferences: [
              { kind: 'live_session', studySessionId: 'sess_1', studyPlanRevisionId: 'plan_1', status: 'in_progress' },
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_2',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_2',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_2',
              },
            ],
          },
          displayByReference: [
            { studySessionId: 'sess_1', title: 'Explain how blinding keeps expectations out of the results', startedLabel: 'Monday' },
            { assessmentOpportunityId: 'opp_2', title: 'Explain what randomisation protects a trial against', startedLabel: 'Tuesday' },
          ],
        },
      })
    })

    const seeAll = page.locator('[data-testid="learn-replacement-recovery-see-all"]')
    await seeAll.focus()
    await page.keyboard.press('Enter')

    expect(await page.locator('[data-testid="learn-replacement-recovery-dialog"]').isVisible()).toBe(true)
    const focusedOnOpen = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))
    expect(focusedOnOpen).toBe('learn-replacement-recovery-dialog-close')

    // Shift+Tab wraps from Close to Done
    await page.keyboard.press('Shift+Tab')
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('learn-replacement-recovery-dialog-done')

    // Tab wraps from Done back to Close
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('learn-replacement-recovery-dialog-close')

    // Escape closes dialog and restores focus back to See all trigger
    await page.keyboard.press('Escape')
    expect(await page.locator('[data-testid="learn-replacement-recovery-dialog"]').isVisible()).toBe(false)
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('learn-replacement-recovery-see-all')
    expect(pageErrors).toEqual([])
  }, 30_000)

  it('preserves focus handoff across async rejections, payload settlements, and offline transitions without dropping to document.body (Stage B P2-2)', async () => {
    await page.setViewportSize({ width: 1280, height: 832 })

    // 1. Clicking a See all row action whose handler rejects keeps focus inside the dialog (never document.body)
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        onRetry: () => new Promise<void>((_, reject) => {
          setTimeout(() => reject(new Error('row_retry_failed')), 20)
        }),
        payload: {
          decision: {
            status: 'blocked',
            code: 'revision_replacement_deferred',
            replacementKind: 'blueprint_replacement',
            guardRevision: 9,
            reasonCodes: ['active_retryable_scoring_failure', 'active_scoring_pending'],
            blockingReferences: [
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_r1',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_1',
                phase: 'retryable_failure',
                purposeKind: 'independent_application',
                submissionId: 'sub_r1',
              },
              {
                kind: 'assessment_opportunity',
                assessmentOpportunityId: 'opp_p2',
                blueprintRevisionId: 'bp_1',
                objectiveId: 'obj_2',
                phase: 'scoring_pending',
                purposeKind: 'independent_application',
                submissionId: 'sub_p2',
              },
            ],
          },
          displayByReference: [
            { assessmentOpportunityId: 'opp_r1', title: 'Retryable topic', startedLabel: 'Tuesday' },
            { assessmentOpportunityId: 'opp_p2', title: 'Pending topic', startedLabel: 'Wednesday' },
          ],
        },
      })
    })

    await page.locator('[data-testid="learn-replacement-recovery-see-all"]').click()
    await page.locator('[data-testid="learn-replacement-recovery-item-action-0"]').click()
    await page.locator('[data-testid="learn-replacement-recovery-dialog-action-error"]').waitFor({ state: 'visible' })
    const afterDialogReject = await page.evaluate(() => {
      const active = document.activeElement
      const dialog = document.querySelector('[data-testid="learn-replacement-recovery-dialog"]')
      return {
        tagName: active?.tagName ?? null,
        testId: active?.getAttribute('data-testid') ?? null,
        insideDialog: Boolean(active && dialog?.contains(active)),
      }
    })
    expect(afterDialogReject.tagName).not.toBe('BODY')
    expect(afterDialogReject.insideDialog).toBe(true)
    expect(afterDialogReject.testId).toBe('learn-replacement-recovery-item-action-0')

    // 2. Clicking card Try again whose handler rejects restores focus to Try again button (never document.body)
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        onRetry: () => new Promise<void>((_, reject) => {
          setTimeout(() => reject(new Error('card_retry_failed')), 20)
        }),
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 6,
          reasonCodes: ['active_retryable_scoring_failure'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_slow_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'sub_slow_1',
            },
          ],
        },
      })
    })

    await page.locator('[data-testid="learn-replacement-recovery-action-retry"]').click()
    await page.locator('[data-testid="learn-replacement-recovery-action-error"]').waitFor({ state: 'visible' })
    const afterCardReject = await page.evaluate(() => ({
      tagName: document.activeElement?.tagName ?? null,
      testId: document.activeElement?.getAttribute('data-testid') ?? null,
    }))
    expect(afterCardReject.tagName).not.toBe('BODY')
    expect(afterCardReject.testId).toBe('learn-replacement-recovery-action-retry')

    // 3. Clicking card Try again when payload settles from State 16 -> State 15 (button unmounts) hands focus to card section
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
        __updateRecoveryProps: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        onRetry: () => new Promise<void>((resolve) => {
          setTimeout(() => {
            win.__updateRecoveryProps({
              payload: {
                status: 'blocked',
                code: 'revision_replacement_deferred',
                replacementKind: 'blueprint_replacement',
                guardRevision: 7,
                reasonCodes: ['active_scoring_pending'],
                blockingReferences: [
                  {
                    kind: 'assessment_opportunity',
                    assessmentOpportunityId: 'opp_slow_1',
                    blueprintRevisionId: 'bp_1',
                    objectiveId: 'obj_1',
                    phase: 'scoring_pending',
                    purposeKind: 'independent_application',
                    submissionId: 'sub_slow_1',
                  },
                ],
              },
            })
            resolve()
          }, 20)
        }),
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 6,
          reasonCodes: ['active_retryable_scoring_failure'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_slow_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'sub_slow_1',
            },
          ],
        },
      })
    })

    await page.locator('[data-testid="learn-replacement-recovery-action-retry"]').click()
    await page.locator('[data-testid="learn-replacement-recovery-action-retry"]').waitFor({ state: 'detached' })
    const afterState15 = await page.evaluate(() => ({
      tagName: document.activeElement?.tagName ?? null,
      testId: document.activeElement?.getAttribute('data-testid') ?? null,
    }))
    expect(afterState15.tagName).not.toBe('BODY')
    expect(afterState15.testId).toBe('learn-replacement-recovery-card')

    // 4. Clicking card Try again when payload settles from State 16 -> State 19 (ready with showDraftBar) hands focus to enabled Accept button
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
        __updateRecoveryProps: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        onRetry: () => new Promise<void>((resolve) => {
          setTimeout(() => {
            win.__updateRecoveryProps({
              payload: {
                status: 'allowed',
                replacementKind: 'blueprint_replacement',
                guardRevision: 8,
                reasonCodes: [],
                blockingReferences: [],
              },
            })
            resolve()
          }, 20)
        }),
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 6,
          reasonCodes: ['active_retryable_scoring_failure'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_slow_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'sub_slow_1',
            },
          ],
        },
      })
    })

    await page.locator('[data-testid="learn-replacement-recovery-action-retry"]').click()
    await page.locator('[data-testid="learn-replacement-recovery-accept"]:not([disabled])').waitFor({ state: 'visible' })
    const afterState19 = await page.evaluate(() => ({
      tagName: document.activeElement?.tagName ?? null,
      testId: document.activeElement?.getAttribute('data-testid') ?? null,
    }))
    expect(afterState19.tagName).not.toBe('BODY')
    expect(afterState19.testId).toBe('learn-replacement-recovery-accept')

    // 5. Going offline while focus is on an enabled action button moves focus to card section (never document.body)
    await page.evaluate(() => {
      const win = window as unknown as {
        __setRecoveryOnline: (value: boolean) => void
        __mountRecovery: (p: unknown) => void
      }
      win.__setRecoveryOnline(true)
      win.__mountRecovery({
        showDraftBar: true,
        payload: {
          status: 'blocked',
          code: 'revision_replacement_deferred',
          replacementKind: 'blueprint_replacement',
          guardRevision: 6,
          reasonCodes: ['active_retryable_scoring_failure'],
          blockingReferences: [
            {
              kind: 'assessment_opportunity',
              assessmentOpportunityId: 'opp_slow_1',
              blueprintRevisionId: 'bp_1',
              objectiveId: 'obj_1',
              phase: 'retryable_failure',
              purposeKind: 'independent_application',
              submissionId: 'sub_slow_1',
            },
          ],
        },
      })
    })
    await page.locator('[data-testid="learn-replacement-recovery-action-retry"]').focus()
    await page.evaluate(() => {
      ;(window as unknown as { __setRecoveryOnline: (value: boolean) => void }).__setRecoveryOnline(false)
    })
    await page.locator('[data-testid="learn-replacement-recovery-offline"]').waitFor({ state: 'visible' })
    const afterOffline = await page.evaluate(() => ({
      tagName: document.activeElement?.tagName ?? null,
      testId: document.activeElement?.getAttribute('data-testid') ?? null,
    }))
    expect(afterOffline.tagName).not.toBe('BODY')
    expect(afterOffline.testId).toBe('learn-replacement-recovery-card')

    expect(pageErrors).toEqual([])
  }, 30_000)
})
