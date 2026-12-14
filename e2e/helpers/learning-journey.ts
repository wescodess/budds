import { expect, test, type Page, type APIRequestContext } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { attachConvexDiagnostics } from './convex-diagnostics'
import { waitForView } from './wait-for-view'

const canvasLearner = JSON.parse(await readFile(new URL('../fixtures/adaptive-v2-learner.json', import.meta.url), 'utf8')) as { email: string, password: string, name: string }

const token = process.env.BUDDS_E2E_AUTH_TOKEN ?? 'e2e-local-token-please-do-not-use-outside-tests'

function localScheduleWindow() {
  const now = new Date()
  const zones = ['America/Toronto', 'America/Los_Angeles', 'Pacific/Honolulu', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney']
  const partsFor = (date: Date, timeZone: string) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map(part => [part.type, part.value]))
  const timezone = zones.find((zone) => {
    const hour = Number(partsFor(now, zone).hour)
    return hour >= 8 && hour <= 18
  }) ?? 'UTC'
  // Pick the nearest whole minute strictly 25s..85s in the future so
  // acceptPlanPreview never rejects a past placement while the session always
  // becomes startable well before the 120s readiness check (eliminating
  // minute-boundary flakes where +2m landed 119s away).
  const nextMinuteMs = Math.ceil(now.getTime() / 60_000) * 60_000
  const start = new Date(nextMinuteMs - now.getTime() >= 25_000 ? nextMinuteMs : nextMinuteMs + 60_000)
  const end = new Date(start.getTime() + 2 * 60 * 60_000)
  const startParts = partsFor(start, timezone)
  const endParts = partsFor(end, timezone)
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[startParts.weekday]
  if (!weekday) throw new Error(`Could not resolve the weekday for ${timezone}`)
  return { timezone, weekday, date: `${startParts.year}-${startParts.month}-${startParts.day}`, start: `${startParts.hour}:${startParts.minute}`, end: `${endParts.hour}:${endParts.minute}` }
}

export async function runLearningJourney(page: Page, request: APIRequestContext, canvas = false) {
  test.setTimeout(8 * 60_000)
  page.setDefaultTimeout(30_000)
  page.setDefaultNavigationTimeout(120_000)
  const diagnostics = attachConvexDiagnostics(page, test.info())
  try {
    await executeLearningJourney(page, request, canvas)
  }
  finally {
    await diagnostics.flush()
  }
}

async function executeLearningJourney(page: Page, request: APIRequestContext, canvas: boolean) {

  const uniqueRunId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const identity = { email: `learn-v2-${uniqueRunId}@e2e.budds.invalid`, password: 'disposable-e2e-password', name: 'Learn V2 Browser Test' }
  const bootstrap = canvas
    ? await request.post('/api/auth/sign-in/email', { data: canvasLearner, headers: { origin: 'http://127.0.0.1:3102' } })
    : await request.post('/api/e2e/session', { headers: { 'x-budds-e2e-token': token }, data: identity })
  expect(bootstrap.ok()).toBeTruthy()
  const cookies = bootstrap.headersArray().filter(header => header.name.toLowerCase() === 'set-cookie').map(header => header.value)
  for (const cookie of cookies) {
    const [nameValue] = cookie.split(';')
    const separator = nameValue.indexOf('=')
    expect(separator).toBeGreaterThan(0)
    await page.context().addCookies([{ name: nameValue.slice(0, separator), value: nameValue.slice(separator + 1), url: 'http://127.0.0.1:3102' }])
  }

  const folderName = `Learn V2 E2E ${uniqueRunId}`
  await page.goto('/app/learn/create', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('empty-kb-add-file-toggle')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('empty-kb-add-file-toggle').click()
  await expect(page.getByTestId('empty-kb-link-folder-btn')).toBeVisible()
  await page.getByTestId('empty-kb-link-folder-btn').click()
  await waitForView(page, 'learn-v2-outcome-canvas')
  await page.getByTestId('new-root-folder-button').click()
  await expect(page.getByTestId('folder-form-modal')).toBeVisible()
  await page.getByTestId('folder-name-input').fill(folderName)
  await page.getByTestId('folder-form-submit').click()
  await expect(page.getByTestId('folder-form-modal')).toBeHidden()

  const folderOption = page.getByTestId('learn-v2-create-folder').locator('option', { hasText: folderName })
  await expect(folderOption).toHaveCount(1)
  const folderId = await folderOption.getAttribute('value')
  expect(folderId).toBeTruthy()
  await page.goto(`/app/folders/${folderId}/documents`)
  await expect(page.getByTestId('documents-file-upload-input')).toHaveAttribute('data-hydrated', 'true')
  const fixture = await readFile(new URL('../fixtures/learn-v2-orbital-mechanics.md', import.meta.url))
  await page.getByTestId('documents-file-upload-input').setInputFiles({ name: 'learn-v2-orbital-mechanics.md', mimeType: 'text/markdown', buffer: fixture })
  const documentRow = page.getByTestId('files-list').locator('[data-testid^="file-row-"]').filter({ hasText: 'learn-v2-orbital-mechanics.md' })
  await expect(documentRow).toBeVisible({ timeout: 30_000 })
  await expect(documentRow.locator('[data-status="success"]')).toBeVisible({ timeout: 120_000 })

  await page.goto('/app/learn')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page).not.toHaveTitle(/500 - Internal Server Error/)
  await expect(page.locator('body')).not.toContainText('useLearnV2Journey is not defined')

  await page.goto(`/app/learn/create?folderId=${encodeURIComponent(folderId!)}`)
  await waitForView(page, 'learn-v2-outcome-canvas')
  await page.getByTestId('learn-v2-create-folder').selectOption(folderId!)
  await page.getByTestId('learn-v2-outcome-input').fill('Explain orbital mechanics well enough to reason about a transfer orbit.')
  await page.getByLabel('Source policy').selectOption(canvas ? 'web_only' : 'folder_only')
  await page.getByTestId('learn-v2-outcome-continue').click()
  await expect(page).toHaveURL(/\/app\/learn\/[^/]+\?section=sources/)
  await expect(page.getByTestId('learn-v2-evidence-desk')).toBeVisible()
  // A hard refresh exercises the SSR entry path. Client-side navigation alone
  // does not catch missing server imports for newly added composables.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page).not.toHaveTitle(/500 - Internal Server Error/)
  await expect(page.getByTestId('learn-v2-evidence-desk')).toBeVisible()
  if (canvas) {
    // The existing external-fetch fixture carries a permitted HTML license.
    // Folder uploads intentionally retain unknown rights and cannot establish
    // Adaptive factual authority. No production rights guard is bypassed.
    await page.getByTestId('learn-v2-source-url').fill('https://e2e.budds.invalid/canvas-evidence')
    await page.getByTestId('learn-v2-source-add-url').click()
    const source = page.locator('[data-testid^="learn-v2-source-row-"]').filter({ hasText: 'e2e.budds.invalid' })
    await expect(source).toBeVisible()
    await source.click()
  }
  else {
    const folderSource = page.locator('[data-testid^="learn-v2-source-row-"]').filter({ hasText: 'learn-v2-orbital-mechanics.md' })
    await expect(folderSource).toBeVisible()
    await folderSource.click()
    const prepareSource = page.locator('[data-testid^="learn-v2-source-prepare-"]')
    await expect(prepareSource).toBeVisible()
    await prepareSource.click()
  }
  const acceptSource = page.locator('[data-testid^="learn-v2-source-accept-"]')
  await expect(acceptSource).toBeVisible({ timeout: 30_000 })
  await acceptSource.click()
  await expect(page.getByTestId('learn-v2-evidence-desk')).toContainText('Accepted')
  await page.getByTestId('learn-v2-generate-map').click()
  await expect(page.getByTestId('learn-v2-map-generation-status')).toContainText(/ready for review/i, { timeout: 120_000 })

  await page.getByTestId('learn-v2-workspace-nav-map').click()
  await expect(page.getByTestId('learn-v2-learning-trail')).toBeVisible()
  await page.locator('[data-testid^="learn-v2-map-select-"]').first().click()
  await page.getByTestId('learn-v2-objective-title').fill('Explain transfer orbits')
  await page.getByTestId('learn-v2-objective-capability').fill('Apply orbital mechanics to choose and explain a transfer orbit.')
  await page.getByTestId('learn-v2-save-objective').click()
  await expect(page.getByTestId('learn-v2-objective-status')).toHaveText('Changes to this objective are saved together.', { timeout: 30_000 })
  await expect(page.getByTestId('learn-v2-accept-map')).toBeEnabled({ timeout: 30_000 })
  await page.getByTestId('learn-v2-accept-map').click()
  await page.getByTestId('learn-v2-workspace-nav-overview').click()

  const calibrateAction = page.getByTestId('learn-v2-workspace-next-action')
  await expect(calibrateAction).toContainText('Calibrate your starting point', { timeout: 30_000 })
  await calibrateAction.click()
  await expect(page).toHaveURL(/\/calibration$/)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page).not.toHaveTitle(/500 - Internal Server Error/)
  await expect(page.getByTestId('learn-v2-calibration')).toBeVisible()
  for (let attempt = 1; attempt <= 3; attempt++) {
    await expect(page.getByTestId('learn-v2-calibration-response')).toBeVisible()
    await page.getByTestId('learn-v2-calibration-response').fill(`Cold attempt ${attempt}: I would explain the transfer orbit from the accepted source.`)
    await page.getByTestId('learn-v2-calibration-submit').click()
    await expect(page.getByTestId('learn-v2-calibration')).toContainText(new RegExp(`${attempt} of 3`), { timeout: 30_000 })
  }
  await page.getByTestId('learn-v2-calibration-complete').click()
  await expect(page).toHaveURL(/\?section=plan$/)
  await expect(page.getByTestId('learn-v2-schedule-editor')).toBeVisible()

  const window = localScheduleWindow()
  await page.getByTestId('learn-v2-schedule-timezone').fill(window.timezone)
  await page.getByTestId('learn-v2-schedule-start').fill(window.date)
  await page.getByTestId(`learn-v2-schedule-day-${window.weekday}`).check()
  await page.getByTestId(`learn-v2-schedule-window-start-${window.weekday}`).fill(window.start)
  await page.getByTestId(`learn-v2-schedule-window-end-${window.weekday}`).fill(window.end)
  await page.getByTestId('learn-v2-create-plan-preview').click()
  await expect(page.getByTestId('learn-v2-study-rhythm')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('learn-v2-study-rhythm')).toContainText(/feasible/i)
  await page.getByTestId('learn-v2-accept-plan').click()

  await expect.poll(async () => {
    if (!/\/sessions\/[^/]+$/.test(page.url())) {
      await page.getByTestId('learn-v2-workspace-next-action').click()
      await page.waitForTimeout(1_000)
    }
    return page.url()
  }, { timeout: 120_000 }).toMatch(/\/sessions\/[^/]+$/)
  await expect(page.getByTestId('learn-v2-session')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByTestId('learn-v2-start')).toBeEnabled({ timeout: 120_000 })
  if (canvas) {
    const sessionPath = new URL(page.url()).pathname.split('/')
    const sessionId = sessionPath.at(-1)!
    const learningVoidId = sessionPath.at(-3)!
    await page.goto(`/__e2e/adaptive-session?session=${encodeURIComponent(sessionId)}&mission=${encodeURIComponent(learningVoidId)}`)
    await expect(page.getByTestId('adaptive-session-attach')).toBeEnabled()
    await page.getByTestId('adaptive-session-attach').click()
    await expect(page).toHaveURL(/\/app\/learn\/void\/[^/]+$/)
    await page.getByTestId('learn-canvas-start').click()
    await page.getByTestId('learn-canvas-continue').click()
    await page.getByTestId('learn-canvas-response').fill('The transfer orbit is a deliberate path between two orbital energies.')
    await page.getByTestId('learn-canvas-confidence-4').check()
    await page.getByTestId('learn-canvas-submit').click()
    await expect(page.getByTestId('learn-canvas-status')).toContainText('Response scored.', { timeout: 120_000 })
    async function authorityExport() {
      await page.goto('/__e2e/adaptive-session')
      await page.getByTestId('adaptive-authority-capture').click()
      await expect(page.getByTestId('adaptive-authority-report')).toBeVisible()
      return JSON.parse(await page.getByTestId('adaptive-authority-report').innerText()) as {
        attempts: Array<{ _id: string, serverScorePercent?: number, activityContractVersion: string }>, mastery: unknown[],
        scoringJobs: Array<{ id: string, status: string }>, authorityEvents: Array<{ eventType: string }>,
      }
    }
    const authority = await authorityExport()
    // Include the three real calibration saves as well as the Canvas attempt.
    expect(authority.attempts).toHaveLength(4)
    const canvasAttempts = authority.attempts.filter(attempt => attempt.activityContractVersion === 'learn-v2.mastery-attempt.v1')
    expect(canvasAttempts).toHaveLength(1)
    expect(canvasAttempts[0]!.serverScorePercent).toBeGreaterThanOrEqual(0)
    expect(canvasAttempts[0]!.serverScorePercent).toBeLessThanOrEqual(100)
    expect(authority.mastery.length).toBeGreaterThanOrEqual(1)
    expect(authority.scoringJobs).toEqual([expect.objectContaining({ status: 'succeeded' })])
    expect(authority.authorityEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventType: 'activity_started' }),
      expect.objectContaining({ eventType: 'meaningful_response' }),
      expect.objectContaining({ eventType: 'activity_completed' }),
    ]))
    return
  }
  await page.getByTestId('learn-v2-start').click()

  await expect(page.getByTestId('learn-v2-phase-retrieval')).toBeVisible()
  await page.getByTestId('learn-v2-continue').click()
  await expect(page.getByTestId('learn-v2-phase-prediction')).toBeVisible()
  await page.getByLabel('Your prediction').fill('A transfer orbit changes velocity at the right orbital points.')
  await page.getByTestId('learn-v2-continue').click()
  await expect(page.getByTestId('learn-v2-phase-teaching')).toBeVisible()
  await page.getByTestId('learn-v2-continue').click()
  await expect(page.getByTestId('learn-v2-phase-fading')).toBeVisible()
  await page.getByLabel('Your faded-practice response').fill('I would select the transfer orbit by comparing the required velocity changes.')
  await page.getByTestId('learn-v2-continue').click()
  await expect(page.getByTestId('learn-v2-phase-transfer')).toBeVisible()
  await page.getByLabel('Your transfer response').fill('For a new pair of circular orbits, I would apply the same transfer reasoning.')
  await page.getByTestId('learn-v2-continue').click()
  await expect(page.getByTestId('learn-v2-phase-confidence')).toBeVisible()
  await page.getByLabel('Teach it back').fill('The transfer orbit is a deliberate path between two orbital energies.')
  await page.getByTestId('learn-v2-confidence-4').click()
  await page.getByTestId('learn-v2-submit').click()
  await expect(page.getByTestId('learn-v2-feedback')).toBeVisible({ timeout: 120_000 })
  await page.getByTestId('learn-v2-next-review').click()
  await expect(page.getByTestId('learn-v2-next-review-panel')).toBeVisible()
}
