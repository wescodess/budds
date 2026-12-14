// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { convexTest } from 'convex-test'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { api } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import type { GenerateParams, ScoringGenerateResponse } from '../../../server/utils/ai-gateway'
import { ADAPTIVE_ACTIVATION_CONFIGURATION } from '../../../shared/adaptive-activation-approval'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../../shared/adaptive-v2-pilot-policy'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../../shared/learn-v2-measurement-storage-manifest'
import { sha256LearnDigest } from '../../../shared/learn-v2-learner-brief'
import { privacyDigest } from '../../../convex/lib/learnV2ResponsePrivacy'
import {
  FIXTURE_IDS,
  FIXTURE_STAGE_STATES,
  buildAllTeachingApiFixtures,
  createRichT0TeachingCandidateV2,
} from '../../fixtures/learn-v2-teaching-contracts'
import { projectLearnTeachingForPlayer } from '../../../shared/learn-v2-teaching-api'
import { syntheticReviewedActivationApproval } from '../../fixtures/adaptive-activation-approval'
import type { LearnTeachingEpoch } from '../../../convex/lib/learnV2TeachingEpochContract'
import {
  createLearnScorerRegistry,
  sealLearnScorerConfiguration,
  type BoundLearnScorerConfiguration,
  type LearnScorerRegistry,
} from '../../../convex/lib/learnV2ScorerConfig'
import {
  LEARN_MERMAID_RENDER_POLICY_VERSION,
  LEARN_RICH_RENDERER_VERSION,
} from '../../../app/utils/render-learn-mermaid'
import {
  D15_CANARIES,
  D15_OWNER,
  D15_STANDARD_RUBRIC,
  buildD15FixtureEpoch,
  dispatchSerializedConvexCommand,
  seedD15PhaseDGraph,
  wireJson,
} from '../learn-v2/fixtures/phase-d-serialized-convex-harness'
import type { LearnSessionFlowBrowserHarnessApi } from '../learn-v2/fixtures/session-flow-browser-harness'

declare global {
  interface Window {
    __learnSessionFlowTest: LearnSessionFlowBrowserHarnessApi
    __d15SavedMermaidRender?: typeof import('mermaid')['default']['render']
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
        configurationId: 'd15.canvas.scorer.v1',
        configurationVersion: 'd15.canvas.scorer.v1',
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
        epoch: 'd15.canvas.epoch.v1',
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
const shippedApproval = ADAPTIVE_ACTIVATION_CONFIGURATION.approval
const originalPilotManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)

async function approveSyntheticCanvasPilot(model = 'openai/gpt-4o-mini') {
  const now = Date.now()
  const learnerHash = await privacyDigest(['adaptive-v2-pilot-cohort.v1', D15_OWNER.tokenIdentifier])
  const ownerHash = await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', D15_OWNER.tokenIdentifier])
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
    pilotApproved: true,
    startsAt: new Date(now - 86_400_000).toISOString(),
    endsAt: new Date(now + 30 * 86_400_000).toISOString(),
    cohort: { ...originalPilotManifest.cohort, subjectHashes: [learnerHash] },
    modelPolicies: [{ model, inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...originalPilotManifest.productControls, maxDispatchesPerHour: 10, maxDispatchesPerDay: 24, maxConcurrent: 4, maxReservedMicroUsdPerDay: 500_000 },
    rollback: { ...originalPilotManifest.rollback, enabled: false, ownerSubjectHash: ownerHash },
  })
}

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
} = {}) {
  flags.hasEpochs = opts.hasEpochs ?? true
  flags.approvedEpochs = opts.approvedEpochs ?? (flags.hasEpochs ? [buildD15FixtureEpoch()] : [])
  flags.phaseDAdmission = opts.phaseDAdmission ?? true
  flags.phaseDCanvasAdmission = opts.phaseDCanvasAdmission ?? true
  flags.responses = opts.responses ?? true
  flags.scoring = opts.scoring ?? true
  flags.delivery = opts.delivery ?? true
}

function deterministicScorerResponse(): ScoringGenerateResponse {
  return {
    id: 'd15-canvas-scorer-1',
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
      upstreamRequestId: 'req-d15-canvas-scorer-1',
      endpoint: null,
      revision: null,
      fingerprint: 'fp-d15-canvas-1',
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

function readResolvedPackageVersion(pkgName: string): string {
  const pkgPath = resolve(process.cwd(), 'node_modules', pkgName, 'package.json')
  return (JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string }).version
}

async function openCanvasHarnessPage(): Promise<{ context: BrowserContext, page: Page, pageErrors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 832 } })
  const page = await context.newPage()
  const pageErrors: string[] = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === ORIGIN) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><title>D15 Serialized Canvas</title><style>${bundle.css}</style></head><body class="bg-background text-foreground antialiased"></body></html>`,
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
  return { context, page, pageErrors }
}

describe('D15 AC2/AC4/AC5/AC6: ReadySessionCanvas against actual serialized D12 Convex projections in real Chromium', () => {
  let savedLearnV2Enabled: string | undefined
  let savedAdaptiveEnabled: string | undefined
  let savedPilotManifest: string | undefined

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
    if (!executablePath) throw new Error('Chromium executable required for D15 Canvas verification')
    browser = await chromium.launch({ headless: true, executablePath })
  })

  afterAll(async () => {
    await browser?.close()
  })

  beforeEach(async () => {
    savedLearnV2Enabled = process.env.LEARN_V2_ENABLED
    savedAdaptiveEnabled = process.env.LEARN_ADAPTIVE_EXPERIENCE_ENABLED
    savedPilotManifest = process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
    process.env.LEARN_V2_ENABLED = 'true'
    process.env.LEARN_ADAPTIVE_EXPERIENCE_ENABLED = 'true'
    process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST = ADAPTIVE_V2_PILOT_MANIFEST.version
    ADAPTIVE_ACTIVATION_CONFIGURATION.approval = syntheticReviewedActivationApproval()
    await approveSyntheticCanvasPilot()
    flags.generateCompletionMock.mockReset().mockResolvedValue(deterministicScorerResponse())
  })

  afterEach(() => {
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, structuredClone(originalPilotManifest))
    if (savedLearnV2Enabled === undefined) delete process.env.LEARN_V2_ENABLED
    else process.env.LEARN_V2_ENABLED = savedLearnV2Enabled
    if (savedAdaptiveEnabled === undefined) delete process.env.LEARN_ADAPTIVE_EXPERIENCE_ENABLED
    else process.env.LEARN_ADAPTIVE_EXPERIENCE_ENABLED = savedAdaptiveEnabled
    if (savedPilotManifest === undefined) delete process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
    else process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST = savedPilotManifest
    ADAPTIVE_ACTIVATION_CONFIGURATION.approval = shippedApproval
    setFlags({
      hasEpochs: false,
      approvedEpochs: [],
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      responses: false,
      scoring: false,
      delivery: false,
    })
  })

  it('AC2 & AC4: drives full Canvas session via default createDefaultConvexFlowCommands against actual serialized getCanvas projections with zero pre-commit leak and post-seal revocation', async () => {
    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: false,
      scoring: false,
      delivery: false,
    })

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(D15_OWNER)
    const ids = await seedD15PhaseDGraph(t, { sessionStatus: 'ready' })

    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd15-canvas-attach-01',
    })
    expect(attached.kind).toBe('attached')
    if (attached.kind !== 'attached') throw new Error('Expected Canvas attach')

    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: true,
      scoring: true,
      delivery: true,
    })

    const initialCanvas = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: attached.threadId,
    }))
    expect(initialCanvas?.teachingProjection).toBeDefined()
    const initialWireText = JSON.stringify(initialCanvas)
    expect(initialWireText).not.toContain(D15_CANARIES.retrievalGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.predictionGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceGuideDiagramDesc)
    expect(initialWireText).not.toContain(D15_CANARIES.practiceFinalStep)
    expect(initialWireText).not.toContain(D15_CANARIES.applicationPrompt)
    expect(initialWireText).not.toContain(D15_CANARIES.teachBackGuide)
    expect(initialWireText).not.toContain(D15_CANARIES.rubricCriterionCanary)

    const { context, page, pageErrors } = await openCanvasHarnessPage()
    const observedCommands: string[] = []
    try {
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
            host: 'canvas',
            threadId: attached.threadId,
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

      // Mount REAL ReadySessionCanvas.vue: only refreshProjection is bridged (simulating reactive useConvexQuery);
      // every mutation/query/action executes via REAL unmodified createDefaultConvexFlowCommands('canvas')!
      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.mountCanvas(
          { canvas },
          { enabledCommands: ['refreshProjection'] },
        )
      }, { canvas: initialCanvas! })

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

      // Click visible pre-commit citation pill on Canvas -> ONLY visible segment claim order (0) is exposed, ZERO hidden claims leak!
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

      // Retrieval -> Prediction -> Explanation (Mermaid 12.3.0 SVG) -> Worked example -> Practice
      await page.getByTestId('learn-session-retrieval-input').fill('Impulse equals force times contact duration.')
      await page.getByTestId('learn-session-retrieval-commit').click()
      await page.waitForSelector('[data-testid="learn-session-retrieval-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-retrieval-guide').textContent()).toContain(D15_CANARIES.retrievalGuide)

      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-stage-prediction"]', { timeout: 5_000 })
      await page.getByTestId('learn-session-prediction-input').fill('Total momentum stays constant in an isolated collision.')
      await page.getByTestId('learn-session-prediction-commit').click()
      await page.waitForSelector('[data-testid="learn-session-prediction-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-prediction-guide').textContent()).toContain(D15_CANARIES.predictionGuide)

      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-stage-explanation"]', { timeout: 5_000 })
      await page.waitForSelector('[data-testid="learn-rich-mermaid-svg"] svg', { timeout: 10_000 })
      await page.getByTestId('learn-session-continue').click()

      await page.waitForSelector('[data-testid="learn-session-stage-worked_example"]', { timeout: 5_000 })
      await page.getByTestId('learn-session-continue').click()

      await page.waitForSelector('[data-testid="learn-session-stage-practice"]', { timeout: 5_000 })
      const prePracticeCommitHtml = await page.locator('#host').innerHTML()
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceFinalStep)
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceGuide)
      expect(prePracticeCommitHtml).not.toContain(D15_CANARIES.practiceGuideDiagramDesc)
      await page.getByTestId('learn-session-practice-input').fill('Divide total initial momentum by total mass.')
      await page.getByTestId('learn-session-practice-commit').click()
      await page.waitForSelector('[data-testid="learn-session-practice-guide"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-practice-guide').textContent()).toContain(D15_CANARIES.practiceGuide)

      // Threshold -> Start a new case -> real Canvas openIndependentApplication + getIndependentApplicationPrompt
      await page.getByTestId('learn-session-continue').click()
      await page.waitForSelector('[data-testid="learn-session-threshold"]', { timeout: 5_000 })
      expect(await page.locator('#host').innerHTML()).not.toContain(D15_CANARIES.applicationPrompt)
      await page.getByTestId('learn-session-start-case').click()
      await page.waitForSelector('[data-testid="learn-session-case"]', { timeout: 10_000 })
      expect(await page.getByTestId('learn-session-case-prompt').textContent()).toContain(D15_CANARIES.applicationPrompt)
      expect(await page.locator('#host').innerHTML()).not.toContain(D15_CANARIES.teachBackGuide)

      // Help drawer on Canvas -> real deliverOpportunityAssistance (flow: 'canvas') + "Had help" + worked example
      await page.getByTestId('learn-session-help-button').click()
      await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { timeout: 5_000 })
      await page.getByTestId('learn-session-help-pick-example').click()
      // Wait deterministically for async refreshProjection() to deliver the released worked example content (no race on CI)
      await page.waitForFunction(
        marker => document.querySelector('[data-testid="learn-session-help-example-content"]')?.textContent?.includes(marker) ?? false,
        D15_CANARIES.workedExample,
        { timeout: 10_000 },
      )
      expect(await page.getByTestId('learn-session-help-example-content').textContent()).toContain(D15_CANARIES.workedExample)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="learn-session-had-help"]', { timeout: 5_000 })

      // Submit final bundle + deterministic scoring + post-seal teach_back_guide
      await page.getByTestId('learn-session-answer').fill('With zero external net force, total momentum is conserved across the collision.')
      await page.getByTestId('learn-session-teach-back').fill('Momentum is conserved whenever the isolated system has zero external impulse.')
      await page.locator('label:has([data-testid="learn-session-confidence-4"])').click()
      await page.getByTestId('learn-session-submit').click()
      await page.waitForSelector('[data-testid="learn-session-submitted"]', { timeout: 15_000 })
      await page.waitForSelector('[data-testid="learn-session-teach-back-guide"]', { timeout: 15_000 })
      expect(await page.getByTestId('learn-session-teach-back-guide').textContent()).toContain(D15_CANARIES.teachBackGuide)
      // Wait for async scoreMasterySubmission action AND scored UI state to fully settle before checking commands or mutating DB
      await scoreCommandDone
      expect(scoreError).toBeNull()
      await page.waitForSelector('[data-testid="learn-session-score-status"]:not([data-score-state="pending"])', { timeout: 15_000 })
      const typedScore = scoreOutcome as { status?: string, result?: { scorePercent?: number, feedbackCodes?: string[] } } | null
      expect(typedScore?.status).toBe('scored')
      expect(typedScore?.result?.scorePercent).toBe(100)
      expect(typedScore?.result?.feedbackCodes).toContain('assisted_result')

      expect(observedCommands).toContain('convex:mutation:learnV2SessionContent:startStudySession')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:openIndependentApplication')
      expect(observedCommands).toContain('convex:query:learnV2Mastery:getIndependentApplicationPrompt')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:deliverOpportunityAssistance')
      expect(observedCommands).toContain('convex:mutation:learnV2Mastery:acceptMasterySubmission')
      expect(observedCommands).toContain('convex:action:learnV2Mastery:scoreMasterySubmission')

      // Post-seal worked example reopen on Canvas emits ZERO new deliverOpportunityAssistance mutations
      const assistCountBeforePostSeal = observedCommands.filter(c => c.includes('deliverOpportunityAssistance')).length
      await page.getByTestId('learn-session-post-seal-example').click()
      await page.waitForFunction(
        marker => document.querySelector('[data-testid="learn-session-help-example-content"]')?.textContent?.includes(marker) ?? false,
        D15_CANARIES.workedExample,
        { timeout: 10_000 },
      )
      expect(observedCommands.filter(c => c.includes('deliverOpportunityAssistance')).length).toBe(assistCountBeforePostSeal)
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="learn-session-help-drawer"]', { state: 'detached', timeout: 5_000 })

      // Post-seal source revocation on Canvas -> fails closed and removes post-seal guide!
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.srcSnapshotB, {
          status: 'rejected',
          effectiveStatus: 'rejected',
          evidencePurgedAt: Date.now(),
        })
      })
      const revokedCanvas = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attached.threadId,
      }))
      expect(JSON.stringify(revokedCanvas)).not.toContain(D15_CANARIES.teachBackGuide)
      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.updateProps({
          canvas,
          teachingProjection: canvas?.teachingProjection ?? null,
        })
      }, { canvas: revokedCanvas! })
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

  it('AC4 & AC5: enforces open-check canary withholding on Canvas, baseline replay when default-off, and Canvas render-failure non-mutation', async () => {
    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: false,
      scoring: false,
      delivery: false,
    })

    const t = convexTest(schema, modules)
    const owner = t.withIdentity(D15_OWNER)
    const ids = await seedD15PhaseDGraph(t, { sessionStatus: 'ready' })

    const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      idempotencyKey: 'd15-canvas-attach-02',
    })
    if (attached.kind !== 'attached') throw new Error('Expected Canvas attach')

    setFlags({
      hasEpochs: true,
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      responses: true,
      scoring: true,
      delivery: true,
    })

    // 1. Start session and advance through retrieval + prediction so the server genuinely releases explanation_body (with Mermaid diagram)
    await owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: ids.sessionId,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd15-canvas-test2-start-001',
    })
    const retAcc = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: 'learn-v2.responses.v1',
      idempotencyKey: 'd15-canvas-test2-ret-001',
      response: {
        target: { responseSlotId: ids.slotIds.retrieval },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Impulse equals net force times time.' },
      },
    })
    if (retAcc.kind !== 'accepted') throw new Error('Expected retrieval accept')
    await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: 'learn-v2.formative-feedback.v1',
      idempotencyKey: 'd15-canvas-test2-ret-fb-001',
      responseSlotId: ids.slotIds.retrieval,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })
    const predAcc = await owner.mutation(api.learnV2Responses.acceptResponse, {
      version: 'learn-v2.responses.v1',
      idempotencyKey: 'd15-canvas-test2-pred-001',
      response: {
        target: { responseSlotId: ids.slotIds.prediction },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Momentum is conserved when net external force is zero.' },
      },
    })
    if (predAcc.kind !== 'accepted') throw new Error('Expected prediction accept')
    await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, {
      version: 'learn-v2.formative-feedback.v1',
      idempotencyKey: 'd15-canvas-test2-pred-fb-001',
      responseSlotId: ids.slotIds.prediction,
      expectedSlotRevision: 2,
      flow: 'canvas',
    })

    // Capture real serialized Canvas projection now that explanation_body (with Mermaid diagram) is released
    const normalCanvas = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: attached.threadId,
    }))
    expect(normalCanvas?.teachingProjection?.status).toBe('available')
    if (!normalCanvas?.teachingProjection || normalCanvas.teachingProjection.status !== 'available') {
      throw new Error('Expected available canvas projection')
    }
    expect(normalCanvas.teachingProjection.surfaces.some(s => s.role === 'explanation_body')).toBe(true)

    // 1. Insert an active open retained_transfer check -> getCanvas MUST fail closed with test_open & leak ZERO canaries!
    await t.run(async (ctx) => {
      const now = Date.now()
      const basisAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: D15_OWNER.tokenIdentifier,
        objectiveId: ids.targetObjectiveId,
        blueprintRevisionId: ids.blueprintRevisionId,
        studyPlanRevisionId: ids.studyPlanRevisionId,
        kind: 'independent_application',
        idempotencyKey: 'd15-canvas-retained-basis-attempt',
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
        caseKey: 'd15-open-retained-check-case',
        scenarioFingerprint: '7'.repeat(64),
        solutionFingerprint: '8'.repeat(64),
        identityPolicyVersion: 'identity.v1',
        usageClass: 'unknown',
      })
      await ctx.db.insert('learnAssessmentOpportunities', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 10_000,
        scopeKind: 'v2',
        learningVoidId: ids.voidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.targetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: D15_STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(D15_STANDARD_RUBRIC),
        depth: 'working',
        contextPins: { kind: 'calibration' },
        evidenceStatus: 'available',
        delayedCheckId: 'd15-open-retained-check',
        purpose: {
          kind: 'retained_transfer',
          basisAttemptId,
          clock: {
            protocolVersion: 'protocol.v1',
            schedulingPolicyVersion: 'sched.v1',
            anchorKind: 'independent_application',
            anchorEventId: 'd15-canvas-anchor',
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
          promptDigest: sha256LearnDigest('d15-open-check-prompt'),
          assessmentContractVersion: D15_STANDARD_RUBRIC.version,
          assessmentContractDigest: sha256LearnDigest(D15_STANDARD_RUBRIC),
          supportManifestDigest: sha256LearnDigest('d15-open-check-support'),
        },
        scoringBinding: {
          kind: 'model',
          configurationId: 'd15.canvas.scorer.v1',
          configurationVersion: 'd15.canvas.scorer.v1',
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

    // Unambiguous server-backed test_open enforcement check (must either deny with test_open or return activeTestOpen: true + reasonCode 'test_open')
    let observedTestOpenEnforcement = false
    let serverReturnedCanvas: typeof normalCanvas | null = null
    try {
      serverReturnedCanvas = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attached.threadId,
      }))
      const returnedWire = JSON.stringify(serverReturnedCanvas)
      for (const canary of Object.values(D15_CANARIES)) {
        expect(returnedWire).not.toContain(canary)
      }
      if (
        serverReturnedCanvas?.teachingProjection?.status === 'available'
        && serverReturnedCanvas.teachingProjection.stageState.activeTestOpen === true
        && serverReturnedCanvas.teachingProjection.withheldSurfaces.some(s => s.reasonCode === 'test_open')
      ) {
        observedTestOpenEnforcement = true
      }
    }
    catch (err) {
      const deniedWire = JSON.stringify(err instanceof Error ? { message: err.message, data: (err as { data?: unknown }).data } : err)
      expect(deniedWire).toContain('test_open')
      for (const canary of Object.values(D15_CANARIES)) {
        expect(deniedWire).not.toContain(canary)
      }
      observedTestOpenEnforcement = true
    }
    expect(observedTestOpenEnforcement, 'Expected getCanvas to enforce test_open denial or activeTestOpen withholding').toBe(true)

    const { context, page, pageErrors } = await openCanvasHarnessPage()
    const expectedMermaid = readResolvedPackageVersion('mermaid')
    const expectedDomPurify = readResolvedPackageVersion('dompurify')
    const apiFixtures = buildAllTeachingApiFixtures()
    try {
      // 1b. Render active_test_open pause state on ReadySessionCanvas using real server projection (or canonical projectLearnTeachingForPlayer Canvas activeTestOpen projection when server denied via ConvexError)
      const canonicalCanvasActiveTestOpen = projectLearnTeachingForPlayer(
        createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' }),
        {
          player: 'canvas',
          threadId: FIXTURE_IDS.threadId,
          activityId: FIXTURE_IDS.activityId,
          sessionContentId: FIXTURE_IDS.sessionContentId,
          contentRevision: 1,
          objectiveMetadata: {
            objectiveId: FIXTURE_IDS.primaryObjectiveId,
            title: 'Conserve linear momentum',
            capability: 'Apply momentum conservation across isolated collision boundaries',
          },
          scheduleMetadata: { nextReviewAt: 1_800_604_800_000, reviewState: 'scheduled' },
          stageState: FIXTURE_STAGE_STATES.activeTestOpen,
        },
      )
      expect(canonicalCanvasActiveTestOpen.status).toBe('available')
      if (canonicalCanvasActiveTestOpen.status === 'available') {
        expect(canonicalCanvasActiveTestOpen.surfaces).toEqual([])
      }
      const activeTestOpenCanvas = serverReturnedCanvas?.teachingProjection?.status === 'available'
        ? serverReturnedCanvas
        : {
            ...normalCanvas,
            status: 'started',
            teachingProjection: canonicalCanvasActiveTestOpen,
          }
      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.mountCanvas({ canvas })
      }, { canvas: activeTestOpenCanvas })
      await page.waitForSelector('[data-testid="learn-session-test-open-paused"]', { timeout: 5_000 })
      const pausedDom = await page.locator('#host').innerHTML()
      for (const canary of [
        ...Object.values(D15_CANARIES),
        '12 kg*m/s',
        '2 kg glider',
        '5 kg railcar',
        'Impulse equals net force times contact duration',
        'Confirm zero net external force',
      ]) {
        expect(pausedDom).not.toContain(canary)
      }

      // 1c. Verify Canvas per-segment visible citations + T1 fetched attribution on ReadySessionCanvas
      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.mountCanvas({ canvas })
      }, {
        canvas: {
          ...normalCanvas,
          status: 'started',
          teachingProjection: apiFixtures.canvas.teachingOnlyLowerTier,
        },
      })
      const t1CanvasPill = page.locator('[data-testid^="learn-rich-citation-pill-"]').first()
      await t1CanvasPill.waitFor({ state: 'visible', timeout: 5_000 })
      await t1CanvasPill.click()
      const canvasT1Citations = await page.evaluate(() => window.__learnSessionFlowTest.getSelectedCitations())
      expect(canvasT1Citations.some(c => c.provenanceTier === 'T1_fetched_attributed' && Boolean(c.t1Locator))).toBe(true)
      expect(await page.locator('#host').textContent()).toMatch(/openstax|source|fetched|attribution/i)

      // 2. Force Canvas render failure on explanation diagram -> AC5 separate telemetry & zero mutations + deterministic restore!
      const explanationCanvas = {
        ...normalCanvas,
        status: 'started',
        teachingProjection: {
          ...normalCanvas.teachingProjection,
          stageState: {
            ...normalCanvas.teachingProjection.stageState,
            currentStage: 'explanation',
          },
        },
      }
      try {
        await page.evaluate(({ canvas }) => {
          window.__d15SavedMermaidRender = window.__mermaidRealModule.render
          window.__mermaidRealModule.render = async () => {
            throw new Error('simulated_canvas_mermaid_failure')
          }
          window.__learnSessionFlowTest.mountCanvas({
            canvas,
            teachingEpochId: 'epoch-canvas-d15-separate-v1',
          })
        }, { canvas: explanationCanvas })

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
      const canvasAc5 = await page.evaluate(() => ({
        reports: window.__learnSessionFlowTest.getDeliveryReports(),
        legacyCalls: window.__learnSessionFlowTest.getLegacyConvexCalls(),
        events: window.__learnSessionFlowTest.getEmittedEvents(),
        text: document.querySelector('#host')?.textContent ?? '',
      }))
      const report = canvasAc5.reports.find(r => r.failureCodes.includes('mermaid_render_failed'))
      expect(report).toBeDefined()
      expect(report!.realizedDelivery).toBe('rich_with_diagram_text_fallback')
      expect(report!.rendererVersion).toBe(LEARN_RICH_RENDERER_VERSION)
      expect(report!.mermaidPolicyVersion).toBe(LEARN_MERMAID_RENDER_POLICY_VERSION)
      expect(report!.libraryVersions).toEqual({ mermaid: expectedMermaid, dompurify: expectedDomPurify })
      expect(report!.teachingEpochId).toBe('epoch-canvas-d15-separate-v1')
      expect(canvasAc5.text).toContain(D15_CANARIES.mermaidDesc)
      expect(canvasAc5.legacyCalls.filter(c => c.kind !== 'query')).toEqual([])
      expect(canvasAc5.events).not.toContain('completed')

      // 2b. Mid-session (pre-seal) source revocation on Canvas -> cancel open check, revoke srcSnapshotB pre-seal, verify getCanvas fails closed & purges DOM!
      await t.run(async (ctx) => {
        const openChecks = await ctx.db.query('learnAssessmentOpportunities')
          .withIndex('by_userId_and_delayedCheckId', q => q.eq('userId', D15_OWNER.tokenIdentifier).eq('delayedCheckId', 'd15-open-retained-check'))
          .collect()
        for (const row of openChecks) {
          await ctx.db.patch(row._id, { phase: 'cancelled' })
        }
        await ctx.db.patch(ids.srcSnapshotB, {
          status: 'rejected',
          effectiveStatus: 'rejected',
          evidencePurgedAt: Date.now(),
        })
      })
      const midRevokedCanvas = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: attached.threadId,
      }))
      expect(midRevokedCanvas?.teachingProjection).toBeUndefined()
      for (const marker of [D15_CANARIES.explanationProse, D15_CANARIES.mermaidDesc, D15_CANARIES.workedExample]) {
        expect(JSON.stringify(midRevokedCanvas)).not.toContain(marker)
      }
      await page.evaluate(({ canvas }) => {
        window.__learnSessionFlowTest.updateProps({
          canvas,
          teachingProjection: canvas?.teachingProjection ?? null,
        })
      }, { canvas: midRevokedCanvas! })
      await page.waitForFunction(
        marker => !(document.querySelector('#host')?.textContent?.includes(marker) ?? false),
        D15_CANARIES.mermaidDesc,
        { timeout: 5_000 },
      )
      expect(await page.locator('#host').textContent()).not.toContain(D15_CANARIES.explanationProse)
      expect(pageErrors).toEqual([])
    }
    finally {
      await context.close()
    }

    // 3. Default-off Phase D controls fail closed on Phase D records (baseline replay isolation)
    setFlags({
      hasEpochs: false,
      approvedEpochs: [],
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      responses: false,
      scoring: false,
      delivery: false,
    })
    const canvasWhenDefaultOff = await owner.query(api.learnAdaptiveCanvas.getCanvas, {
      threadId: attached.threadId,
    })
    expect(canvasWhenDefaultOff?.teachingProjection).toBeUndefined()
  }, 120_000)
})
