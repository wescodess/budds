// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { convexTest } from 'convex-test'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import type { GenerateParams, ScoringGenerateResponse } from '../../../server/utils/ai-gateway'
import {
  buildPhaseDLiveComparisonHandoff,
  LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION,
  OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
  PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
} from '../../../convex/lib/learnV2PhaseDComparisonHandoff'
import type { LearnTeachingEpoch } from '../../../convex/lib/learnV2TeachingEpochContract'
import { createLearnScorerRegistry, sealLearnScorerConfiguration, type BoundLearnScorerConfiguration, type LearnScorerRegistry } from '../../../convex/lib/learnV2ScorerConfig'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../../shared/learn-v2-measurement-storage-manifest'
import { sha256LearnDigest } from '../../../shared/learn-v2-learner-brief'
import {
  D15_CANARIES,
  D15_OWNER,
  D15_STANDARD_RUBRIC,
  buildD15FixtureEpoch,
  dispatchSerializedConvexCommand,
  seedD15PhaseDGraph,
  wireJson,
} from './fixtures/phase-d-serialized-convex-harness'
import type { LearnSessionFlowBrowserHarnessApi } from './fixtures/session-flow-browser-harness'

declare global {
  interface Window {
    __learnSessionFlowTest: LearnSessionFlowBrowserHarnessApi
    mermaid: typeof import('mermaid')['default']
    __mermaidRealModule: typeof import('mermaid')['default']
  }
}

const flags = vi.hoisted(() => ({
  hasEpochs: false,
  approvedEpochs: [] as LearnTeachingEpoch[],
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  responses: false,
  scoring: false,
  delivery: false,
  enrollment: false,
  scorer: null as { registry: LearnScorerRegistry, saved: BoundLearnScorerConfiguration } | null,
  generateCompletionMock: vi.fn<(params: GenerateParams) => Promise<ScoringGenerateResponse>>(),
}))

vi.mock('../../../convex/lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../convex/lib/learnV2TeachingEpochFlag')>()
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.hasEpochs
    },
  }
})

vi.mock('../../../convex/lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../convex/lib/learnV2TeachingEpochRegistry')>()
  const lookup = (epochId: string, digest: string) =>
    actual.buildLearnTeachingEpochRegistry(flags.approvedEpochs).lookup(epochId, digest)
  return {
    ...actual,
    get APPROVED_LEARN_TEACHING_EPOCHS() {
      return flags.approvedEpochs
    },
    FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: {
      get size() {
        return flags.approvedEpochs.length
      },
      lookup,
    },
    getFrozenLearnTeachingEpoch: lookup,
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return flags.phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return flags.phaseDCanvasAdmission
      },
      get phaseEAdmission() {
        return false
      },
    },
  }
})

vi.mock('../../../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (prop === 'responses') return flags.responses
        if (prop === 'scoring') return flags.scoring
        if (prop === 'delivery') return flags.delivery
        if (prop === 'enrollment') return flags.enrollment
        if (prop === 'reports') return false
        if (prop === 'todayCanvasChecks') return false
        return Reflect.get(target, prop)
      },
    }),
  }
})

vi.mock('../../../server/utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (params: GenerateParams) => flags.generateCompletionMock(params),
  }
})

vi.mock('../../../convex/lib/learnV2MeasurementScorerInventory', () => ({
  getLearnMeasurementScorer: async () => {
    if (!flags.scorer) {
      const def = {
        configurationId: 'd15.test.scorer.v1',
        configurationVersion: 'd15.test.scorer.v1',
        kind: 'legacy_baseline' as const,
        requestedModel: 'openai/gpt-4o-mini',
        endpoint: null,
        identity: {
          mappingVersion: 'd15.identity.v1',
          canonicalModel: 'openai/gpt-4o-mini',
          family: 'gpt-4o',
          snapshotAssurance: 'documented_snapshot' as const,
          verifiedReturnedModels: ['openai/gpt-4o-mini'],
        },
      }
      const sealed = await sealLearnScorerConfiguration(def)
      const registry = await createLearnScorerRegistry({
        epoch: 'd15.test.epoch.v1',
        configurations: [{ definition: def, expectedDigest: sealed.binding.configurationDigest }],
        legacyAllowlist: [def.configurationId],
        prospectiveConfigurationId: null,
      })
      flags.scorer = { registry, saved: sealed }
    }
    return flags.scorer
  },
}))

const modules = import.meta.glob(['../../../convex/**/*.ts', '!../../../convex/**/*.test.ts'])
const ORIGIN = 'https://budds-ci.invalid/'

let browser: Browser
let bundle: { js: string, css: string }

function setFlags(opts: {
  hasEpochs?: boolean
  approvedEpochs?: LearnTeachingEpoch[]
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
  responses?: boolean
  scoring?: boolean
  delivery?: boolean
  enrollment?: boolean
} = {}) {
  flags.hasEpochs = opts.hasEpochs ?? true
  flags.approvedEpochs = opts.approvedEpochs ?? (flags.hasEpochs ? [buildD15FixtureEpoch()] : [])
  flags.phaseDAdmission = opts.phaseDAdmission ?? true
  flags.phaseDCanvasAdmission = opts.phaseDCanvasAdmission ?? true
  flags.responses = opts.responses ?? true
  flags.scoring = opts.scoring ?? true
  flags.delivery = opts.delivery ?? true
  flags.enrollment = opts.enrollment ?? false
}

function deterministicScorerResponse(): ScoringGenerateResponse {
  return {
    id: 'd15-scorer-resp-1',
    model: 'openai/gpt-4o-mini',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: JSON.stringify({
          criterionResults: [
            { key: 'accuracy', awarded: true },
            { key: 'application', awarded: true },
          ],
          misconceptionTags: [],
        }),
      },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 180, completion_tokens: 110, total_tokens: 290 },
    scoringProvenance: {
      version: 'learn-v2.scoring-provenance.v1',
      metadataValid: true,
      requestedModel: 'openai/gpt-4o-mini',
      selectedModel: 'openai/gpt-4o-mini',
      servingProvider: 'OpenAI',
      upstreamRequestId: 'req-d15-today-scorer-1',
      endpoint: null,
      revision: null,
      fingerprint: 'fp-d15-today-1',
      strategy: 'direct',
      attemptCount: 1,
      attempts: [{ provider: 'OpenAI', model: 'openai/gpt-4o-mini', status: 200 }],
      pipelineTypes: [],
      finishReason: 'stop',
      nativeFinishReason: 'stop',
      refused: false,
      errored: false,
      usage: { inputTokens: 180, outputTokens: 110, costMicroUsd: null },
    },
  }
}

describe('D15 AC2/AC4/AC6: TodaySession against actual serialized D12 Convex projections in real Chromium', () => {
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
    if (!executablePath) throw new Error('Chromium executable required for D15 serialized server-player test')
    browser = await chromium.launch({ headless: true, executablePath })
  })

  afterAll(async () => {
    await browser?.close()
  })

  let savedLearnV2Enabled: string | undefined

  beforeEach(() => {
    savedLearnV2Enabled = process.env.LEARN_V2_ENABLED
    process.env.LEARN_V2_ENABLED = 'true'
    flags.generateCompletionMock.mockReset().mockResolvedValue(deterministicScorerResponse())
  })

  afterEach(() => {
    if (savedLearnV2Enabled === undefined) delete process.env.LEARN_V2_ENABLED
    else process.env.LEARN_V2_ENABLED = savedLearnV2Enabled
    setFlags({
      hasEpochs: false,
      approvedEpochs: [],
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      responses: false,
      scoring: false,
      delivery: false,
      enrollment: false,
    })
  })

  it('AC2 & AC4: drives full Today session via default createDefaultConvexFlowCommands against real serialized D12 projections with zero pre-commit leak and post-seal revocation', async () => {
    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: true,
      scoring: true,
      delivery: true,
    })

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(D15_OWNER)
    const ids = await seedD15PhaseDGraph(t, { sessionStatus: 'ready' })

    // 1. Fetch ACTUAL serialized D12 server candidate projection before any commit
    const initialCandidate = wireJson(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    }))
    expect(initialCandidate?.teachingProjection).toBeDefined()
    const initialWireText = JSON.stringify(initialCandidate)
    // Prove ZERO pre-commit leak in serialized D12 wire JSON (including gated diagram description & rubric)
    expect(initialWireText).not.toContain(D15_CANARIES.retrievalGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.predictionGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceGuideDiagramDesc)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceFinalStep)
    expect(initialWireText).not.toContain(D15_CANARIES.applicationPrompt)
    expect(initialWireText).not.toContain(D15_CANARIES.teachBackGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.rubricCriterionCanary)

    const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 832 } })
    const page: Page = await context.newPage()
    const pageErrors: string[] = []
    const observedProjections: unknown[] = []
    const observedCommands: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    try {
      await page.route('**/*', (route) => {
        if (route.request().url() === ORIGIN) {
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><title>D15 Serialized Today</title><style>${bundle.css}</style></head><body class="bg-background text-foreground antialiased"></body></html>`,
          })
        }
        return route.abort()
      })
      await page.goto(ORIGIN)
      await page.addScriptTag({ path: resolve(process.cwd(), 'node_modules/mermaid/dist/mermaid.min.js') })
      await page.evaluate(() => {
        window.__mermaidRealModule = { ...window.mermaid }
      })
      await page.addScriptTag({ content: bundle.js })

      let resolveScoreCommandDone: (() => void) | null = null
      let scoreOutcome: unknown = null
      let scoreError: unknown = null
      const scoreCommandDone = new Promise<void>((resolve) => {
        resolveScoreCommandDone = resolve
      })

      await page.exposeFunction('__d15CommandBridge', async (cmd: string, payload: unknown) => {
        observedCommands.push(cmd)
        try {
          const result = await dispatchSerializedConvexCommand(owner, ids, cmd, payload, {
            host: 'today',
            onProjection: proj => observedProjections.push(proj),
          })
          if (cmd === 'convex:action:learnV2Mastery:scoreMasterySubmission') {
            scoreOutcome = result
          }
          return result
        }
        catch (err) {
          if (cmd === 'convex:action:learnV2Mastery:scoreMasterySubmission') {
            scoreError = err
          }
          throw err
        }
        finally {
          if (cmd === 'convex:action:learnV2Mastery:scoreMasterySubmission') {
            resolveScoreCommandDone?.()
          }
        }
      })

      // Mount REAL TodaySession.vue with NO custom flowCommands -> exercises REAL createDefaultConvexFlowCommands('today')!
      await page.evaluate(({ cand }) => {
        window.__learnSessionFlowTest.mountToday({
          candidate: {
            studySessionId: cand.studySessionId,
            status: cand.status,
            sessionRevision: cand.sessionRevision,
            contentRevision: cand.content.revision,
            planRecordRevision: cand.plan.recordRevision,
            blueprintRecordRevision: cand.blueprint.recordRevision,
            objectiveTitle: cand.objective.title,
            capability: cand.objective.capability,
            estimatedMinutes: cand.objective.estimatedMinutes ?? 30,
            scheduledStartAt: cand.scheduledStartAt,
            scheduledEndAt: cand.scheduledEndAt,
            timezone: cand.timezone,
            reason: 'due',
            progress: { retained: 0, independent: 0, total: 1 },
          },
          teachingProjection: cand.teachingProjection,
        })
      }, { cand: initialCandidate! })

      // Auto-start of ready Phase D session runs startStudySession
      await page.waitForSelector('[data-testid="learn-session-stage-retrieval"]', { timeout: 10_000 })
      const preCommitHtml = await page.locator('#host').innerHTML()
      for (const marker of [
        D15_CANARIES.retrievalGuide,
        D15_CANARIES.predictionGuide,
        D15_CANARIES.practiceGuide,
        D15_CANARIES.practiceGuideDiagramDesc,
        D15_CANARIES.practiceFinalStep,
        D15_CANARIES.applicationPrompt,
        D15_CANARIES.teachBackGuide,
        D15_CANARIES.rubricCriterionCanary,
      ]) {
        expect(preCommitHtml).not.toContain(marker)
      }

      // Click visible pre-commit citation pill -> ONLY visible segment claim order (0) is exposed, ZERO hidden claims leak!
      const preCommitPill = page.locator('[data-testid^="learn-rich-citation-pill-"]').first()
      await preCommitPill.click()
      const preCommitCitations = await page.evaluate(() => window.__learnSessionFlowTest.getSelectedCitations())
      expect(preCommitCitations.length).toBeGreaterThanOrEqual(1)
      expect(preCommitCitations.every(c => c.claimOrder === 0)).toBe(true)
      const afterCitationHtml = await page.locator('#host').innerHTML()
      for (const marker of [
        D15_CANARIES.retrievalGuide,
        D15_CANARIES.predictionGuide,
        D15_CANARIES.practiceGuide,
        D15_CANARIES.practiceGuideDiagramDesc,
        D15_CANARIES.applicationPrompt,
        D15_CANARIES.teachBackGuide,
        D15_CANARIES.rubricCriterionCanary,
      ]) {
        expect(afterCitationHtml).not.toContain(marker)
      }

      // 2. Commit retrieval -> real acceptResponse + deliverFormativeFeedback -> retrieval_guide renders!
      await page.getByTestId('learn-session-retrieval-input').fill('Impulse equals net force multiplied by contact duration.')
      await page.getByTestId('learn-session-retrieval-commit').click()
      await page.waitForSelector('[data-testid="learn-session-retrieval-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-retrieval-guide').textContent()).toContain(D15_CANARIES.retrievalGuide)
      // Later guides & application prompt MUST STILL NOT LEAK
      const afterRetrievalHtml = await page.locator('#host').innerHTML()
      expect(afterRetrievalHtml).not.toContain(D15_CANARIES.predictionGuide)
      expect(afterRetrievalHtml).not.toContain(D15_CANARIES.practiceGuide)
      expect(afterRetrievalHtml).not.toContain(D15_CANARIES.applicationPrompt)
      expect(afterRetrievalHtml).not.toContain(D15_CANARIES.teachBackGuide)

      // 3. Advance to prediction & commit
      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-stage-prediction"]', { timeout: 5_000 })
      await page.getByTestId('learn-session-prediction-input').fill('Total linear momentum stays conserved when external net force is zero.')
      await page.getByTestId('learn-session-prediction-commit').click()
      await page.waitForSelector('[data-testid="learn-session-prediction-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-prediction-guide').textContent()).toContain(D15_CANARIES.predictionGuide)

      // 4. Advance to explanation (real Mermaid 12.3.0 SVG!) -> worked example -> practice
      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-stage-explanation"]', { timeout: 5_000 })
      await page.waitForSelector('[data-testid="learn-rich-mermaid-svg"] svg', { timeout: 10_000 })
      expect(await page.locator('#host').textContent()).toContain(D15_CANARIES.explanationProse)
      await page.getByTestId('learn-session-continue').click()

      await page.waitForSelector('[data-testid="learn-session-stage-worked_example"]', { timeout: 5_000 })
      expect(await page.locator('#host').textContent()).toContain(D15_CANARIES.workedExample)
      await page.getByTestId('learn-session-continue').click()

      // 5. Practice: omitted final step + gated guide diagram description MUST NOT leak before commit
      await page.waitForSelector('[data-testid="learn-session-stage-practice"]', { timeout: 5_000 })
      const prePracticeCommitHtml = await page.locator('#host').innerHTML()
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceFinalStep)
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceGuide)
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceGuideDiagramDesc)
      await page.getByTestId('learn-session-practice-input').fill('Divide total initial momentum by combined mass to compute shared final speed.')
      await page.getByTestId('learn-session-practice-commit').click()
      await page.waitForSelector('[data-testid="learn-session-practice-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-practice-guide').textContent()).toContain(D15_CANARIES.practiceGuide)

      // 6. Advance to threshold -> application prompt STILL zero-leak until server grant!
      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-threshold"]', { timeout: 5_000 })
      expect(await page.locator('#host').innerHTML()).not.toContain(D15_CANARIES.applicationPrompt)
      expect(await page.locator('#host').innerHTML()).not.toContain(D15_CANARIES.teachBackGuide)

      // 7. Click "Start a new case" -> real openIndependentApplication + getIndependentApplicationPrompt!
      await page.getByTestId('learn-session-start-case').click()
      await page.waitForSelector('[data-testid="learn-session-case"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-case-prompt').textContent()).toContain(D15_CANARIES.applicationPrompt)
      expect(await page.locator('#host').innerHTML()).not.toContain(D15_CANARIES.teachBackGuide)

      // 8. Open Help drawer -> opening records ZERO assistance mutations; picking worked example calls deliverOpportunityAssistance!
      const assistBeforeOpen = observedCommands.filter(c => c.includes('deliverOpportunityAssistance')).length
      await page.getByTestId('learn-session-help-button').click()
      await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { timeout: 5_000 })
      expect(observedCommands.filter(c => c.includes('deliverOpportunityAssistance')).length).toBe(assistBeforeOpen)
      expect(await page.locator('[data-testid="learn-session-had-help"]').count()).toBe(0)

      await page.getByTestId('learn-session-help-pick-example').click()
      await page.waitForFunction(
        marker => document.querySelector('[data-testid="learn-session-help-example-content"]')?.textContent?.includes(marker) ?? false,
        D15_CANARIES.workedExample,
        { timeout: 10_000 },
      )
      expect(observedCommands.filter(c => c.includes('deliverOpportunityAssistance')).length).toBe(assistBeforeOpen + 1)
      expect(await page.getByTestId('learn-session-help-example-content').textContent()).toContain(D15_CANARIES.workedExample)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="learn-session-had-help"]', { timeout: 5_000 })

      // 9. Submit final bundle (application + teach-back + confidence) -> real acceptMasterySubmission + scoreMasterySubmission + post-seal teach_back_guide!
      await page.getByTestId('learn-session-answer').fill('Because external net force vanishes across the boundary, total linear momentum is conserved.')
      await page.getByTestId('learn-session-teach-back').fill('Momentum is conserved whenever the isolated system experiences zero net external impulse.')
      await page.locator('label:has([data-testid="learn-session-confidence-4"])').click()
      await page.getByTestId('learn-session-submit').click()
      await page.waitForSelector('[data-testid="learn-session-submitted"]', { timeout: 15_000 })
      await page.waitForSelector('[data-testid="learn-session-teach-back-guide"]', { timeout: 15_000 })
      expect(await page.getByTestId('learn-session-teach-back-guide').textContent()).toContain(D15_CANARIES.teachBackGuide)
      expect(await page.getByTestId('learn-session-had-help').isVisible()).toBe(true)
      // Wait for async scoreMasterySubmission action AND scored UI state to fully settle before checking commands or mutating DB
      await scoreCommandDone
      expect(scoreError).toBeNull()
      await page.waitForSelector('[data-testid="learn-session-score-status"]:not([data-score-state="pending"])', { timeout: 15_000 })
      const typedScore = scoreOutcome as { status?: string, result?: { scorePercent?: number, feedbackCodes?: string[] } } | null
      expect(typedScore?.status).toBe('scored')
      expect(typedScore?.result?.scorePercent).toBe(100)
      expect(typedScore?.result?.feedbackCodes).toContain('assisted_result')

      // Verify full real Convex command chain ran (zero legacy recordAssistanceUse!)
      expect(observedCommands).toContain('convex:mutation:learnV2SessionContent:startStudySession')
      expect(observedCommands).toContain('convex:mutation:learnV2Responses:acceptResponse')
      expect(observedCommands).toContain('convex:mutation:learnV2Responses:deliverFormativeFeedback')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:openIndependentApplication')
      expect(observedCommands).toContain('convex:query:learnV2Mastery:getIndependentApplicationPrompt')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:deliverOpportunityAssistance')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:acceptMasterySubmission')
      expect(observedCommands).toContain('convex:action:learnV2Mastery:scoreMasterySubmission')
      expect(observedCommands.some(c => c.includes('recordAssistanceUse'))).toBe(false)

      // 10. Post-seal source revocation on server -> refreshes fail closed and purge post-seal guide!
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.srcSnapshotB, {
          status: 'rejected',
          effectiveStatus: 'rejected',
          evidencePurgedAt: Date.now(),
        })
      })
      const revokedContent = wireJson(await owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: ids.sessionId,
      }))
      const revokedCandidate = wireJson(await owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }))
      expect(JSON.stringify(revokedContent)).not.toContain(D15_CANARIES.teachBackGuide)
      expect(JSON.stringify(revokedCandidate)).not.toContain(D15_CANARIES.teachBackGuide)
      await page.evaluate(({ content, candidate }) => {
        window.__learnSessionFlowTest.setQueryData(content)
        window.__learnSessionFlowTest.updateProps({ teachingProjection: candidate?.teachingProjection ?? null })
      }, { content: revokedContent, candidate: revokedCandidate })
      await page.waitForFunction(
        marker => !(document.querySelector('#host')?.textContent?.includes(marker) ?? false),
        D15_CANARIES.teachBackGuide,
        { timeout: 5_000 },
      )
      expect(await page.locator('#host').textContent()).not.toContain(D15_CANARIES.teachBackGuide)
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }
  }, 120_000)

  it('AC4: enforces server-backed mid-session source revocation and default-off baseline replay on Today', async () => {
    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: true,
      scoring: true,
      delivery: true,
    })

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(D15_OWNER)
    const ids = await seedD15PhaseDGraph(t, { sessionStatus: 'ready' })

    // Start session and advance through retrieval + prediction so explanation_body is live pre-seal
    await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd15-today-midsession-start-001',
    })
    const retAcc = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: 'learn-v2.responses.v1',
      idempotencyKey: 'd15-today-midsession-ret-001',
      response: {
        target: { responseSlotId: ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse equals net force times duration.' },
      },
    })
    if (retAcc.kind !== 'accepted') throw new Error('Expected retrieval accept')
    await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: 'learn-v2.formative-feedback.v1',
      idempotencyKey: 'd15-today-midsession-ret-fb-001',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'today',
    })
    const predAcc = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: 'learn-v2.responses.v1',
      idempotencyKey: 'd15-today-midsession-pred-001',
      response: {
        target: { responseSlotId: ids.slotIds.prediction },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Isolated systems conserve total momentum.' },
      },
    })
    if (predAcc.kind !== 'accepted') throw new Error('Expected prediction accept')
    await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: 'learn-v2.formative-feedback.v1',
      idempotencyKey: 'd15-today-midsession-pred-fb-001',
      responseSlotId: ids.slotIds.prediction,
      expectedSlotRevision: 2,
      flow: 'today',
    })

    const liveBeforeRevoke = wireJson(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    }))
    expect(JSON.stringify(liveBeforeRevoke)).toContain(D15_CANARIES.explanationProse)

    // 1. Mid-session (pre-seal) source revocation -> real Convex queries AND mounted TodaySession.vue fail closed and purge explanation & worked example!
    const revokeContext: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 832 } })
    const revokePage: Page = await revokeContext.newPage()
    const revokePageErrors: string[] = []
    revokePage.on('pageerror', err => revokePageErrors.push(err.message))
    try {
      await revokePage.route('**/*', (route) => {
        if (route.request().url() === ORIGIN) {
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><title>D15 Mid-Session Revoke Today</title><style>${bundle.css}</style></head><body class="bg-background text-foreground antialiased"></body></html>`,
          })
        }
        return route.abort()
      })
      await revokePage.goto(ORIGIN)
      await revokePage.addScriptTag({ path: resolve(process.cwd(), 'node_modules/mermaid/dist/mermaid.min.js') })
      await revokePage.evaluate(() => {
        window.__mermaidRealModule = { ...window.mermaid }
      })
      await revokePage.addScriptTag({ content: bundle.js })

      const explanationProjection = liveBeforeRevoke?.teachingProjection?.status === 'available'
        ? {
            ...liveBeforeRevoke.teachingProjection,
            stageState: {
              ...liveBeforeRevoke.teachingProjection.stageState,
              currentStage: 'explanation' as const,
            },
          }
        : liveBeforeRevoke?.teachingProjection
      await revokePage.evaluate(({ cand, projection }) => {
        window.__learnSessionFlowTest.mountToday({
          candidate: {
            studySessionId: cand.studySessionId,
            status: cand.status,
            sessionRevision: cand.sessionRevision,
            contentRevision: cand.content.revision,
            planRecordRevision: cand.plan.recordRevision,
            blueprintRecordRevision: cand.blueprint.recordRevision,
            objectiveTitle: cand.objective.title,
            capability: cand.objective.capability,
            estimatedMinutes: cand.objective.estimatedMinutes ?? 30,
            scheduledStartAt: cand.scheduledStartAt,
            scheduledEndAt: cand.scheduledEndAt,
            timezone: cand.timezone,
            reason: 'due',
            progress: { retained: 0, independent: 0, total: 1 },
          },
          teachingProjection: projection,
        })
      }, { cand: liveBeforeRevoke!, projection: explanationProjection })

      await revokePage.waitForSelector('[data-testid="learn-session-stage-explanation"]', { timeout: 10_000 })
      expect(await revokePage.locator('#host').textContent()).toContain(D15_CANARIES.explanationProse)

      await t.run(async (ctx) => {
        await ctx.db.patch(ids.srcSnapshotB, {
          status: 'rejected',
          effectiveStatus: 'rejected',
          evidencePurgedAt: Date.now(),
        })
      })
      const midRevokedCandidate = wireJson(await owner.query(api.learnV2Journey.getSessionCandidate, {
        learningVoidId: ids.voidId,
        studySessionId: ids.sessionId,
      }))
      const midRevokedContent = wireJson(await owner.query(api.learnV2SessionContent.getSessionContent, {
        studySessionId: ids.sessionId,
      }))
      for (const marker of [D15_CANARIES.explanationProse, D15_CANARIES.workedExample, D15_CANARIES.mermaidDesc]) {
        expect(JSON.stringify(midRevokedCandidate)).not.toContain(marker)
        expect(JSON.stringify(midRevokedContent)).not.toContain(marker)
      }

      await revokePage.evaluate(({ content, candidate }) => {
        window.__learnSessionFlowTest.setQueryData(content)
        window.__learnSessionFlowTest.updateProps({ teachingProjection: candidate?.teachingProjection ?? null })
      }, { content: midRevokedContent, candidate: midRevokedCandidate })
      await revokePage.waitForFunction(
        marker => !(document.querySelector('#host')?.textContent?.includes(marker) ?? false),
        D15_CANARIES.explanationProse,
        { timeout: 5_000 },
      )
      expect(await revokePage.locator('#host').textContent()).not.toContain(D15_CANARIES.explanationProse)
      expect(revokePageErrors).toEqual([])
    }
    finally {
      await revokeContext.close()
    }

    // 1b. Server-backed open retained_transfer check on Today -> getSessionCandidate & getSessionContent enforce test_open & leak ZERO canaries!
    const tOpen = convexTest(schema, modules)
    const ownerOpen = tOpen.withIdentity(D15_OWNER)
    const openIds = await seedD15PhaseDGraph(tOpen, { sessionStatus: 'ready' })
    await ownerOpen.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: openIds.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd15-today-testopen-start-001',
    })
    await tOpen.run(async (ctx) => {
      const now = Date.now()
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: D15_OWNER.tokenIdentifier,
        objectiveId: openIds.targetObjectiveId,
        blueprintRevisionId: openIds.blueprintRevisionId,
        studyPlanRevisionId: openIds.studyPlanRevisionId,
        kind: 'independent_application',
        idempotencyKey: 'd15-today-retained-basis-attempt',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        attemptedAt: now - 7 * 86_400_000,
        acceptedAt: now - 7 * 86_400_000,
        masteryStateBefore: 'learning',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: 'learn-v2.mastery-transition.v1',
        result: 'independent',
      })
      const checkCaseId = await ctx.db.insert('learnAssessmentCases', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 10_000,
        caseKey: 'd15-today-open-retained-check-case',
        scenarioFingerprint: '5'.repeat(64),
        solutionFingerprint: '6'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 10_000,
        scopeKind: 'v2',
        learningVoidId: openIds.voidId,
        blueprintRevisionId: openIds.blueprintRevisionId,
        objectiveId: openIds.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: D15_STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(D15_STANDARD_RUBRIC),
        depth: 'working',
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: 'd15-today-open-retained-check',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId,
          clock: {
            protocolVersion: 'protocol.v1',
            schedulingPolicyVersion: 'sched.v1',
            anchorKind: 'independent_application',
            anchorEventId: 'd15-today-anchor',
            anchorAt: now - 7 * 86_400_000,
            horizonDays: 7,
            timezone: 'UTC',
            dueLocalDate: '2026-12-07',
            dueAt: now - 10_000,
            openAt: now - 10_000,
            closeAt: now + 3_600_000,
          },
        },
        assessmentPins: {
          kind: 'calibration',
          caseId: checkCaseId,
          promptDigest: sha256LearnDigest('d15-today-open-check-prompt'),
          assessmentContractVersion: D15_STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(D15_STANDARD_RUBRIC),
          supportManifestDigest: sha256LearnDigest('d15-today-open-check-support'),
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'd15.today.scorer.v1',
          configurationVersion: 'd15.today.scorer.v1',
          configurationDigest: 'a'.repeat(64),
          requestedModel: 'openai/gpt-4o-mini',
          routingMode: 'legacy_auto',
          endpoint: null,
          scorerVersion: 'learn-v2.mastery-scorer.v1',
          promptVersion: 'prompt.v1',
          responseSchemaVersion: 'verdict.v1',
          parserVersion: 'parser.v1',
          guardVersion: 'guard.v1',
          thresholdVersion: 'threshold.v1',
          thresholdPercent: 80,
          transitionVersion: 'learn-v2.mastery-transition.v1' as const,
        },
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'eligibility.v1',
        operationalEligibility: 'eligible',
        dueAt: now - 1_000,
        openAt: now - 1_000,
        closeAt: now + 3_600_000,
        checkSequence: 0,
        originalSlot: true,
      })
    })
    for (const check of [
      {
        name: 'getSessionCandidate',
        run: () => ownerOpen.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: openIds.voidId,
          studySessionId: openIds.sessionId,
        }),
      },
      {
        name: 'getSessionContent',
        run: () => ownerOpen.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: openIds.sessionId,
        }),
      },
    ]) {
      let enforced = false
      try {
        const result = wireJson(await check.run())
        const returnedWire = JSON.stringify(result)
        for (const canary of Object.values(D15_CANARIES)) {
          expect(returnedWire).not.toContain(canary)
        }
        const proj = result && typeof result === 'object' && 'teachingProjection' in result
          ? (result as { teachingProjection?: { status?: string, stageState?: { activeTestOpen?: boolean }, withheldSurfaces?: Array<{ reasonCode?: string }> } }).teachingProjection
          : undefined
        if (
          proj?.status === 'available'
          && proj.stageState?.activeTestOpen === true
          && proj.withheldSurfaces?.some(s => s.reasonCode === 'test_open')
        ) {
          enforced = true
        }
      }
      catch (err) {
        const deniedWire = JSON.stringify(err instanceof Error ? { message: err.message, data: (err as { data?: unknown }).data } : err)
        expect(deniedWire).toContain('test_open')
        for (const canary of Object.values(D15_CANARIES)) {
          expect(deniedWire).not.toContain(canary)
        }
        enforced = true
      }
      expect(enforced, `Expected Today ${check.name} to enforce test_open denial or activeTestOpen withholding`).toBe(true)
    }

    // 2. Default-off baseline replay on Today -> Phase D controls off fails closed on Phase D records (zero teachingProjection)
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.srcSnapshotB, {
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        evidencePurgedAt: undefined,
      })
    })
    setFlags({
      hasEpochs: false,
      approvedEpochs: [],
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      responses: false,
      scoring: false,
      delivery: false,
    })
    const offCandidate = wireJson(await owner.query(api.learnV2Journey.getSessionCandidate, {
      learningVoidId: ids.voidId,
      studySessionId: ids.sessionId,
    }))
    const offContent = wireJson(await owner.query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: ids.sessionId,
    }))
    expect(offCandidate?.teachingProjection).toBeUndefined()
    expect(offContent && 'teachingProjection' in offContent ? offContent.teachingProjection : undefined).toBeUndefined()
  }, 60_000)

  it('AC6: activates M1 closed-beta Phase D controls with frozen initial epoch and keeps live teaching-vs-baseline comparison unverified until real reports are sealed', async () => {
    // Load REAL unmocked production flag & registry modules directly so this test is order-independent (-t "AC6")
    const actualFlagMod = await vi.importActual<typeof import('../../../convex/lib/learnV2TeachingEpochFlag')>(
      '../../../convex/lib/learnV2TeachingEpochFlag',
    )
    const actualRegistryMod = await vi.importActual<typeof import('../../../convex/lib/learnV2TeachingEpochRegistry')>(
      '../../../convex/lib/learnV2TeachingEpochRegistry',
    )
    expect(actualFlagMod.HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(true)
    expect(actualRegistryMod.APPROVED_LEARN_TEACHING_EPOCHS).toHaveLength(1)
    expect(actualRegistryMod.APPROVED_LEARN_TEACHING_EPOCHS[0]).toMatchObject({
      epochId: actualRegistryMod.M1_CLOSED_BETA_TEACHING_EPOCH_ID,
      digest: actualRegistryMod.M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
    })
    expect(actualRegistryMod.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission).toBe(true)
    expect(actualRegistryMod.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission).toBe(true)
    expect(actualRegistryMod.LEARN_TEACHING_ADMISSION_CONTROLS.phaseEAdmission).toBe(true)

    // Verify D12 live comparison handoff strictly separates local fixture proof from real semantic/learning outcomes
    const handoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: null,
    })
    expect(handoff.version).toBe(LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION)
    expect(handoff.payloadFree).toBe(true)
    expect(handoff.flowPoolingAllowed).toBe(false)
    expect(handoff.serverExitVerificationScope).toBe('synthetic_fixtures_only')
    expect(handoff.liveEvidenceGates).toEqual({
      realBaselineCapture: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      semanticCorrectness: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      delayedLearningBenefit: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      realCaseEquivalence: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
    })
    expect(Object.values(handoff.liveEvidenceGates)).not.toContain('passed')
    expect(handoff.protocolGovernance).toEqual({
      baselineOperationalProtocol: {
        ownerProtocolReference: '#362',
        ownerDecisionReference: '#362#issuecomment-7386018386',
        protocolDetailReference: '#362#issuecomment-6652407646',
        approvedOn: '2026-12-03',
        flow: 'v2_today',
        status: 'approved_operational_protocol_pending_runtime_freeze',
        runtimeProtocolFrozenInCode: false,
        approvedOperationalFloors: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
      },
      treatmentComparisonProtocol: {
        ownerDecisionReference: '#644',
        status: 'unapproved_pending_owner_signoff',
        treatmentMeasurementEnrollmentDefault: 'refuse',
        minimumSampleFloors: null,
        comparativeEfficacyCriteriaApproved: false,
      },
      productionActivation: {
        activationGateReference: '#642',
        activationGateMet: false,
        measurementCapabilitiesAllOffInCode: true,
        phaseDDefaultOffInCode: true,
        liveEnrollmentAuthorized: false,
        paidProvidersInvoked: false,
      },
    })
    expect(handoff.reportInputsReady).toBe(false)
    expect(handoff.readyToRunComparison).toBe(false)
    expect(handoff.reportBlockingReasons).toEqual([
      'missing_sealed_baseline_report',
      'missing_sealed_treatment_report',
    ])
    expect(handoff.governanceBlockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).not.toContain('owner_protocol_floors_unapproved')
  })
})
