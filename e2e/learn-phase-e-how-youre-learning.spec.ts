import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import {
  HYL_IDS,
  HYL_TARGET_KEYS,
  type HowYoureLearningHarnessState,
} from '../tests/fixtures/learn-v2-how-youre-learning'

const e2eToken = process.env.BUDDS_E2E_AUTH_TOKEN ?? 'e2e-local-token-please-do-not-use-outside-tests'
const e2eBaseUrl = process.env.BUDDS_E2E_BASE_URL ?? 'http://127.0.0.1:3102'

const FORBIDDEN_BROWSER_TEXT_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'mastery percentage', pattern: /\b\d+\s*%/ },
  { label: 'per-learner gain score', pattern: /\bgain\s+score\b/i },
  { label: 'mastered label', pattern: /\bMastered\b/i },
  { label: 'learning-style label', pattern: /\b(?:visual|auditory|kinesthetic|reading\/writing)\s+learner\b/i },
  { label: 'VARK label', pattern: /\bVARK\b/ },
  { label: 'held-out answer key token', pattern: /\breferenceSolution\b|\bscoringSpecPayload\b|\bheldOutAnswerKey\b|\bprivateRubric\b|\bsiblingForm\b|\bundeliveredPrompt\b/ },
]

const FORBIDDEN_WIRE_PAYLOAD_PATTERNS: ReadonlyArray<{ label: string, pattern: RegExp }> = [
  { label: 'referenceSolution', pattern: /"referenceSolution"/ },
  { label: 'scoringSpecPayload', pattern: /"scoringSpecPayload"/ },
  { label: 'heldOutAnswerKey', pattern: /"heldOutAnswerKey"/ },
  { label: 'privateRubric', pattern: /"privateRubric"/ },
  { label: 'siblingForm', pattern: /"siblingForm"/ },
  { label: 'undeliveredPrompt', pattern: /"undeliveredPrompt"/ },
  { label: 'passingScorePercent', pattern: /"passingScorePercent"/ },
  { label: 'perLearnerGainScore', pattern: /"perLearnerGainScore"|"gainScore"/ },
]

type ConvexWireFrame = {
  type?: string
  udfPath?: string
  modifications?: Array<{
    type?: string
    udfPath?: string
    queryId?: number
    value?: unknown
  }>
}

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

async function gotoHarness(page: Page, state: HowYoureLearningHarnessState) {
  await page.goto(`/__e2e/learn/how-youre-learning-harness?state=${state}`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator(`[data-testid="how-youre-learning-harness"][data-ready="true"]`)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('how-youre-learning-frame')).toBeVisible()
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
    .include('[data-testid="how-youre-learning-frame"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    axe.violations,
    `WCAG 2.1 AA violations in ${contextLabel}: ${JSON.stringify(axe.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.map(n => n.target) })))}`,
  ).toEqual([])
}

async function assertDomZeroLeak(page: Page, contextLabel: string) {
  const visibleText = await page.locator('[data-testid="how-youre-learning-frame"]').innerText()
  for (const { label, pattern } of FORBIDDEN_BROWSER_TEXT_PATTERNS) {
    expect(visibleText, `Forbidden ${label} leaked in DOM (${contextLabel})`).not.toMatch(pattern)
  }
}

test.describe('Phase E16 — How you\'re learning rendered E2E, WCAG 2.1 AA & zero-leak verification', () => {
  test('default-off production route enforces #642 off-parity with zero nav link and zero Phase E wire calls', async ({ page, request }) => {
    await applyTheme(page, 'dark')
    await page.setViewportSize({ width: 1280, height: 800 })

    const observedPhaseECalls: string[] = []
    const observedWireFrames: string[] = []
    const observedJsonPayloads: string[] = []
    const pendingResponseReads: Promise<void>[] = []

    page.on('websocket', (socket) => {
      socket.on('framesent', ({ payload }) => {
        if (typeof payload !== 'string') return
        try {
          const frame = JSON.parse(payload) as ConvexWireFrame
          const paths: string[] = []
          if (typeof frame.udfPath === 'string') paths.push(frame.udfPath)
          for (const mod of frame.modifications ?? []) {
            if (typeof mod.udfPath === 'string') paths.push(mod.udfPath)
          }
          for (const udfPath of paths) {
            if (/learnV2HowYoureLearning|learnV2LearnerModelControls|learnConcepts|learnV2MasteryLadderReports|learnV2LearnerModelEval/u.test(udfPath)) {
              observedPhaseECalls.push(udfPath)
            }
          }
        }
        catch {
          // Ignore non-JSON frames
        }
      })
      socket.on('framereceived', ({ payload }) => {
        if (typeof payload === 'string') observedWireFrames.push(payload)
      })
    })

    page.on('response', (response) => {
      const contentType = response.headers()['content-type'] ?? ''
      if (contentType.includes('application/json')) {
        pendingResponseReads.push(
          response.text()
            .then((body) => {
              if (body) observedJsonPayloads.push(body)
            })
            .catch(() => {}),
        )
      }
    })

    const identity = {
      email: `phase-e16-off-${Date.now()}@e2e.budds.invalid`,
      password: 'disposable-e2e-password',
      name: 'Phase E16 Off Parity Learner',
    }
    const bootstrap = await request.post('/api/e2e/session', {
      headers: { 'x-budds-e2e-token': e2eToken },
      data: identity,
    })
    expect(bootstrap.ok()).toBeTruthy()
    const cookies = bootstrap.headersArray()
      .filter(header => header.name.toLowerCase() === 'set-cookie')
      .map(header => header.value)
    for (const cookie of cookies) {
      const [nameValue] = cookie.split(';')
      const separator = nameValue.indexOf('=')
      expect(separator).toBeGreaterThan(0)
      await page.context().addCookies([{
        name: nameValue.slice(0, separator),
        value: nameValue.slice(separator + 1),
        url: e2eBaseUrl,
      }])
    }

    // Visit /app/learn — assert the authenticated shell & sidebar actually mounted (not redirected to /login)
    // before verifying the dark-gated How you're learning nav link is absent.
    await page.goto('/app/learn', { waitUntil: 'domcontentloaded' })
    await expect(page).not.toHaveTitle(/500 - Internal Server Error/)
    await expect(page).toHaveURL(/\/app\/learn/)
    await expect(page.getByTestId('app-sidebar')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('main-content')).toBeVisible()
    await expect(page.getByTestId('sidebar-user-name')).toContainText(identity.name)
    await expect(page.getByTestId('sidebar-how-youre-learning-group')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-how-youre-learning')).toHaveCount(0)

    // Visit /app/learn/how-youre-learning directly — must show clean default-off fallback with zero Phase E RPCs.
    await page.goto('/app/learn/how-youre-learning', { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(/\/app\/learn\/how-youre-learning/)
    await expect(page.getByTestId('how-youre-learning-disabled')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('how-youre-learning-disabled')).toContainText('This view is not available yet.')
    await expect(page.getByTestId('split-notebook-shell')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-how-youre-learning')).toHaveCount(0)

    // Allow client effects and in-flight response body reads to settle before scanning wire/JSON payloads.
    await page.waitForTimeout(500)
    await Promise.all(pendingResponseReads)
    expect(observedPhaseECalls).toEqual([])

    for (const payload of [...observedWireFrames, ...observedJsonPayloads]) {
      for (const { label, pattern } of FORBIDDEN_WIRE_PAYLOAD_PATTERNS) {
        expect(payload, `Forbidden ${label} leaked over network while off`).not.toMatch(pattern)
      }
    }

    // Even the default-off fallback screen meets WCAG 2.1 AA.
    const axe = await new AxeBuilder({ page })
      .include('[data-testid="how-youre-learning-disabled"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations).toEqual([])
  })

  test('populated rungs, stale/purged excerpts, and all unavailable/sparse states render cleanly with zero leaks', async ({ page }) => {
    await applyTheme(page, 'dark')
    await page.setViewportSize({ width: 1280, height: 800 })

    const networkBodies: string[] = []
    const pendingResponseReads: Promise<void>[] = []
    page.on('response', (response) => {
      const url = response.url()
      if (!url.startsWith(e2eBaseUrl)) return
      const contentType = response.headers()['content-type'] ?? ''
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        pendingResponseReads.push(
          response.text()
            .then((text) => {
              if (text) networkBodies.push(text)
            })
            .catch(() => {}),
        )
      }
    })

    // 1. Retained rung (populated side-by-side sealed cold vs later excerpts) + Fresh check flow
    await gotoHarness(page, 'populated')
    await expect(page.getByTestId('concept-title')).toContainText('Enzyme kinetics')
    await expect(page.getByTestId('concept-status-pill')).toContainText('Retained')
    await expect(page.getByTestId('mastery-ladder-track')).toBeVisible()
    await expect(page.getByTestId('proof-work-excerpt-cold')).toBeVisible()
    await expect(page.getByTestId('proof-work-excerpt-later')).toBeVisible()
    await expect(page.getByTestId('proof-what-changed')).toBeVisible()
    await assertDomZeroLeak(page, 'populated-retained')

    // Trigger Request fresh check inline consequence strip -> eligible handoff link
    await page.getByTestId('action-request-fresh-check').click()
    await expect(page.getByTestId('consequence-fresh-check')).toBeVisible()
    await page.getByTestId('consequence-fresh-check-confirm').click()
    await expect(page.getByTestId('fresh-check-outcome-link')).toBeVisible()
    await page.getByTestId('consequence-fresh-check-close').click()

    // 2. Switch to Independent rung via left index
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.macro}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Open market operations')
    await expect(page.getByTestId('concept-status-pill')).toContainText('Independent')
    await expect(page.getByTestId('proof-work-excerpt-cold')).toBeVisible()
    await expect(page.getByTestId('proof-work-excerpt-later')).toBeVisible()
    await assertDomZeroLeak(page, 'populated-independent')

    // 3. Switch to Needs review (revoked) rung
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.redox}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Half-reaction balancing')
    await expect(page.getByTestId('concept-status-pill')).toContainText('Needs review')
    await assertDomZeroLeak(page, 'populated-needs-review')

    // 4. Switch to Practising (sparse unpaired)
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.thermo}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Gibbs free energy')
    await expect(page.getByTestId('concept-status-pill')).toContainText('Practising')
    await expect(page.getByTestId('unavailable-evidence-notice')).toBeVisible()
    await assertDomZeroLeak(page, 'populated-practising')

    // 5. Switch to Stale / Purged excerpts (bodyStatus: 'purged', verdict intact)
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.genetics}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Lac operon regulation')
    await expect(page.getByTestId('proof-work-purged-cold')).toContainText('Verified verdict intact:')
    await expect(page.getByTestId('proof-work-purged-later')).toContainText('Verified verdict intact:')
    await expect(page.getByTestId('proof-work-excerpt-cold')).toHaveCount(0)
    await expect(page.getByTestId('proof-work-excerpt-later')).toHaveCount(0)
    await assertDomZeroLeak(page, 'stale-purged')

    // 6. Open check pause + CTA (Open-Check Shield withholds cold/later work)
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.openCheck}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Membrane transport')
    await expect(page.getByTestId('unavailable-evidence-notice')).toBeVisible()
    await expect(page.getByTestId('unavailable-go-to-open-check')).toBeVisible()
    await expect(page.getByTestId('proof-work-card-cold')).toHaveCount(0)
    await expect(page.getByTestId('proof-work-card-later')).toHaveCount(0)
    await assertDomZeroLeak(page, 'open-check')

    // 7. Open dispute + withdraw flow
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.disputed}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Phillips curve')
    await expect(page.getByTestId('unavailable-evidence-notice')).toBeVisible()
    await expect(page.getByTestId(`open-dispute-row-${HYL_IDS.disputeConcept}`)).toBeVisible()
    await page.getByTestId(`withdraw-dispute-btn-${HYL_IDS.disputeConcept}`).click()
    await expect(page.getByTestId('consequence-withdraw-dispute')).toBeVisible()
    await page.getByTestId('consequence-withdraw-dispute-confirm').click()
    await expect(page.getByTestId(`open-dispute-row-${HYL_IDS.disputeConcept}`)).toHaveCount(0)
    await assertDomZeroLeak(page, 'open-dispute-withdrawn')

    // 8. Source removed
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.removed}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Allosteric hemoglobin')
    await expect(page.getByTestId('unavailable-evidence-notice')).toBeVisible()
    await assertDomZeroLeak(page, 'source-removed')

    // 9. No T0 source (T2-only)
    await page.getByTestId(`concept-index-item-${HYL_TARGET_KEYS.noT0}`).click()
    await expect(page.getByTestId('concept-title')).toContainText('Metabolic flux control')
    await expect(page.getByTestId('unavailable-evidence-notice')).toBeVisible()
    await assertDomZeroLeak(page, 'no-t0-source')

    // 10. Zero / empty concepts state
    await gotoHarness(page, 'empty')
    await expect(page.getByTestId('concept-index-empty')).toBeVisible()
    await expect(page.getByTestId('concept-detail-empty')).toBeVisible()
    await assertDomZeroLeak(page, 'empty')

    // Network canary: drain all pending response body reads and verify non-empty capture with zero forbidden tokens
    await Promise.all(pendingResponseReads)
    expect(networkBodies.length).toBeGreaterThan(0)
    for (const body of networkBodies) {
      for (const { label, pattern } of FORBIDDEN_WIRE_PAYLOAD_PATTERNS) {
        expect(body, `Forbidden ${label} leaked in HTTP response`).not.toMatch(pattern)
      }
    }
  })

  test('Support observations pane, Preferences controls, 3-interest cap, Pause/Re-enable, and Concept mapping controls work end-to-end', async ({ page }) => {
    await applyTheme(page, 'dark')
    await page.setViewportSize({ width: 1280, height: 800 })

    // --- Layer 2: Support observations + Clear Support observations ---
    await gotoHarness(page, 'support')
    await expect(page.getByTestId('support-observations-pane')).toBeVisible()
    await expect(page.getByTestId(`support-help-${HYL_TARGET_KEYS.enzyme}`)).toBeVisible()
    await expect(page.getByTestId(`support-errors-${HYL_TARGET_KEYS.enzyme}`)).toBeVisible()
    await expect(page.getByTestId('misconception-tag-confused_concepts')).toBeVisible()
    await expect(page.getByTestId('misconception-tag-missing_required_step')).toBeVisible()
    await expect(page.getByTestId(`support-calibration-${HYL_TARGET_KEYS.enzyme}`)).toBeVisible()
    await assertDomZeroLeak(page, 'support-populated')

    // Withdraw open Support dispute via inline consequence strip
    await page.getByTestId(`support-withdraw-dispute-btn-${HYL_IDS.disputeSupport}`).click()
    await expect(page.getByTestId('consequence-support-withdraw-dispute')).toBeVisible()
    await page.getByTestId('consequence-support-withdraw-dispute-confirm').click()
    await expect(page.getByTestId(`support-dispute-row-${HYL_IDS.disputeSupport}`)).toHaveCount(0)

    // Clear Support observations via inline consequence strip
    await page.getByTestId('action-clear-support').click()
    await expect(page.getByTestId('consequence-clear-support')).toBeVisible()
    await page.getByTestId('consequence-clear-support-confirm').click()
    await expect(page.getByTestId('support-observations-list')).toHaveCount(0)
    await expect(page.getByTestId('support-unavailable-notice')).toBeVisible()
    await assertDomZeroLeak(page, 'support-cleared')

    // --- Layer 3: Preferences & Model controls + Concept mapping review ---
    await page.getByTestId('index-section-preferences').click()
    await expect(page.getByTestId('preferences-controls-pane')).toBeVisible()
    await expect(page.getByTestId('preferences-policy-statement')).toBeVisible()

    // Edit Representation, Practice style, and Instructional pace
    await page.getByTestId('pref-chip-representation-rep.diagrams_alongside_text.v1').click()
    await expect(page.getByTestId('pref-chip-representation-rep.diagrams_alongside_text.v1')).toHaveAttribute('aria-pressed', 'true')

    await page.getByTestId('pref-chip-practice_style-practice.compare_cases.v1').click()
    await expect(page.getByTestId('pref-chip-practice_style-practice.compare_cases.v1')).toHaveAttribute('aria-pressed', 'true')

    await page.getByTestId('pref-chip-pace-shorter_steps').click()
    await expect(page.getByTestId('pref-chip-pace-shorter_steps')).toHaveAttribute('aria-pressed', 'true')

    // Per-key Disable & Re-enable (Instructional pace)
    await page.getByTestId('pref-disable-pace').click()
    await expect(page.getByTestId('consequence-pref-pace')).toBeVisible()
    await page.getByTestId('consequence-pref-pace-confirm').click()
    await expect(page.getByTestId('pref-state-pace')).toContainText('Disabled')
    await expect(page.getByTestId('pref-reenable-pace')).toBeVisible()
    await page.getByTestId('pref-reenable-pace').click()
    await expect(page.getByTestId('pref-state-pace')).toContainText('Active')

    // Example interests: 120-char validation, trimmed add, 3-topic cap notice, and remove
    const overLimitTopic = 'A'.repeat(121)
    await page.getByTestId('example-interest-input').fill(overLimitTopic)
    await page.getByTestId('example-interest-add-btn').click()
    await expect(page.getByTestId('example-interest-validation-error')).toContainText('120 characters')

    // Add 3rd topic with extra outer/inner whitespace -> trimmed & saved, hitting 3-topic cap
    await page.getByTestId('example-interest-input').fill('   Renewable   microgrids   ')
    await page.getByTestId('example-interest-add-btn').click()
    await expect(page.getByTestId('interest-tag-2')).toContainText('Renewable microgrids')
    await expect(page.getByTestId('example-interest-cap-notice')).toBeVisible()
    await expect(page.getByTestId('example-interest-input')).toBeDisabled()

    // Remove the 3rd topic via inline consequence strip -> back to 2 topics and cap notice clears
    await page.getByTestId('remove-interest-2').click()
    await expect(page.getByTestId('consequence-example-interests')).toBeVisible()
    await page.getByTestId('consequence-example-interests-confirm').click()
    await expect(page.getByTestId('interest-tag-2')).toHaveCount(0)
    await expect(page.getByTestId('example-interest-cap-notice')).toHaveCount(0)
    await expect(page.getByTestId('example-interest-input')).toBeEnabled()

    // Clear Knowledge estimates via inline consequence strip
    await page.getByTestId('action-clear-knowledge').click()
    await expect(page.getByTestId('consequence-clear-knowledge')).toBeVisible()
    await page.getByTestId('consequence-clear-knowledge-confirm').click()
    await expect(page.getByTestId('consequence-clear-knowledge')).toContainText('Knowledge estimates cleared')
    await page.getByTestId('consequence-clear-knowledge-close').click()

    // Pause personalization -> paused banner -> Re-enable personalization
    await page.getByTestId('action-toggle-personalization').click()
    await expect(page.getByTestId('consequence-personalization')).toBeVisible()
    await page.getByTestId('consequence-personalization-confirm').click()
    await expect(page.getByTestId('personalization-paused-banner')).toBeVisible()
    await page.getByTestId('consequence-personalization-close').click()

    await page.getByTestId('action-toggle-personalization').click()
    await expect(page.getByTestId('consequence-personalization')).toBeVisible()
    await page.getByTestId('consequence-personalization-confirm').click()
    await expect(page.getByTestId('personalization-paused-banner')).toHaveCount(0)
    await page.getByTestId('consequence-personalization-close').click()

    // Concept mapping review strip: confirm suggested, dispute approved, revoke disputed
    await expect(page.getByTestId('concept-mapping-review-strip')).toBeVisible()

    await page.getByTestId(`mapping-confirm-${HYL_IDS.mappingMacro}`).click()
    await expect(page.getByTestId('consequence-concept-mapping')).toBeVisible()
    await page.getByTestId('consequence-concept-mapping-confirm').click()
    await expect(page.getByTestId(`mapping-status-${HYL_IDS.mappingMacro}`)).toContainText('Approved')
    await page.getByTestId('consequence-concept-mapping-close').click()

    await page.getByTestId(`mapping-dispute-${HYL_IDS.mappingEnzyme}`).click()
    await expect(page.getByTestId('consequence-concept-mapping')).toBeVisible()
    await page.getByTestId('consequence-concept-mapping-confirm').click()
    await expect(page.getByTestId(`mapping-status-${HYL_IDS.mappingEnzyme}`)).toContainText('Disputed')
    await page.getByTestId('consequence-concept-mapping-close').click()

    await page.getByTestId(`mapping-revoke-${HYL_IDS.mappingDisputed}`).click()
    await expect(page.getByTestId('consequence-concept-mapping')).toBeVisible()
    await page.getByTestId('consequence-concept-mapping-confirm').click()
    await expect(page.getByTestId(`mapping-status-${HYL_IDS.mappingDisputed}`)).toContainText('Revoked')

    await assertDomZeroLeak(page, 'preferences-and-mappings')
  })

  for (const theme of ['dark', 'light'] as const) {
    for (const viewport of [
      { name: 'desktop-1280x800', width: 1280, height: 800 },
      { name: 'phone-390x844', width: 390, height: 844 },
    ] as const) {
      test(`WCAG 2.1 AA audit and zero horizontal overflow across key & break-ui states (${theme}, ${viewport.name})`, async ({ page }) => {
        test.setTimeout(120_000)
        await applyTheme(page, theme)
        await page.setViewportSize({ width: viewport.width, height: viewport.height })

        const auditedStates: readonly HowYoureLearningHarnessState[] = [
          'populated',
          'stale-purged',
          'open-check',
          'open-dispute',
          'empty',
          'support',
          'preferences',
          'break-ui',
        ]

        for (const state of auditedStates) {
          const label = `${state}/${theme}/${viewport.name}`
          await gotoHarness(page, state)
          await assertZeroHorizontalOverflow(page, label)
          await assertWcag21AA(page, label)
          await assertDomZeroLeak(page, label)
        }

        // Verify mobile index drawer interaction on 390px phone with break-ui stress inputs
        if (viewport.width === 390) {
          await gotoHarness(page, 'break-ui')
          await page.getByTestId('split-notebook-mobile-index-toggle').click()
          await expect(page.getByTestId('concept-index-list')).toBeVisible()
          await assertZeroHorizontalOverflow(page, `break-ui-mobile-index-open/${theme}`)
          await assertWcag21AA(page, `break-ui-mobile-index-open/${theme}`)
          await assertDomZeroLeak(page, `break-ui-mobile-index-open/${theme}`)

          // Switch to Support & Preferences on break-ui stress dataset at 390px
          await page.getByTestId('index-section-support').click()
          await expect(page.getByTestId('support-observations-pane')).toBeVisible()
          await assertZeroHorizontalOverflow(page, `break-ui-support/${theme}/phone`)
          await assertWcag21AA(page, `break-ui-support/${theme}/phone`)
          await assertDomZeroLeak(page, `break-ui-support/${theme}/phone`)

          await page.getByTestId('split-notebook-mobile-index-toggle').click()
          await page.getByTestId('index-section-preferences').click()
          await expect(page.getByTestId('preferences-controls-pane')).toBeVisible()
          await assertZeroHorizontalOverflow(page, `break-ui-preferences/${theme}/phone`)
          await assertWcag21AA(page, `break-ui-preferences/${theme}/phone`)
          await assertDomZeroLeak(page, `break-ui-preferences/${theme}/phone`)
        }
      })
    }
  }
})
