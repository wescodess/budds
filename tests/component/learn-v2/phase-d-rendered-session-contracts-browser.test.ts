// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {
  FIXTURE_IDS,
  buildAllTeachingApiFixtures,
  createRichT0TeachingCandidateV2,
} from '../../fixtures/learn-v2-teaching-contracts'
import {
  LEARN_RICH_CONTENT_VERSION,
  learnRichContentToPlainText,
  validateLearnRichContent,
  type LearnRichContentBody,
} from '../../../shared/learn-rich-content'
import {
  LEARN_MERMAID_RENDER_POLICY_VERSION,
  LEARN_RICH_RENDERER_VERSION,
} from '../../../app/utils/render-learn-mermaid'
import {
  LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  LEARN_V2_OPEN_APPLICATION_VERSION,
} from '../../../shared/learn-v2-assistance'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../../../shared/learn-v2-responses'
import {
  projectLearnTeachingForPlayer,
  type LearnTodayTeachingProjection,
} from '../../../shared/learn-v2-teaching-api'
import { checkLayout } from '../../../scripts/design-capture-checks.mjs'
import type { LearnSessionFlowBrowserHarnessApi } from './fixtures/session-flow-browser-harness'

declare global {
  interface Window {
    __learnSessionFlowTest: LearnSessionFlowBrowserHarnessApi
    __d15XssTriggered?: boolean
    __d15SavedMermaidRender?: typeof import('mermaid')['default']['render']
    __d15StaleRenderStarted?: boolean
    __d15StaleRenderResolved?: boolean
    __d15SawStaleMutation?: boolean
    __d15ResolveStaleRender?: () => void
    mermaid: typeof import('mermaid')['default']
    __mermaidRealModule: typeof import('mermaid')['default']
  }
}

const ORIGIN = 'https://budds-ci.invalid/'

const todayCandidate = {
  studySessionId: FIXTURE_IDS.studySessionId,
  sessionRevision: 2,
  contentRevision: 1,
  planRecordRevision: 3,
  blueprintRecordRevision: 4,
  objectiveTitle: 'Apply conservation of momentum in isolated collisions',
  estimatedMinutes: 20,
  scheduledStartAt: 0,
  timezone: 'UTC',
  reason: 'due',
  progress: { retained: 0, independent: 0, total: 1 },
}

const openedGrant = {
  status: 'opened' as const,
  version: LEARN_V2_OPEN_APPLICATION_VERSION,
  policyVersion: LEARN_V2_ASSISTANCE_OPPORTUNITY_POLICY_VERSION,
  studySessionId: FIXTURE_IDS.studySessionId,
  assessmentOpportunityId: 'opp_d15_01' as never,
  deliveryGrantId: 'exp_grant_d15_01' as never,
  phase: 'test_open' as const,
  openedAt: 1_800_000_040_000,
  revision: 3,
  priorTeachingExposureIds: [FIXTURE_IDS.priorExposureId],
  replayed: false,
}

function makeCanvasPayload(teachingProjection: unknown, extra: Record<string, unknown> = {}) {
  return {
    ownerId: 'owner_d15_01',
    status: 'started',
    thread: {
      id: FIXTURE_IDS.threadId,
      revision: 2,
      outcome: 'Apply conservation of momentum in isolated collisions',
      intent: 'understand',
    },
    activity: {
      id: FIXTURE_IDS.activityId,
      status: 'started',
      purpose: 'Work through momentum conservation before applying it to a new case.',
      reasonCode: 'ready_session',
      planRevision: 1,
      primitive: null,
      fallback: {
        testId: 'learn-canvas-fallback',
        title: 'Activity unavailable',
        body: 'Nothing was lost.',
        primaryAction: { label: 'Back to Learn' },
      },
      requiredAction: { kind: 'continue', label: 'Continue' },
    },
    session: {
      studySessionId: FIXTURE_IDS.studySessionId,
      revision: 2,
      contentRevision: 1,
      planRecordRevision: 3,
      blueprintRecordRevision: 4,
      scheduledStartAt: 0,
      scheduledEndAt: null,
      timezone: 'UTC',
    },
    responsePrompt: null,
    savedResponse: null,
    teachingProjection,
    ...extra,
  }
}

function readResolvedPackageVersion(pkgName: string): string {
  const pkgPath = resolve(process.cwd(), 'node_modules', pkgName, 'package.json')
  const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string }
  return parsed.version
}

let browser: Browser
let bundle: { js: string, css: string }

async function openHarnessPage(options: {
  theme: 'dark' | 'light'
  viewport: { width: number, height: number }
  networkRequests?: string[]
}): Promise<{ context: BrowserContext, page: Page, pageErrors: string[] }> {
  const context = await browser.newContext({ viewport: options.viewport })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === ORIGIN) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en" class="${options.theme === 'dark' ? 'dark' : ''}"><head><meta charset="utf-8"><title>D15 Rendered Session Contracts</title><style>${bundle.css}</style></head><body class="bg-background text-foreground antialiased"></body></html>`,
      })
    }
    options.networkRequests?.push(url)
    return route.abort()
  })
  await page.goto(ORIGIN)
  await page.addScriptTag({ path: resolve(process.cwd(), 'node_modules/mermaid/dist/mermaid.min.js') })
  await page.evaluate(() => {
    window.__mermaidRealModule = { ...window.mermaid }
  })
  await page.addScriptTag({ content: bundle.js })
  return { context, page, pageErrors }
}

async function auditAxeAndLayout(page: Page) {
  await page.waitForTimeout(60)
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  const layout = await page.evaluate(checkLayout)
  const axeViolations = axe.violations.map(v => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map(n => ({ target: n.target, html: n.html.slice(0, 140), summary: n.failureSummary })),
  }))
  return { axeViolations, layout }
}

describe('D15 real-Chromium rendered session contracts (AC1, AC3, AC4, AC5)', () => {
  beforeAll(async () => {
    const raw = execFileSync(
      process.execPath,
      ['tests/component/learn-v2/fixtures/build-session-flow-browser-harness.mjs'],
      { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 },
    )
    bundle = JSON.parse(raw) as { js: string, css: string }
    const executablePath = [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find(candidate => existsSync(candidate))
    if (!executablePath) throw new Error('Chromium executable required for D15 browser verification')
    browser = await chromium.launch({ headless: true, executablePath })
  })

  afterAll(async () => {
    await browser?.close()
  })

  it('AC1: matches #379 approved.html/decision.md tokens, card surface separation, WCAG 2.1 AA, layout, loading, and mobile 390x844 across all Today and Canvas states', async () => {
    // Load #379 human-approved design artifacts directly and verify live parity against them
    const approvedHtml = readFileSync(resolve(process.cwd(), 'docs/design/learn-session-flow/approved.html'), 'utf8')
    const decisionMd = readFileSync(resolve(process.cwd(), 'docs/design/learn-session-flow/decision.md'), 'utf8')
    const surfaceCaptureSpec = JSON.parse(
      readFileSync(resolve(process.cwd(), 'docs/design/surfaces/learn-session-flow.json'), 'utf8'),
    ) as {
      themes: string[]
      viewports: Array<{ width: number, height: number }>
      surfaceSeparation: Array<{ selectors: string[], minContrast: number }>
    }

    expect(surfaceCaptureSpec.themes).toEqual(['dark', 'light'])
    expect(surfaceCaptureSpec.viewports).toEqual(
      expect.arrayContaining([
        { width: 1280, height: 832 },
        { width: 390, height: 844 },
      ]),
    )
    const minCardSeparation = surfaceCaptureSpec.surfaceSeparation[0]!.minContrast
    expect(minCardSeparation).toBeGreaterThanOrEqual(1.06)

    for (const approvedCopy of [
      'Study',
      'On your own',
      'Opening a new case…',
      'Start the new case',
      'Look at the example again',
      'Read it next to yours',
      'A general guide from your sources, not feedback on your answer.',
      'Had help',
    ]) {
      expect(approvedHtml, `#379 approved.html contains "${approvedCopy}"`).toContain(approvedCopy)
      expect(decisionMd, `#379 decision.md documents "${approvedCopy}"`).toContain(approvedCopy)
    }
    expect(decisionMd).toContain('oklch(0.61 0.008 73.6)')
    expect(decisionMd).toContain('oklch(1 0 0 / 38%)')
    expect(decisionMd).toContain('oklch(0.510 0.013 58.1)')

    const fixtures = buildAllTeachingApiFixtures()
    const findings: Array<{ theme: string, viewport: string, state: string, axe: unknown[], layout: unknown[] }> = []
    const viewports = [
      { name: 'desktop', width: 1280, height: 832 },
      { name: 'mobile', width: 390, height: 844 },
    ] as const

    const measureCardVsBodyContrast = async (page: Page) => await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const bgOf = (el: Element) => {
        const chain: Element[] = []
        for (let cur: Element | null = el; cur; cur = cur.parentElement) chain.unshift(cur)
        let rgb = [255, 255, 255]
        for (const node of chain) {
          ctx.clearRect(0, 0, 1, 1)
          ctx.fillStyle = getComputedStyle(node).backgroundColor
          ctx.fillRect(0, 0, 1, 1)
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
          rgb = [r!, g!, b!].map((c, idx) => (c * a!) / 255 + rgb[idx]! * (1 - a! / 255))
        }
        return rgb
          .map(c => c / 255)
          .map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
          .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i]!, 0)
      }
      const bodyLum = bgOf(document.body)
      const cardLum = bgOf(document.querySelector('[data-testid="learn-session-case"]')!)
      return (Math.max(bodyLum, cardLum) + 0.05) / (Math.min(bodyLum, cardLum) + 0.05)
    })

    for (const theme of ['dark', 'light'] as const) {
      for (const vp of viewports) {
        const { context, page, pageErrors } = await openHarnessPage({ theme, viewport: { width: vp.width, height: vp.height } })
        try {
          let bridgeMode: 'conflict' | 'retryable' | 'opening_hang' | 'score_pending' = 'conflict'
          let releasePendingOpen: (() => void) | null = null
          let openInvoked: Promise<void> | null = null
          let resolveOpenInvoked: (() => void) | null = null
          await page.exposeFunction('__d15CommandBridge', async (cmd: string) => {
            if (cmd === 'commitFormativeResponse') {
              if (bridgeMode === 'conflict') {
                return { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, kind: 'rejected', reasonCode: 'stale_revision' }
              }
              return { version: LEARN_V2_RESPONSE_CONTRACT_VERSION, kind: 'retryable', reasonCode: 'unavailable' }
            }
            if (cmd === 'openIndependentApplication') {
              if (bridgeMode === 'opening_hang') {
                await new Promise<void>((resolvePending) => {
                  releasePendingOpen = resolvePending
                  resolveOpenInvoked?.()
                })
                return {
                  status: 'unavailable',
                  version: LEARN_V2_OPEN_APPLICATION_VERSION,
                  studySessionId: FIXTURE_IDS.studySessionId,
                  code: 'novel_case_unavailable',
                  reasonCodes: ['novel_case_unavailable'],
                }
              }
              return {
                status: 'unavailable',
                version: LEARN_V2_OPEN_APPLICATION_VERSION,
                studySessionId: FIXTURE_IDS.studySessionId,
                code: 'novel_case_unavailable',
                reasonCodes: ['novel_case_unavailable'],
              }
            }
            if (cmd === 'submitFinalBundle') {
              return {
                version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
                kind: 'accepted',
                target: { assessmentOpportunityId: 'opp_d15_01' },
                submissionId: FIXTURE_IDS.applicationSubmissionId,
                acceptedAt: 1_800_000_050_000,
                revision: 4,
                replayed: false,
              }
            }
            if (cmd === 'scoreSubmission') {
              return { status: 'scoring_pending', submissionId: FIXTURE_IDS.applicationSubmissionId, reasonCodes: ['scoring_in_progress'] }
            }
            return null
          })

          const checkState = async (state: string) => {
            const { axeViolations, layout } = await auditAxeAndLayout(page)
            if (axeViolations.length > 0 || layout.length > 0) {
              findings.push({ theme, viewport: vp.name, state, axe: axeViolations, layout })
            }
          }

          // 1. Today retrieval + real-theme #379 token parity check
          await page.evaluate(({ candidate, projection }) => {
            window.__learnSessionFlowTest.mountToday(
              { candidate, teachingProjection: projection },
              { enabledCommands: ['commitFormativeResponse', 'refreshProjection'] },
            )
          }, { candidate: todayCandidate, projection: fixtures.today.beforeResponses })
          const tokens = await page.evaluate(() => {
            const style = getComputedStyle(document.documentElement)
            return {
              background: style.getPropertyValue('--background').trim(),
              card: style.getPropertyValue('--card').trim(),
              foreground: style.getPropertyValue('--foreground').trim(),
              mutedForeground: style.getPropertyValue('--muted-foreground').trim(),
              primary: style.getPropertyValue('--primary').trim(),
              input: style.getPropertyValue('--input').trim(),
              focusRing: style.getPropertyValue('--learn-focus-ring').trim(),
            }
          })
          expect(tokens.background).not.toBe('')
          expect(tokens.card).not.toBe('')
          expect(tokens.card).not.toBe(tokens.background)
          expect(tokens.focusRing).not.toBe('')
          if (theme === 'light') {
            expect(tokens.input).toMatch(/0?\.61|61%/)
            expect(tokens.mutedForeground).toMatch(/0?\.51|51%/)
          }
          else {
            expect(tokens.input).toMatch(/38%|0?\.38/)
            expect(tokens.mutedForeground).not.toBe('')
          }
          // #379 progress bar split labels
          const progressText = await page.locator('#host').textContent()
          expect(progressText).toContain('Study')
          expect(progressText).toContain('On your own')
          await checkState('today:retrieval')

          // 2. Today save failure (retryable) + conflict (stale_revision)
          bridgeMode = 'retryable'
          await page.getByTestId('learn-session-retrieval-input').fill('Total momentum stays constant.')
          await page.getByTestId('learn-session-retrieval-commit').click()
          await page.waitForSelector('[data-testid="learn-session-retrieval-save-error"]', { timeout: 5_000 })
          await checkState('today:formative-save-failure')

          bridgeMode = 'conflict'
          await page.getByTestId('learn-session-retrieval-commit').click()
          await page.waitForSelector('[data-testid="learn-session-conflict-refresh"]', { timeout: 5_000 })
          await checkState('today:formative-conflict')

          // 3. Today explanation + real Mermaid 12.3.0 SVG + practice comparison ("Read it next to yours")
          const explanationProj = fixtures.today.afterPredictionAccepted.status === 'available'
            ? {
                ...fixtures.today.afterPredictionAccepted,
                stageState: {
                  ...fixtures.today.afterPredictionAccepted.stageState,
                  currentStage: 'explanation' as const,
                },
              }
            : fixtures.today.afterPredictionAccepted
          await page.evaluate(({ candidate, projection }) => {
            window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: projection })
          }, { candidate: todayCandidate, projection: explanationProj })
          await page.waitForSelector('[data-testid="learn-rich-mermaid-svg"] svg', { timeout: 10_000 })
          await checkState('today:explanation+mermaid')

          // 3b. Committed practice comparison view ("Read it next to yours")
          const practiceComparedProj = fixtures.today.afterPracticeAccepted.status === 'available'
            ? {
                ...fixtures.today.afterPracticeAccepted,
                stageState: {
                  ...fixtures.today.afterPracticeAccepted.stageState,
                  currentStage: 'practice' as const,
                },
              }
            : fixtures.today.afterPracticeAccepted
          await page.evaluate(({ candidate, projection }) => {
            window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: projection })
          }, { candidate: todayCandidate, projection: practiceComparedProj })
          await page.waitForSelector('[data-testid="learn-session-practice-guide"]', { timeout: 5_000 })
          expect(await page.locator('#host').textContent()).toContain('Read it next to yours')
          await checkState('today:practice-compared')

          // 4. Today threshold + opening (loading state) + no_case (empty)
          await page.evaluate(({ candidate, projection }) => {
            window.__learnSessionFlowTest.mountToday(
              { candidate, teachingProjection: projection },
              { enabledCommands: ['openIndependentApplication'] },
            )
          }, { candidate: todayCandidate, projection: fixtures.today.afterPracticeAccepted })
          const thresholdText = await page.locator('#host').textContent()
          expect(thresholdText).toContain('Start the new case')
          expect(thresholdText).toContain('Look at the example again')
          await checkState('today:threshold')

          bridgeMode = 'opening_hang'
          openInvoked = new Promise<void>((resolve) => {
            resolveOpenInvoked = resolve
          })
          await page.getByTestId('learn-session-start-case').click()
          await page.waitForSelector('[data-testid="learn-session-opening"]', { timeout: 5_000 })
          expect(await page.getByTestId('learn-session-opening').textContent()).toContain('Opening a new case…')
          await checkState('today:opening-loading')
          await openInvoked
          releasePendingOpen?.()
          releasePendingOpen = null
          await page.waitForSelector('[data-testid="learn-session-no-case"]', { timeout: 5_000 })
          await checkState('today:no-case-empty')

          // 5. Today case + #379 surface separation (>= 1.06) + Help drawer (hover contrast!) + validation errors
          const caseReadyProjection = fixtures.today.afterPracticeAccepted.status === 'available'
            ? {
                ...fixtures.today.afterPracticeAccepted,
                stageState: {
                  ...fixtures.today.afterPracticeAccepted.stageState,
                  stages: {
                    ...fixtures.today.afterPracticeAccepted.stageState.stages,
                    teach_back: {
                      ...fixtures.today.afterPracticeAccepted.stageState.stages.teach_back,
                      responseSlotId: FIXTURE_IDS.teachBackSlotId,
                    },
                  },
                },
              }
            : fixtures.today.afterPracticeAccepted
          await page.evaluate(({ candidate, projection, grant }) => {
            window.__learnSessionFlowTest.mountToday(
              { candidate, teachingProjection: projection, initialApplicationGrant: grant, initialAssistanceState: 'assisted' },
              { enabledCommands: ['submitFinalBundle', 'scoreSubmission', 'requestApplicationHelp'] },
            )
          }, { candidate: todayCandidate, projection: caseReadyProjection, grant: openedGrant })
          await page.waitForSelector('[data-testid="learn-session-case"]', { timeout: 5_000 })
          expect(await page.getByTestId('learn-session-had-help').textContent()).toContain('Had help')

          const todayCardContrast = await measureCardVsBodyContrast(page)
          expect(todayCardContrast, `${theme} ${vp.name} Today card-vs-body contrast`).toBeGreaterThanOrEqual(minCardSeparation)
          await checkState('today:case')

          // Open Help drawer + hover option buttons to verify dark & light hover contrast
          await page.getByTestId('learn-session-help-button').click()
          await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { timeout: 5_000 })
          await page.getByTestId('learn-session-help-pick-example').hover()
          await checkState('today:help-drawer-hover-example')
          await page.getByTestId('learn-session-help-pick-hint').hover()
          await checkState('today:help-drawer-hover-hint')
          await page.keyboard.press('Escape')
          await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { state: 'detached', timeout: 5_000 })

          // Validation errors on submit
          await page.getByTestId('learn-session-submit').click()
          await checkState('today:case-validation-errors')

          // Pending score state via real submit flow
          bridgeMode = 'score_pending'
          await page.getByTestId('learn-session-answer').fill('Momentum conservation predicts coupled velocity equals p_initial / m_total.')
          const tbField = page.getByTestId('learn-session-teach-back')
          if (await tbField.isVisible()) {
            await tbField.fill('Because external forces vanish across the collision boundary, total momentum stays constant.')
          }
          await page.locator('label:has([data-testid="learn-session-confidence-4"])').click()
          await page.getByTestId('learn-session-submit').click()
          await page.waitForSelector('[data-testid="learn-session-submitted"]', { timeout: 5_000 })
          await checkState('today:submitted-pending-score')

          // 6. Today post-seal + active_test_open + unavailable + teaching_only
          for (const [label, proj] of [
            ['today:submitted-post-seal', fixtures.today.afterAllGuidesReleased],
            ['today:active-test-open', fixtures.today.activeTestOpen],
            ['today:unavailable-evidence', fixtures.today.unavailableByReason.evidence_unavailable],
            ['today:teaching-only-t1-t2', fixtures.today.teachingOnlyLowerTier],
          ] as const) {
            await page.evaluate(({ candidate, projection }) => {
              window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: projection })
            }, { candidate: todayCandidate, projection: proj })
            if (label === 'today:submitted-post-seal') {
              expect(await page.locator('#host').textContent()).toContain('A general guide from your sources, not feedback on your answer.')
            }
            await checkState(label)
          }

          // 7. Full mirrored AC1 state matrix on Canvas (initial, save failure, conflict, threshold, opening loading, no_case empty, case + card contrast + Help drawer hover, pending-score, submitted post-seal, unavailable, teaching-only)
          const canvasFullCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
          const canvasBeforeResponsesProj = projectLearnTeachingForPlayer(canvasFullCandidate, {
            player: 'canvas',
            threadId: FIXTURE_IDS.threadId,
            activityId: FIXTURE_IDS.activityId,
            sessionContentId: FIXTURE_IDS.sessionContentId,
            contentRevision: 1,
            objectiveMetadata: {
              objectiveId: FIXTURE_IDS.primaryObjectiveId,
              title: 'Apply conservation of momentum in isolated collisions',
              capability: 'Predict post-collision velocity using conserved linear momentum',
            },
            scheduleMetadata: { nextReviewAt: 1_800_604_800_000, reviewState: 'scheduled' },
            stageState: fixtures.today.beforeResponses.status === 'available'
              ? fixtures.today.beforeResponses.stageState
              : { version: 'learn-v2.formative-practice.v1', currentStage: 'retrieval', retrievalApplicability: 'selected', activeTestOpen: false, applicationSealed: false, stages: { retrieval: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.retrievalSlotId }, prediction: { status: 'pending_delivery' }, practice: { status: 'pending_delivery' }, teach_back: { status: 'awaiting_application_seal' } } },
          })
          const canvasAfterPracticeProj = projectLearnTeachingForPlayer(canvasFullCandidate, {
            player: 'canvas',
            threadId: FIXTURE_IDS.threadId,
            activityId: FIXTURE_IDS.activityId,
            sessionContentId: FIXTURE_IDS.sessionContentId,
            contentRevision: 1,
            objectiveMetadata: {
              objectiveId: FIXTURE_IDS.primaryObjectiveId,
              title: 'Apply conservation of momentum in isolated collisions',
              capability: 'Predict post-collision velocity using conserved linear momentum',
            },
            scheduleMetadata: { nextReviewAt: 1_800_604_800_000, reviewState: 'scheduled' },
            stageState: fixtures.today.afterPracticeAccepted.status === 'available'
              ? {
                  ...fixtures.today.afterPracticeAccepted.stageState,
                  stages: {
                    ...fixtures.today.afterPracticeAccepted.stageState.stages,
                    teach_back: {
                      ...fixtures.today.afterPracticeAccepted.stageState.stages.teach_back,
                      responseSlotId: FIXTURE_IDS.teachBackSlotId,
                    },
                  },
                }
              : { version: 'learn-v2.formative-practice.v1', currentStage: 'independent_application', retrievalApplicability: 'selected', activeTestOpen: false, applicationSealed: false, stages: { retrieval: { status: 'pending_delivery' }, prediction: { status: 'pending_delivery' }, practice: { status: 'pending_delivery' }, teach_back: { status: 'awaiting_application_seal' } } },
          })
          await page.evaluate(({ canvas }) => {
            window.__learnSessionFlowTest.mountCanvas(
              { canvas },
              { enabledCommands: ['commitFormativeResponse', 'refreshProjection'] },
            )
          }, { canvas: makeCanvasPayload(canvasBeforeResponsesProj) })
          await checkState('canvas:retrieval')

          bridgeMode = 'retryable'
          await page.getByTestId('learn-session-retrieval-input').fill('Canvas impulse retrieval response.')
          await page.getByTestId('learn-session-retrieval-commit').click()
          await page.waitForSelector('[data-testid="learn-session-retrieval-save-error"]', { timeout: 5_000 })
          await checkState('canvas:formative-save-failure')

          bridgeMode = 'conflict'
          await page.getByTestId('learn-session-retrieval-commit').click()
          await page.waitForSelector('[data-testid="learn-session-conflict-refresh"]', { timeout: 5_000 })
          await checkState('canvas:formative-conflict')

          await page.evaluate(({ canvas }) => {
            window.__learnSessionFlowTest.mountCanvas(
              { canvas },
              { enabledCommands: ['openIndependentApplication'] },
            )
          }, { canvas: makeCanvasPayload(canvasAfterPracticeProj) })
          await checkState('canvas:threshold')

          bridgeMode = 'opening_hang'
          openInvoked = new Promise<void>((resolve) => {
            resolveOpenInvoked = resolve
          })
          await page.getByTestId('learn-session-start-case').click()
          await page.waitForSelector('[data-testid="learn-session-opening"]', { timeout: 5_000 })
          expect(await page.getByTestId('learn-session-opening').textContent()).toContain('Opening a new case…')
          await checkState('canvas:opening-loading')
          await openInvoked
          releasePendingOpen?.()
          releasePendingOpen = null
          await page.waitForSelector('[data-testid="learn-session-no-case"]', { timeout: 5_000 })
          await checkState('canvas:no-case-empty')

          await page.evaluate(({ canvas, grant }) => {
            window.__learnSessionFlowTest.mountCanvas(
              { canvas, initialApplicationGrant: grant, initialAssistanceState: 'assisted' },
              { enabledCommands: ['submitFinalBundle', 'scoreSubmission', 'requestApplicationHelp'] },
            )
          }, { canvas: makeCanvasPayload(canvasAfterPracticeProj), grant: openedGrant })
          await page.waitForSelector('[data-testid="learn-session-case"]', { timeout: 5_000 })
          const canvasCardContrast = await measureCardVsBodyContrast(page)
          expect(canvasCardContrast, `${theme} ${vp.name} Canvas card-vs-body contrast`).toBeGreaterThanOrEqual(minCardSeparation)
          await checkState('canvas:case')

          await page.getByTestId('learn-session-help-button').click()
          await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { timeout: 5_000 })
          await page.getByTestId('learn-session-help-pick-example').hover()
          await checkState('canvas:help-drawer-hover-example')
          await page.getByTestId('learn-session-help-pick-hint').hover()
          await checkState('canvas:help-drawer-hover-hint')
          await page.keyboard.press('Escape')
          await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { state: 'detached', timeout: 5_000 })

          bridgeMode = 'score_pending'
          await page.getByTestId('learn-session-answer').fill('Canvas momentum conservation answer.')
          const canvasTbField = page.getByTestId('learn-session-teach-back')
          if (await canvasTbField.isVisible()) {
            await canvasTbField.fill('Canvas teach-back boundary explanation.')
          }
          await page.locator('label:has([data-testid="learn-session-confidence-4"])').click()
          await page.getByTestId('learn-session-submit').click()
          await page.waitForSelector('[data-testid="learn-session-submitted"]', { timeout: 5_000 })
          await checkState('canvas:submitted-pending-score')

          for (const [label, proj] of [
            ['canvas:submitted-post-seal', fixtures.canvas.afterAllGuidesReleased],
            ['canvas:unavailable', fixtures.canvas.unavailableByReason.evidence_unavailable],
            ['canvas:teaching-only-t1-t2', fixtures.canvas.teachingOnlyLowerTier],
          ] as const) {
            await page.evaluate(({ canvas }) => {
              window.__learnSessionFlowTest.mountCanvas({ canvas })
            }, { canvas: makeCanvasPayload(proj) })
            if (label === 'canvas:submitted-post-seal') {
              expect(await page.locator('#host').textContent()).toContain('A general guide from your sources, not feedback on your answer.')
            }
            await checkState(label)
          }
          expect(pageErrors).toEqual([])
        }
        finally {
          await context.close()
        }
      }
    }

    expect(findings).toEqual([])
  }, 180_000)

  it('AC1 keyboard & focus management: Help drawer dialog semantics, [inert] background, Escape focus return, and invalid-field focus', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    const { context, page, pageErrors } = await openHarnessPage({ theme: 'dark', viewport: { width: 1280, height: 832 } })
    try {
      await page.evaluate(({ candidate, projection, grant }) => {
        window.__learnSessionFlowTest.mountToday(
          { candidate, teachingProjection: projection, initialApplicationGrant: grant },
          { enabledCommands: ['submitFinalBundle', 'requestApplicationHelp'] },
        )
      }, { candidate: todayCandidate, projection: fixtures.today.afterPracticeAccepted, grant: openedGrant })

      await page.waitForSelector('[data-testid="learn-session-case"]', { timeout: 5_000 })

      // 1. Open Help drawer -> ARIA dialog + inert background + Escape restores focus to trigger button
      const helpBtn = page.getByTestId('learn-session-help-button')
      await helpBtn.focus()
      await page.keyboard.press('Enter')
      const drawer = page.getByTestId('learn-session-help-drawer')
      await drawer.waitFor({ state: 'visible', timeout: 5_000 })
      expect(await drawer.getAttribute('role')).toBe('dialog')
      expect(await drawer.getAttribute('aria-modal')).toBe('true')
      expect(await page.getByTestId('learn-session-flow-body').evaluate(el => el.hasAttribute('inert'))).toBe(true)

      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'detached', timeout: 5_000 })
      expect(await page.getByTestId('learn-session-flow-body').evaluate(el => el.hasAttribute('inert'))).toBe(false)
      expect(await helpBtn.evaluate(el => el === document.activeElement)).toBe(true)

      // 2. Submit with missing answer -> moves focus to answer textarea with aria-invalid="true"
      await page.getByTestId('learn-session-submit').click()
      const answerField = page.getByTestId('learn-session-answer')
      expect(await answerField.getAttribute('aria-invalid')).toBe('true')
      expect(await answerField.evaluate(el => el === document.activeElement)).toBe(true)
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }
  }, 45_000)

  it('AC3 real Mermaid 12 + DOMPurify 3.5: resolved versions, allowed rich content, attack matrix, SVG ID isolation, bounds, stale async guard, and SSR/no-JS fallback', async () => {
    const networkRequests: string[] = []
    const { context, page, pageErrors } = await openHarnessPage({
      theme: 'dark',
      viewport: { width: 1280, height: 832 },
      networkRequests,
    })
    const expectedMermaid = readResolvedPackageVersion('mermaid')
    const expectedDomPurify = readResolvedPackageVersion('dompurify')

    try {
      // 1. Real resolved runtime library versions (never mocked)
      const runtimeVersions = await page.evaluate(() => window.__learnSessionFlowTest.getLearnRichLibraryVersions())
      expect(runtimeVersions.mermaid).toBe(expectedMermaid)
      expect(runtimeVersions.dompurify).toBe(expectedDomPurify)
      expect(expectedMermaid.startsWith('12.')).toBe(true)

      // 2. Attack matrix via real renderLearnMermaid + sanitizeLearnMermaidSvg in Chromium
      const attackChecks = await page.evaluate(async () => {
        const attacks = [
          '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n  A["ok"] --> B["next"]',
          'flowchart LR\n  A["node"] --> B["target"]\n  click A "javascript:alert(1)" "click"',
          'flowchart LR\n  A["<script>window.__d15XssTriggered=true</script><img src=x onerror=window.__d15XssTriggered=true>"] --> B["safe"]',
          'flowchart LR\n  classDef evil fill:url(https://evil.example/a.svg),background-image:url(https://evil.example/b.png)\n  A["styled"]:::evil --> B["next"]',
        ]
        const results = []
        for (let i = 0; i < attacks.length; i++) {
          const rendered = await window.__learnSessionFlowTest.renderLearnMermaid({
            source: attacks[i]!,
            description: `Security attack probe ${i}`,
            title: `Attack ${i}`,
          })
          results.push({
            index: i,
            ok: rendered.ok,
            code: rendered.ok ? null : rendered.code,
            hasScript: rendered.ok ? /<script/i.test(rendered.svg) : false,
            hasOnEvent: rendered.ok ? /\son[a-z]+\s*=/i.test(rendered.svg) : false,
            hasJavascriptUrl: rendered.ok ? /javascript:/i.test(rendered.svg) : false,
            hasExternalUrl: rendered.ok ? /https?:\/\/evil\.example/i.test(rendered.svg) : false,
          })
        }

        const dirtySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
          <script>window.__d15XssTriggered = true;</script>
          <foreignObject><div onclick="window.__d15XssTriggered=true">bad</div></foreignObject>
          <a href="javascript:alert(1)"><text x="10" y="20">bad link</text></a>
          <use href="https://evil.example/x.svg#p" />
          <animate attributeName="x" from="0" to="10" />
          <rect id="box" width="50" height="50" onload="window.__d15XssTriggered=true" />
        </svg>`
        const dirtySanitized = window.__learnSessionFlowTest.sanitizeLearnMermaidSvg(dirtySvg, {
          prefix: 'd15-dirty-id',
          description: 'Dirty probe diagram',
          title: 'Dirty probe',
        })
        const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
          <g><rect id="box" width="50" height="50" /><text x="10" y="20">Safe text</text></g>
        </svg>`
        const cleanSanitized = window.__learnSessionFlowTest.sanitizeLearnMermaidSvg(cleanSvg, {
          prefix: 'd15-clean-id',
          description: 'Sanitized clean probe diagram',
          title: 'Sanitized probe',
        })
        return {
          results,
          dirtySanitizedOk: dirtySanitized.ok,
          dirtySanitizedCode: dirtySanitized.ok ? null : dirtySanitized.code,
          cleanSanitizedOk: cleanSanitized.ok,
          cleanSanitizedSvg: cleanSanitized.ok ? cleanSanitized.svg : null,
          xssTriggered: Boolean(window.__d15XssTriggered),
        }
      })

      // Directives, click handlers, HTML-in-label, external style URLs fail closed cleanly; zero XSS anywhere
      expect(attackChecks.results[0]!.ok).toBe(false)
      expect(attackChecks.results[1]!.ok).toBe(false)
      expect(attackChecks.results[2]!.ok).toBe(false)
      expect(attackChecks.results[3]!.ok).toBe(false)
      for (const r of attackChecks.results) {
        expect(r.hasScript).toBe(false)
        expect(r.hasOnEvent).toBe(false)
        expect(r.hasJavascriptUrl).toBe(false)
        expect(r.hasExternalUrl).toBe(false)
      }
      expect(attackChecks.xssTriggered).toBe(false)
      // Dirty SVG fails closed explicitly; clean SVG passes sanitizer with scoped ID prefix & zero forbidden elements
      expect(attackChecks.dirtySanitizedOk).toBe(false)
      expect(attackChecks.dirtySanitizedCode).toBeTruthy()
      expect(attackChecks.cleanSanitizedOk).toBe(true)
      expect(attackChecks.cleanSanitizedSvg).toBeTruthy()
      expect(attackChecks.cleanSanitizedSvg!).not.toMatch(/<script|<foreignObject|<animate|<use|javascript:|evil\.example|onload=/i)
      expect(attackChecks.cleanSanitizedSvg!).toContain('id="d15-clean-id-0"')
      expect(attackChecks.cleanSanitizedSvg!).not.toContain('id="box"')

      // 2b. Contract-level + RENDERED PLAYER DOM HTML, MDC, and dangerous/forbidden URL attack rejection (P1-4)
      const blockedPayloads: Array<{ label: string, source: string }> = [
        { label: 'raw html script', source: 'Text <script>window.__d15XssTriggered=true</script> end' },
        { label: 'raw html img onerror', source: 'Text <img src=x onerror="window.__d15XssTriggered=true"> end' },
        { label: 'raw html iframe', source: 'Text <iframe srcdoc="<script>window.__d15XssTriggered=true</script>"></iframe>' },
        { label: 'mdc block component', source: '::secret-widget{leak="yes"}\nbody\n::' },
        { label: 'mdc inline component', source: 'Inline :badge[text]{onclick="window.__d15XssTriggered=true"} here' },
        { label: 'javascript link', source: 'Click [bad](javascript:alert(1))' },
        { label: 'data link', source: 'Click [bad](data:text/html,<script>alert(1)</script>)' },
        { label: 'vbscript link', source: 'Click [bad](vbscript:msgbox(1))' },
        { label: 'forbidden app origin link', source: 'Click [internal](https://budds-ci.invalid/api/admin)' },
      ]
      for (const payload of blockedPayloads) {
        const validated = validateLearnRichContent(
          { version: LEARN_RICH_CONTENT_VERSION, segments: [{ kind: 'markdown', source: payload.source, claimOrders: [0] }] },
          { forbiddenOrigins: ['https://budds-ci.invalid'] },
        )
        expect(validated.ok, `Expected attack payload "${payload.label}" to be rejected`).toBe(false)

        // Mount directly into real RichContent.vue in Chromium and assert fail-closed rendered DOM + delivery report
        await page.evaluate(({ source, label }) => {
          window.__learnSessionFlowTest.mountRichContent({
            surfaceId: `attack-${label.replace(/\s+/g, '-')}`,
            body: {
              version: 'learn.rich-content.v1',
              segments: [{ kind: 'markdown', source, claimOrders: [0] }],
            },
            plainText: `Safe plain fallback for ${label}.`,
            claims: [{
              order: 0,
              claim: 'Safe test claim.',
              provenanceTier: 'T0_accepted_evidence',
              evidenceGroup: 'primary',
              targetObjectiveId: 'obj_d15_01',
              sourceCount: 1,
              t1Attribution: null,
              surfaceRoles: ['explanation_body'],
            }],
            forbiddenLinkOrigins: ['https://budds-ci.invalid'],
          })
        }, { source: payload.source, label: payload.label })

        await page.waitForFunction(
          () => window.__learnSessionFlowTest.getDeliveryReports().length > 0,
          null,
          { timeout: 5_000 },
        )
        const renderedAttack = await page.evaluate(() => ({
          scripts: document.querySelectorAll('#host script').length,
          iframes: document.querySelectorAll('#host iframe').length,
          imgs: document.querySelectorAll('#host img').length,
          badLinks: [...document.querySelectorAll('#host a[href]')].filter((a) => {
            const href = a.getAttribute('href') ?? ''
            return /^(?:javascript|data|vbscript):/i.test(href) || href.includes('budds-ci.invalid')
          }).length,
          xssTriggered: Boolean(window.__d15XssTriggered),
          reports: window.__learnSessionFlowTest.getDeliveryReports(),
        }))
        expect(renderedAttack.scripts, `${payload.label}: 0 <script>`).toBe(0)
        expect(renderedAttack.iframes, `${payload.label}: 0 <iframe>`).toBe(0)
        expect(renderedAttack.imgs, `${payload.label}: 0 <img>`).toBe(0)
        expect(renderedAttack.badLinks, `${payload.label}: 0 dangerous/forbidden links`).toBe(0)
        expect(renderedAttack.xssTriggered, `${payload.label}: zero XSS`).toBe(false)
        expect(renderedAttack.reports.some(r => r.realizedDelivery === 'unavailable' && r.failureCodes.length > 0)).toBe(true)
      }

      // 2c. Mounted RichContent.vue Mermaid attack matrix (directive, click, external style URL, AND runtime dirty-SVG sanitizer rejection)
      const mermaidDomAttacks: Array<{ label: string, source: string }> = [
        { label: 'mermaid init directive', source: '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n  A["ok"] --> B["next"]' },
        { label: 'mermaid click javascript', source: 'flowchart LR\n  A["node"] --> B["target"]\n  click A "javascript:alert(1)" "click"' },
        { label: 'mermaid external style url', source: 'flowchart LR\n  classDef evil fill:url(https://evil.example/a.svg)\n  A["styled"]:::evil --> B["next"]' },
      ]
      for (const attack of mermaidDomAttacks) {
        await page.evaluate(({ source, label }) => {
          window.__learnSessionFlowTest.mountRichContent({
            surfaceId: `mermaid-attack-${label.replace(/\s+/g, '-')}`,
            body: {
              version: 'learn.rich-content.v1',
              segments: [{
                kind: 'mermaid',
                source,
                description: `Safe fallback description for ${label}.`,
                claimOrders: [0],
              }],
            },
            claims: [{
              order: 0,
              claim: 'Safe mermaid security claim.',
              provenanceTier: 'T0_accepted_evidence',
              evidenceGroup: 'primary',
              targetObjectiveId: 'obj_d15_01',
              sourceCount: 1,
              t1Attribution: null,
              surfaceRoles: ['explanation_body'],
            }],
          })
        }, attack)
        await page.waitForFunction(
          () => window.__learnSessionFlowTest.getDeliveryReports().length > 0,
          null,
          { timeout: 5_000 },
        )
        const mermaidAttackDom = await page.evaluate(() => ({
          mermaidSvgs: document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg').length,
          forbiddenEls: document.querySelectorAll('#host script, #host foreignObject, #host use').length,
          hostText: document.querySelector('#host')?.textContent ?? '',
          xssTriggered: Boolean(window.__d15XssTriggered),
          reports: window.__learnSessionFlowTest.getDeliveryReports(),
        }))
        expect(mermaidAttackDom.mermaidSvgs, `${attack.label}: 0 Mermaid <svg>`).toBe(0)
        expect(mermaidAttackDom.forbiddenEls, `${attack.label}: 0 forbidden elements`).toBe(0)
        expect(mermaidAttackDom.xssTriggered, `${attack.label}: zero XSS`).toBe(false)
        expect(mermaidAttackDom.reports.some(r => r.failureCodes.length > 0)).toBe(true)
        expect(mermaidAttackDom.hostText).toContain('This content isn’t available right now.')
      }

      // Runtime dirty-SVG Mermaid output rejected through real RichContent.vue DOM (falls back to accessible description, 0 SVGs, 0 XSS)
      const dirtySvgFallbackDesc = 'Accessible fallback text when Mermaid emits forbidden SVG markup.'
      try {
        await page.evaluate(({ description }) => {
          window.__d15SavedMermaidRender = window.__mermaidRealModule.render
          window.__mermaidRealModule.render = async () => ({
            svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
              <script>window.__d15XssTriggered = true;</script>
              <foreignObject><div onclick="window.__d15XssTriggered=true">bad</div></foreignObject>
              <a href="javascript:alert(1)"><text x="10" y="20">bad link</text></a>
              <use href="https://evil.example/x.svg#p" />
              <rect id="box" width="50" height="50" onload="window.__d15XssTriggered=true" />
            </svg>`,
            diagramType: 'flowchart',
          })
          window.__learnSessionFlowTest.mountRichContent({
            surfaceId: 'mermaid-dirty-svg-runtime',
            body: {
              version: 'learn.rich-content.v1',
              segments: [{
                kind: 'mermaid',
                source: 'flowchart LR\n  A["Start"] --> B["End"]',
                description,
                claimOrders: [0],
              }],
            },
            claims: [{
              order: 0,
              claim: 'Safe runtime sanitizer claim.',
              provenanceTier: 'T0_accepted_evidence',
              evidenceGroup: 'primary',
              targetObjectiveId: 'obj_d15_01',
              sourceCount: 1,
              t1Attribution: null,
              surfaceRoles: ['explanation_body'],
            }],
          })
        }, { description: dirtySvgFallbackDesc })
        await page.waitForFunction(
          () => window.__learnSessionFlowTest.getDeliveryReports().some(r => r.failureCodes.length > 0),
          null,
          { timeout: 5_000 },
        )
        const dirtySvgDom = await page.evaluate(() => ({
          mermaidSvgs: document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg').length,
          forbiddenEls: document.querySelectorAll('#host script, #host foreignObject, #host use').length,
          hostText: document.querySelector('#host')?.textContent ?? '',
          xssTriggered: Boolean(window.__d15XssTriggered),
          reports: window.__learnSessionFlowTest.getDeliveryReports(),
        }))
        expect(dirtySvgDom.mermaidSvgs).toBe(0)
        expect(dirtySvgDom.forbiddenEls).toBe(0)
        expect(dirtySvgDom.xssTriggered).toBe(false)
        expect(dirtySvgDom.reports.some(r => r.failureCodes.length > 0)).toBe(true)
        expect(dirtySvgDom.hostText).toContain(dirtySvgFallbackDesc)
      }
      finally {
        await page.evaluate(() => {
          if (window.__d15SavedMermaidRender) {
            window.__mermaidRealModule.render = window.__d15SavedMermaidRender
            window.__d15SavedMermaidRender = undefined
          }
        })
      }

      // 3. Allowed rich content (markdown + tables + code + safe https link + TWO concurrent Mermaid 12 SVGs -> SVG ID isolation!)
      const multiDiagramBody: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'markdown',
            source: [
              '### Conservation overview',
              '',
              'Read [OpenStax Physics](https://openstax.org/books/university-physics-volume-1/pages/9-3-conservation-of-linear-momentum) for momentum fundamentals.',
              '',
              '- Closed system has zero net external impulse.',
              '- Total linear momentum before impact equals total linear momentum after impact.',
              '',
              '| Quantity | Isolated system |',
              '| --- | --- |',
              '| Total momentum | Conserved |',
              '',
              '```text',
              'p_initial = p_final',
              '```',
            ].join('\n'),
            claimOrders: [0],
          },
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  A["Before impact"] --> B["Collision boundary"]\n  B --> C["After impact"]',
            description: 'Diagram one describes total momentum conservation before and after impact.',
            claimOrders: [0],
          },
          {
            kind: 'mermaid',
            source: 'flowchart TD\n  A["Before impact"] --> B["Impulse zero"]\n  B --> C["Constant total momentum"]',
            description: 'Diagram two describes why zero net external impulse keeps momentum constant.',
            claimOrders: [0],
          },
        ],
      }

      const candidateV2 = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
      const afterPredAvail = buildAllTeachingApiFixtures().today.afterPredictionAccepted
      if (afterPredAvail.status !== 'available') throw new Error('expected available')
      const baseProj = projectLearnTeachingForPlayer(candidateV2, {
        player: 'today',
        studySessionId: FIXTURE_IDS.studySessionId,
        sessionContentId: FIXTURE_IDS.sessionContentId,
        contentRevision: 1,
        objectiveMetadata: {
          objectiveId: FIXTURE_IDS.primaryObjectiveId,
          title: 'Apply conservation of momentum in isolated collisions',
          capability: 'Predict post-collision velocity using conserved linear momentum',
        },
        scheduleMetadata: { nextReviewAt: 1_800_604_800_000, reviewState: 'scheduled' },
        stageState: {
          ...afterPredAvail.stageState,
          currentStage: 'explanation',
        },
      })
      if (baseProj.status !== 'available') throw new Error('Expected available projection')

      const multiDiagramProj: LearnTodayTeachingProjection = {
        ...baseProj,
        surfaces: baseProj.surfaces.map(surface =>
          surface.role === 'explanation_body'
            ? {
                ...surface,
                body: multiDiagramBody,
                plainText: learnRichContentToPlainText(multiDiagramBody),
                claimOrders: [0],
              }
            : surface,
        ),
      }

      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday({
          candidate,
          teachingProjection: projection,
          forbiddenLinkOrigins: ['https://budds-ci.invalid'],
          teachingEpochId: 'epoch-d15-svg-01',
        })
      }, { candidate: todayCandidate, projection: multiDiagramProj })

      await page.waitForFunction(() => document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg').length === 2, null, { timeout: 15_000 })

      const domAudit = await page.evaluate(() => {
        const svgs = [...document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg')]
        const allIds: string[] = []
        const brokenUrlRefs: string[] = []
        for (const svg of svgs) {
          const localIds = new Set<string>()
          for (const el of svg.querySelectorAll('[id]')) {
            const id = el.getAttribute('id')!
            allIds.push(id)
            localIds.add(id)
          }
          const markup = svg.outerHTML
          for (const match of markup.matchAll(/url\(#([^)]+)\)/g)) {
            const refId = match[1]!.replace(/^["']|["']$/g, '')
            if (!localIds.has(refId)) brokenUrlRefs.push(refId)
          }
        }
        const uniqueIds = new Set(allIds)
        const links = [...document.querySelectorAll('a[href]')].map(a => ({
          href: a.getAttribute('href'),
          rel: a.getAttribute('rel'),
        }))
        return {
          svgCount: svgs.length,
          totalIds: allIds.length,
          uniqueIdCount: uniqueIds.size,
          brokenUrlRefs,
          links,
          hasTable: document.querySelectorAll('table').length > 0,
          hasCodeBlock: document.querySelectorAll('pre code').length > 0,
          hasScriptsInHost: document.querySelectorAll('#host script, #host iframe, #host foreignObject').length,
          xssTriggered: Boolean(window.__d15XssTriggered),
        }
      })

      expect(domAudit.svgCount).toBe(2)
      expect(domAudit.totalIds).toBeGreaterThan(0)
      expect(domAudit.uniqueIdCount).toBe(domAudit.totalIds)
      expect(domAudit.brokenUrlRefs).toEqual([])
      expect(domAudit.hasTable).toBe(true)
      expect(domAudit.hasCodeBlock).toBe(true)
      expect(domAudit.hasScriptsInHost).toBe(0)
      expect(domAudit.xssTriggered).toBe(false)
      expect(domAudit.links.some(l => l.href?.startsWith('https://openstax.org/'))).toBe(true)
      expect(domAudit.links.some(l => l.href?.includes('javascript:'))).toBe(false)
      expect(domAudit.links.some(l => l.href?.includes('budds-ci.invalid'))).toBe(false)

      // 4. Resource bounds fail closed BOTH via helper AND through rendered RichContent DOM (P1-4)
      const hugeEdges = Array.from({ length: 80 }, (_, idx) => `  N${idx} --> N${idx + 1}`).join('\n')
      const oversizedDescription = 'Oversized graph rendered fallback description.'
      const bounded = await page.evaluate(async ({ edges, description }) => {
        return await window.__learnSessionFlowTest.renderLearnMermaid({
          source: `flowchart LR\n${edges}`,
          description,
        })
      }, { edges: hugeEdges, description: oversizedDescription })
      expect(bounded.ok).toBe(false)

      // 4a. Static >64-edge Mermaid mounted in RichContent.vue -> 0 SVGs, fail-closed unavailable card, failureCodes recorded
      await page.evaluate(({ edges, description }) => {
        window.__learnSessionFlowTest.mountRichContent({
          surfaceId: 'surface-oversized-mermaid',
          body: {
            version: 'learn.rich-content.v1',
            segments: [{
              kind: 'mermaid',
              source: `flowchart LR\n${edges}`,
              description,
              claimOrders: [0],
            }],
          },
          claims: [{
            order: 0,
            claim: 'Bounded graph claim.',
            provenanceTier: 'T0_accepted_evidence',
            evidenceGroup: 'primary',
            targetObjectiveId: 'obj_d15_01',
            sourceCount: 1,
            t1Attribution: null,
            surfaceRoles: ['explanation_body'],
          }],
        })
      }, { edges: hugeEdges, description: oversizedDescription })
      await page.waitForFunction(
        () => window.__learnSessionFlowTest.getDeliveryReports().length > 0,
        null,
        { timeout: 5_000 },
      )
      const oversizedDom = await page.evaluate(() => ({
        svgCount: document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg').length,
        hostText: document.querySelector('#host')?.textContent ?? '',
        reports: window.__learnSessionFlowTest.getDeliveryReports(),
      }))
      expect(oversizedDom.svgCount).toBe(0)
      expect(oversizedDom.hostText).toContain('This content isn’t available right now.')
      expect(oversizedDom.reports.some(r => r.failureCodes.length > 0)).toBe(true)

      // 4b. Runtime SVG byte-size bound (> LEARN_MERMAID_MAX_SVG_BYTES) -> 0 SVGs + visible equivalent-text description fallback + svg_oversize code!
      try {
        await page.evaluate(({ description }) => {
          window.__d15SavedMermaidRender = window.__mermaidRealModule.render
          window.__mermaidRealModule.render = async () => ({
            svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g>${'<rect width="1" height="1"/>'.repeat(20_000)}</g></svg>`,
            diagramType: 'flowchart',
          })
          window.__learnSessionFlowTest.mountRichContent({
            surfaceId: 'surface-diagram-svg-oversize',
            body: {
              version: 'learn.rich-content.v1',
              segments: [{
                kind: 'mermaid',
                source: 'flowchart LR\n  A[Start] --> B[End]',
                description,
                claimOrders: [0],
              }],
            },
            claims: [{
              order: 0,
              claim: 'Bounded graph claim.',
              provenanceTier: 'T0_accepted_evidence',
              evidenceGroup: 'primary',
              targetObjectiveId: 'obj_d15_01',
              sourceCount: 1,
              t1Attribution: null,
              surfaceRoles: ['explanation_body'],
            }],
          })
        }, { description: oversizedDescription })
        await page.waitForFunction(
          () => window.__learnSessionFlowTest.getDeliveryReports().some(r => r.failureCodes.includes('svg_oversize')),
          null,
          { timeout: 5_000 },
        )
        expect(await page.locator('[data-testid="learn-rich-mermaid-svg"] svg').count()).toBe(0)
        expect(await page.locator('#host').textContent()).toContain(oversizedDescription)
      }
      finally {
        await page.evaluate(() => {
          if (window.__d15SavedMermaidRender) {
            window.__mermaidRealModule.render = window.__d15SavedMermaidRender
            window.__d15SavedMermaidRender = undefined
          }
        })
      }

      // 5. Stale async render completion guard (P1-3): force older Mermaid render to resolve AFTER newer render paints!
      const newerDiagramBody: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  NEW1["Fresh Surface Token 991"] --> NEW2["Final Velocity"]',
            description: 'Fresh surface description 991.',
            claimOrders: [0],
          },
        ],
      }
      const olderDiagramBody: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  OLD1["Stale Surface Token 111"] --> OLD2["Old Velocity"]',
            description: 'Stale surface description 111.',
            claimOrders: [0],
          },
        ],
      }
      const makeSingleDiagramProj = (body: LearnRichContentBody, rev: number): LearnTodayTeachingProjection => ({
        ...baseProj,
        contentRevision: rev,
        surfaces: baseProj.surfaces.map(surface =>
          surface.role === 'explanation_body'
            ? { ...surface, body, plainText: learnRichContentToPlainText(body), claimOrders: [0] }
            : surface,
        ),
      })

      try {
        await page.evaluate(({ candidate, oldProj }) => {
          const origRender = window.__mermaidRealModule.render
          window.__d15SavedMermaidRender = origRender
          window.__d15StaleRenderStarted = false
          window.__d15StaleRenderResolved = false
          window.__d15SawStaleMutation = false
          window.__mermaidRealModule.render = async (id: string, definition: string, container?: Element) => {
            const result = await origRender.call(window.__mermaidRealModule, id, definition, container)
            if (definition.includes('Stale Surface Token 111')) {
              window.__d15StaleRenderStarted = true
              await new Promise<void>((resolveDeferred) => {
                window.__d15ResolveStaleRender = resolveDeferred
              })
              window.__d15StaleRenderResolved = true
            }
            return result
          }
          window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: oldProj })
        }, {
          candidate: todayCandidate,
          oldProj: makeSingleDiagramProj(olderDiagramBody, 1),
        })

        // Wait until call #1 (older render) has produced its real SVG and is suspended mid-flight inside mermaid.render
        await page.waitForFunction(() => window.__d15StaleRenderStarted === true, null, { timeout: 10_000 })

        // Install a MutationObserver on #host, push newer revision (invalidating call #1's generation),
        // then resolve call #1's deferred promise so call #1 completes AFTER supersession!
        await page.evaluate(({ newProj }) => {
          const host = document.querySelector('#host')!
          const observer = new MutationObserver(() => {
            if (host.textContent?.includes('Stale Surface Token 111')) {
              window.__d15SawStaleMutation = true
            }
          })
          observer.observe(host, { childList: true, subtree: true, characterData: true })
          window.__learnSessionFlowTest.updateProps({ teachingProjection: newProj })
          window.__d15ResolveStaleRender?.()
        }, { newProj: makeSingleDiagramProj(newerDiagramBody, 2) })

        await page.waitForFunction(
          () => (
            window.__d15StaleRenderResolved === true
            && (document.querySelector('[data-testid="learn-rich-mermaid-svg"] svg')?.textContent?.includes('Fresh Surface Token 991') ?? false)
          ),
          null,
          { timeout: 10_000 },
        )

        const staleGuardCheck = await page.evaluate(async () => {
          await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))
          return {
            staleResolved: Boolean(window.__d15StaleRenderResolved),
            sawStaleMutation: Boolean(window.__d15SawStaleMutation),
            svgText: document.querySelector('[data-testid="learn-rich-mermaid-svg"] svg')?.textContent ?? '',
            hostText: document.querySelector('#host')?.textContent ?? '',
          }
        })
        expect(staleGuardCheck.staleResolved).toBe(true)
        expect(staleGuardCheck.sawStaleMutation).toBe(false)
        expect(staleGuardCheck.svgText).toContain('Fresh Surface Token 991')
        expect(staleGuardCheck.hostText).toContain('Fresh Surface Token 991')
        expect(staleGuardCheck.hostText).not.toContain('Stale Surface Token 111')
      }
      finally {
        await page.evaluate(() => {
          window.__d15ResolveStaleRender?.()
          if (window.__d15SavedMermaidRender) {
            window.__mermaidRealModule.render = window.__d15SavedMermaidRender
            window.__d15SavedMermaidRender = undefined
          }
        })
      }

      // 6. Plain-text fallback mode + zero network requests
      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday({
          candidate,
          teachingProjection: projection,
          plainTextFallbackOnly: true,
          teachingEpochId: 'epoch-d15-plain-01',
        })
      }, { candidate: todayCandidate, projection: multiDiagramProj })
      await page.waitForSelector('[data-testid="learn-rich-plain-fallback"]', { timeout: 5_000 })
      expect(await page.locator('[data-testid="learn-rich-mermaid-svg"] svg').count()).toBe(0)
      expect(await page.locator('[data-testid="learn-rich-plain-fallback"]').count()).toBeGreaterThan(0)
      expect(await page.locator('#host').textContent()).toContain('Diagram one describes total momentum conservation')
      expect(networkRequests).toEqual([])
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }

    // 7. True SSR (import.meta.server = true) + no-JS Chromium verification (javaScriptEnabled: false)
    const ssrHtml = execFileSync(
      process.execPath,
      ['tests/component/learn-v2/fixtures/render-ssr-session-flow.mjs'],
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
    )
    expect(ssrHtml).toContain('Momentum stays constant in an isolated collision')
    expect(ssrHtml).toContain('Accessible no-JS equivalent description for isolated collision carts.')

    const noJsContext = await browser.newContext({ javaScriptEnabled: false })
    const noJsPage = await noJsContext.newPage()
    const noJsPageErrors: string[] = []
    noJsPage.on('pageerror', err => noJsPageErrors.push(err.message))
    try {
      await noJsPage.setContent(`<!doctype html><html lang="en"><body><main>${ssrHtml}</main></body></html>`)
      expect(await noJsPage.locator('main').textContent()).toContain('Momentum stays constant in an isolated collision')
      expect(await noJsPage.locator('main').textContent()).toContain('Accessible no-JS equivalent description for isolated collision carts.')
      expect(await noJsPage.locator('[data-testid="learn-rich-mermaid-svg"] svg').count()).toBe(0)
      expect(noJsPageErrors).toEqual([])
    }
    finally {
      await noJsContext.close()
    }
  }, 90_000)

  it('AC4 & AC5: exact per-segment citations + T1 attribution, mid-session & post-seal revocation, open-check canaries, post-seal teaching, baseline replay, separate version/fallback telemetry, and render-failure non-mutation', async () => {
    const fixtures = buildAllTeachingApiFixtures()
    const { context, page, pageErrors } = await openHarnessPage({ theme: 'dark', viewport: { width: 1280, height: 832 } })
    const expectedMermaid = readResolvedPackageVersion('mermaid')
    const expectedDomPurify = readResolvedPackageVersion('dompurify')

    try {
      // 1. Exact visible citations + T1 attribution (teachingOnlyLowerTier contains T1 fetched attributed claims)
      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday({
          candidate,
          teachingProjection: projection,
          teachingEpochId: 'epoch-d15-t1-01',
        })
      }, { candidate: todayCandidate, projection: fixtures.today.teachingOnlyLowerTier })

      const citationButtons = page.locator('[data-testid^="learn-rich-citation-pill-"]')
      const citationCount = await citationButtons.count()
      expect(citationCount).toBeGreaterThan(0)
      await citationButtons.first().click()
      const selected = await page.evaluate(() => window.__learnSessionFlowTest.getSelectedCitations())
      expect(selected.length).toBeGreaterThanOrEqual(1)
      expect(selected[0]!.isButton).toBe(true)
      expect(selected[0]!.surfaceId).toBeTruthy()
      expect(selected[0]!.segmentIndex).toBe(0)
      expect(selected[0]!.provenanceTier).toBe('T1_fetched_attributed')
      expect(selected[0]!.t1Locator).toMatch(/^https:\/\//)

      // 2. Hidden-answer canaries during open check (activeTestOpen: true) -> ZERO guide/explanation/worked-example leak
      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: projection })
      }, { candidate: todayCandidate, projection: fixtures.today.activeTestOpen })
      await page.waitForSelector('[data-testid="learn-session-test-open-paused"]', { timeout: 5_000 })
      const pausedDom = await page.locator('#host').innerHTML()
      expect(pausedDom).not.toContain('learn-session-stage-explanation')
      expect(pausedDom).not.toContain('learn-session-retrieval-guide')
      expect(pausedDom).not.toContain('learn-session-practice-guide')
      expect(pausedDom).not.toContain('learn-session-teach-back-guide')
      for (const proseCanary of [
        '12 kg*m/s',
        '2 kg glider',
        '5 kg railcar',
        'Impulse equals net force times contact duration',
        'Confirm zero net external force',
      ]) {
        expect(pausedDom).not.toContain(proseCanary)
      }

      // 3. Post-seal teaching: teach_back_guide + free post-seal example reopen emits ZERO assistance calls
      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday(
          { candidate, teachingProjection: projection },
          { enabledCommands: ['requestApplicationHelp'] },
        )
      }, { candidate: todayCandidate, projection: fixtures.today.afterAllGuidesReleased })
      await page.waitForSelector('[data-testid="learn-session-teach-back-guide"]', { timeout: 5_000 })
      await page.getByTestId('learn-session-post-seal-example').click()
      await page.waitForSelector('[data-testid="learn-session-help-example-content"]', { timeout: 5_000 })
      expect(await page.evaluate(() => window.__learnSessionFlowTest.getCommandCalls())).toEqual([])
      expect(await page.locator('[data-testid="learn-session-had-help"]').count()).toBe(0)

      // 4. Post-seal source/access revocation purges rendered guides and closes Help drawer immediately
      await page.evaluate(({ projection }) => {
        window.__learnSessionFlowTest.updateProps({ teachingProjection: projection })
      }, { projection: fixtures.today.unavailableByReason.evidence_unavailable })
      await page.waitForSelector('[data-testid="learn-session-unavailable"]', { timeout: 5_000 })
      expect(await page.locator('[data-testid="learn-session-teach-back-guide"]').count()).toBe(0)
      expect(await page.locator('[data-testid="learn-session-help-drawer"]').count()).toBe(0)

      // 5. Baseline replay (`legacy_baseline`) renders legacy Today & Canvas cleanly on a D-capable deployment
      await page.evaluate(({ candidate, projection }) => {
        window.__learnSessionFlowTest.mountToday({ candidate, teachingProjection: projection })
      }, { candidate: todayCandidate, projection: fixtures.today.legacyBaseline })
      await page.waitForSelector('[data-testid="learn-v2-start"]', { timeout: 5_000 })
      expect(await page.locator('[data-testid="learn-session-flow"]').count()).toBe(0)

      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.mountCanvas({ canvas })
      }, {
        canvas: makeCanvasPayload(fixtures.canvas.legacyBaseline, {
          status: 'ready',
          activity: {
            id: FIXTURE_IDS.activityId,
            status: 'eligible',
            purpose: 'Work through momentum conservation before applying it to a new case.',
            reasonCode: 'ready_session',
            planRevision: 1,
            evidenceScope: {
              version: 'learn-adaptive.canvas-evidence-scope.v1',
              integrityState: 'accepted',
              sourceRefs: ['source_1'],
            },
            primitive: {
              contractVersion: 'learn-adaptive.activity-contract.v1',
              rendererVersion: 'learn-adaptive.renderer.v1',
              type: 'cited_explanation',
              action: 'continue',
              testId: 'learn-primitive-cited-explanation',
              props: {
                heading: 'Momentum conservation',
                explanation: 'Isolated collisions conserve total momentum.',
                sourceRefs: ['source_1'],
              },
            },
            fallback: {
              testId: 'learn-activity-fallback',
              title: 'Activity unavailable',
              body: 'Nothing was lost.',
              primaryAction: { label: 'Back to Learn' },
            },
            requiredAction: { kind: 'continue', label: 'Continue' },
          },
          responsePrompt: 'Explain why total momentum is conserved in an isolated collision.',
        }),
      })
      await page.waitForSelector('[data-testid="learn-canvas-start"]', { timeout: 5_000 })
      expect(await page.locator('[data-testid="learn-session-flow"]').count()).toBe(0)
      expect(await page.locator('[data-testid="learn-activity-fallback"]').count()).toBe(0)

      // 6. AC5: Render failure records renderer/policy/library versions + realized fallback separately from teachingEpochId
      //    AND NEVER auto-completes work or mutates mastery/assistance!
      const candidateV2 = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
      const baseAvail = fixtures.today.afterPredictionAccepted
      if (baseAvail.status !== 'available') throw new Error('Expected available projection')
      const failingDiagramBody: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  A["Start"] --> B["Runtime failure probe"]',
            description: 'Equivalent text fallback shown when diagram fails runtime render.',
            claimOrders: [0],
          },
        ],
      }
      const failingDiagramProj: LearnTodayTeachingProjection = {
        ...projectLearnTeachingForPlayer(candidateV2, {
          player: 'today',
          studySessionId: FIXTURE_IDS.studySessionId,
          sessionContentId: FIXTURE_IDS.sessionContentId,
          contentRevision: 1,
          objectiveMetadata: baseAvail.objectiveMetadata,
          scheduleMetadata: baseAvail.scheduleMetadata,
          stageState: {
            ...baseAvail.stageState,
            currentStage: 'explanation',
          },
        }) as Extract<LearnTodayTeachingProjection, { status: 'available' }>,
        surfaces: baseAvail.surfaces.map(surface =>
          surface.role === 'explanation_body'
            ? {
                ...surface,
                body: failingDiagramBody,
                plainText: learnRichContentToPlainText(failingDiagramBody),
                claimOrders: [0],
              }
            : surface,
        ),
      }

      try {
        await page.evaluate(({ candidate, projection }) => {
          window.__d15SavedMermaidRender = window.__mermaidRealModule.render
          window.__mermaidRealModule.render = async () => {
            throw new Error('simulated_mermaid_runtime_failure')
          }
          window.__learnSessionFlowTest.mountToday(
            {
              candidate,
              teachingProjection: projection,
              teachingEpochId: 'epoch-assigned-d15-separate-v1',
            },
            {
              enabledCommands: [
                'commitFormativeResponse',
                'openIndependentApplication',
                'requestApplicationHelp',
                'submitFinalBundle',
                'scoreSubmission',
              ],
            },
          )
        }, { candidate: todayCandidate, projection: failingDiagramProj })

        await page.waitForFunction(
          () => window.__learnSessionFlowTest.getDeliveryReports().some(r => r.failureCodes.includes('mermaid_render_failed')),
          null,
          { timeout: 10_000 },
        )
      }
      finally {
        await page.evaluate(() => {
          if (window.__d15SavedMermaidRender) {
            window.__mermaidRealModule.render = window.__d15SavedMermaidRender
            window.__d15SavedMermaidRender = undefined
          }
        })
      }

      const ac5Evidence = await page.evaluate(() => ({
        reports: window.__learnSessionFlowTest.getDeliveryReports(),
        commands: window.__learnSessionFlowTest.getCommandCalls(),
        legacyCalls: window.__learnSessionFlowTest.getLegacyConvexCalls(),
        events: window.__learnSessionFlowTest.getEmittedEvents(),
        hostText: document.querySelector('#host')?.textContent ?? '',
        svgCount: document.querySelectorAll('[data-testid="learn-rich-mermaid-svg"] svg').length,
      }))

      const fallbackReport = ac5Evidence.reports.find(r => r.failureCodes.includes('mermaid_render_failed'))
      expect(fallbackReport).toBeDefined()
      expect(fallbackReport!.realizedDelivery).toBe('rich_with_diagram_text_fallback')
      expect(fallbackReport!.rendererVersion).toBe(LEARN_RICH_RENDERER_VERSION)
      expect(fallbackReport!.mermaidPolicyVersion).toBe(LEARN_MERMAID_RENDER_POLICY_VERSION)
      expect(fallbackReport!.libraryVersions.mermaid).toBe(expectedMermaid)
      expect(fallbackReport!.libraryVersions.dompurify).toBe(expectedDomPurify)
      expect(fallbackReport!.teachingEpochId).toBe('epoch-assigned-d15-separate-v1')
      expect(fallbackReport!.failureCodes).toContain('mermaid_render_failed')
      expect(ac5Evidence.svgCount).toBe(0)
      expect(ac5Evidence.hostText).toContain('Equivalent text fallback shown when diagram fails runtime render.')
      // Render failure MUST NEVER auto-complete or mutate mastery/assistance
      expect(ac5Evidence.commands).toEqual([])
      expect(ac5Evidence.legacyCalls.filter(call => call.kind !== 'query')).toEqual([])
      expect(ac5Evidence.events).not.toContain('completed')
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }
  }, 60_000)
})
