import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import type { EmptyKbHarnessState } from '../tests/fixtures/learn-empty-kb-provenance'
import { waitForView } from './helpers/wait-for-view'

const e2eToken = process.env.BUDDS_E2E_AUTH_TOKEN ?? 'e2e-local-token-please-do-not-use-outside-tests'
const e2eBaseUrl = process.env.BUDDS_E2E_BASE_URL ?? 'http://127.0.0.1:3102'

const FORBIDDEN_BROWSER_TEXT_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'mastery percentage', pattern: /\b\d+\s*%/ },
  { label: 'private rubric token', pattern: /\bprivateRubric\b|\bscoringSpecPayload\b|\bheldOutAnswerKey\b|\breferenceSolution\b/ },
  { label: 'grading weight', pattern: /\bgrading\s+weight\b/i },
  { label: 'answer key', pattern: /\banswer\s+key\b/i },
]

async function applyTheme(page: Page, theme: 'dark' | 'light') {
  await page.emulateMedia({ colorScheme: theme })
  await page.addInitScript((mode: 'dark' | 'light') => {
    try {
      localStorage.setItem('budds-color-mode', mode)
    }
    catch {
      // Ignore storage access errors
    }
    const apply = () => {
      if (!document.documentElement) return false
      document.documentElement.classList.toggle('dark', mode === 'dark')
      document.documentElement.classList.toggle('light', mode === 'light')
      document.documentElement.style.colorScheme = mode
      return true
    }
    if (!apply()) {
      const observer = new MutationObserver(() => {
        if (apply()) observer.disconnect()
      })
      observer.observe(document, { childList: true })
    }
  }, theme)
}

async function gotoHarness(page: Page, state: EmptyKbHarnessState) {
  await page.goto(`/__e2e/learn/empty-kb-provenance-harness?state=${state}`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-testid="empty-kb-provenance-harness"][data-ready="true"]')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('empty-kb-provenance-workspace')).toBeVisible()
}

async function assertZeroHorizontalOverflow(page: Page, contextLabel: string) {
  const metrics = await page.evaluate(() => ({
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(
    Math.max(metrics.docScrollWidth, metrics.bodyScrollWidth),
    `horizontal overflow detected in ${contextLabel}: scroll=${Math.max(metrics.docScrollWidth, metrics.bodyScrollWidth)}, client=${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1)
}

async function assertWcag21AA(page: Page, contextLabel: string) {
  const axe = await new AxeBuilder({ page })
    .include('[data-testid="empty-kb-provenance-frame"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    axe.violations,
    `WCAG 2.1 AA violations in ${contextLabel}: ${JSON.stringify(axe.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.map(n => n.target) })))}`,
  ).toEqual([])
}

async function assertDomZeroLeak(page: Page, contextLabel: string) {
  const visibleText = await page.locator('[data-testid="empty-kb-provenance-workspace"]').innerText()
  for (const { label, pattern } of FORBIDDEN_BROWSER_TEXT_PATTERNS) {
    expect(visibleText, `Forbidden ${label} leaked in DOM (${contextLabel})`).not.toMatch(pattern)
  }
}

test.describe('M1-C (#816 / #484) — Empty-KB Cold-Start & T0/T1/T2 Provenance Evidence Strip E2E & WCAG 2.1 AA', () => {
  test('M1 closed-beta /app/learn/create renders folderless empty-KB entry and switches cleanly to folder-grounded creation with WCAG 2.1 AA', async ({ page, request }) => {
    await applyTheme(page, 'dark')
    await page.setViewportSize({ width: 1280, height: 832 })

    const bootstrap = await request.post('/api/e2e/session', {
      headers: { 'x-budds-e2e-token': e2eToken },
      data: {
        email: `m1c-beta-entry-${Date.now()}@e2e.budds.invalid`,
        password: 'disposable-e2e-password',
        name: 'M1-C Closed Beta Learner',
      },
    })
    expect(bootstrap.ok()).toBeTruthy()
    for (const header of bootstrap.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie')) {
      const [nameValue] = header.value.split(';')
      const separator = nameValue.indexOf('=')
      await page.context().addCookies([{
        name: nameValue.slice(0, separator),
        value: nameValue.slice(separator + 1),
        url: e2eBaseUrl,
      }])
    }

    await page.goto('/app/learn/create', { waitUntil: 'domcontentloaded' })
    await expect(page).not.toHaveTitle(/500 - Internal Server Error/)
    await expect(page).toHaveURL(/\/app\/learn\/create/)
    await expect(page.getByTestId('learn-v2-folderless-empty-kb')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('empty-kb-provenance-workspace')).toBeVisible()
    await expect(page.getByTestId('empty-kb-stage-empty')).toBeVisible()
    await assertDomZeroLeak(page, 'live-create-folderless')
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="learn-v2-folderless-empty-kb"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations).toEqual([])

    await page.getByTestId('empty-kb-add-file-toggle').click()
    await expect(page.getByTestId('empty-kb-upload-drawer')).toBeVisible()
    await page.getByTestId('empty-kb-link-folder-btn').click()
    await waitForView(page, 'learn-v2-outcome-canvas')
    await expect(page.getByTestId('learn-v2-create-folder')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('learn-v2-folderless-empty-kb')).toHaveCount(0)
  })

  test('covers full interactive flow across States 1-5: scoping, 4-lane discovery, live T1->T0 sync, Void Intent edit, not-measurable, and recovery', async ({ page }) => {
    await applyTheme(page, 'dark')
    await page.setViewportSize({ width: 1280, height: 832 })

    // State 1 -> State 2 -> State 3
    await gotoHarness(page, 'empty')
    await expect(page.getByTestId('empty-kb-stage-empty')).toContainText('0 study sources')
    await expect(page.getByTestId('empty-kb-stage-empty')).toContainText('Folder optional')
    await page.getByTestId('empty-kb-topic-input').fill('CRISPR-Cas9 PAM recognition')
    await page.getByTestId('empty-kb-fam-applying-in-class').click()
    await page.getByTestId('empty-kb-focus-input').fill('Compare NHEJ and HDR templates')
    await page.getByTestId('empty-kb-start-discovery-btn').click()

    await expect(page.getByTestId('empty-kb-stage-discovery')).toBeVisible()
    await expect(page.getByTestId('void-intent-familiarity')).toHaveText('Applying in class')
    await expect(page.getByTestId('void-intent-focus')).toContainText('Compare NHEJ and HDR templates')
    await expect(page.getByTestId('discovery-lane-shared_packs')).toBeVisible()
    await expect(page.getByTestId('discovery-lane-open_oer')).toBeVisible()
    await expect(page.getByTestId('discovery-lane-citations')).toBeVisible()
    await expect(page.getByTestId('discovery-lane-web_search')).toBeVisible()

    // Open overview immediately & proceed into Lesson
    await page.getByTestId('discovery-open-overview-now-btn').click()
    await expect(page.getByTestId('discovery-t2-overview')).toBeVisible()
    await page.getByTestId('discovery-continue-lesson-btn').click()

    // State 3: T0/T1/T2 + Inspect sources tray + live synchronized T1 -> T0 promotion
    await expect(page.getByTestId('empty-kb-stage-lesson')).toBeVisible()
    await expect(page.getByTestId('provenance-strip-accepted-count')).toContainText('1 accepted source')
    await expect(page.getByTestId('provenance-strip-candidate-count')).toContainText('1 web candidate')
    await expect(page.getByTestId('lesson-block-t2-block-t2-analogy')).toContainText('Not source-checked · model bridge')

    await page.getByTestId('provenance-inspect-sources-btn').click()
    await expect(page.getByTestId('provenance-source-tray')).toBeVisible()
    await page.getByTestId('inline-accept-source-src-nih-crispr').click()
    await expect(page.getByTestId('provenance-strip-accepted-count')).toContainText('2 accepted sources')
    await expect(page.getByTestId('provenance-strip-candidate-count')).toHaveCount(0)
    await expect(page.getByTestId('lesson-block-promoted-block-t1-repair')).toBeVisible()
    await expect(page.getByTestId('tray-source-row-src-nih-crispr')).toContainText('Accepted')

    // Inline Void Intent edit
    await page.getByTestId('void-intent-edit-btn').click()
    await page.getByTestId('void-intent-focus-input').fill('Focus on SpCas9 cleavage kinetics')
    await page.getByTestId('void-intent-save-btn').click()
    await expect(page.getByTestId('void-intent-saved')).toBeVisible()
    await expect(page.getByTestId('void-intent-focus')).toContainText('Focus on SpCas9 cleavage kinetics')

    // State 4: Not yet measurable
    await gotoHarness(page, 'not-measurable')
    await expect(page.getByTestId('not-measurable-status-text')).toContainText('Not yet measurable · 0 accepted sources')
    await page.getByTestId('not-measurable-reflection-input').fill('NHEJ creates small indels while HDR uses a template.')
    await page.getByTestId('not-measurable-save-reflection-btn').click()
    await expect(page.getByTestId('not-measurable-reflection-saved')).toBeVisible()
    await page.getByTestId('not-measurable-accept-btn').click()
    await expect(page.getByTestId('not-measurable-ready-text')).toContainText('1 accepted source · not yet measurable until verified evidence loads')

    // State 5: Budget, Timeout, and Rights recovery (each system state renders cleanly with no leaked switcher tabs)
    await gotoHarness(page, 'recovery-budget')
    await expect(page.getByTestId('recovery-panel-budget')).toContainText('Discovery paused · web search budget reached')
    await expect(page.getByTestId('recovery-scenario-budget-btn')).toHaveCount(0)

    await gotoHarness(page, 'recovery-timeout')
    await expect(page.getByTestId('recovery-panel-timeout')).toContainText('Search timed out · connection interrupted')

    await gotoHarness(page, 'recovery-rights')
    await expect(page.getByTestId('recovery-panel-rights')).toContainText('1 accepted source removed · checks excluded')
  })

  for (const theme of ['dark', 'light'] as const) {
    for (const viewport of [
      { name: 'desktop-1280x832', width: 1280, height: 832 },
      { name: 'phone-390x844', width: 390, height: 844 },
      { name: 'narrow-320x640', width: 320, height: 640 },
    ] as const) {
      test(`WCAG 2.1 AA (0 violations), zero overflow, and zero leaks (${theme}, ${viewport.name})`, async ({ page }) => {
        test.setTimeout(120_000)
        await applyTheme(page, theme)
        await page.setViewportSize({ width: viewport.width, height: viewport.height })

        const auditedStates: readonly EmptyKbHarnessState[] = [
          'empty',
          'discovery-searching',
          'discovery-auto-opened',
          'lesson',
          'lesson-promoted',
          'lesson-tray-open',
          'lesson-intent-edit',
          'not-measurable',
          'recovery-budget',
          'recovery-timeout',
          'recovery-rights',
          'break-ui',
        ]

        for (const state of auditedStates) {
          const label = `${state}/${theme}/${viewport.name}`
          await gotoHarness(page, state)
          await assertZeroHorizontalOverflow(page, label)
          await assertWcag21AA(page, label)
          await assertDomZeroLeak(page, label)
        }
      })
    }
  }
})
