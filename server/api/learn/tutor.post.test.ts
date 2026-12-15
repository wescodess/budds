/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { getFunctionName } from 'convex/server'
import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import schema from '../../../convex/schema'
import { encodeM3ExternalId } from '../../../convex/learnM3McpTools'
import { withdrawObservedPublicAccess } from '../../../convex/lib/learnPhaseGSourceAuthority'
import { LEARN_DELAYED_DELIVERY_VERSION } from '../../../convex/lib/learnV2SessionStates'
import { LEARN_M2_TUTOR_POLICY_VERSION } from '../../../shared/learn-m2-capabilities'
import { M2_TUTOR_RESPONSE_JSON_SCHEMA } from '../../../shared/learn-m2-tutor'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  createByokKeyring,
  encryptByokSecret,
  formatByokKeyVersion,
  formatMaskedCredentialSuffix,
} from '../../../shared/learn-m3-byok-crypto'
import { generateByokKeyId, M3_BYOK_BRIDGE_PATH } from '../../../shared/learn-m3-byok-vault'
import { T2_REQUIRED_LABEL } from '../../../shared/learn-phase-g-discovery'
import { seedMeasurementStorage } from '../../../tests/fixtures/learn-v2-measurement-storage'
import type { GenerateParams, GenerateResponse } from '../../utils/ai-gateway'
import { BYOK_OPENROUTER_CHAT_COMPLETIONS_URL } from '../../utils/learn-m3-byok-transport'

const m2Flags = vi.hoisted(() => ({ enabled: true }))
const m3ByokFlags = vi.hoisted(() => ({ enabled: false }))
const m3McpFlags = vi.hoisted(() => ({ enabled: false }))
const m3BillingFlags = vi.hoisted(() => ({ enabled: false }))
const mocks = vi.hoisted(() => ({
  client: null as null | {
    query: (...args: unknown[]) => Promise<unknown>
    mutation: (...args: unknown[]) => Promise<unknown>
  },
  generateCompletion: vi.fn<(params: GenerateParams) => Promise<GenerateResponse>>(),
  readBody: vi.fn(),
  setResponseHeader: vi.fn(),
}))

vi.mock('../../../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
  }
})

vi.mock('../../../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() { return m3ByokFlags.enabled || m3McpFlags.enabled },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        harnessPreferences: false,
        remoteMcp: m3McpFlags.enabled,
        byokVault: m3ByokFlags.enabled,
      }
    },
    isLearnM3RemoteMcpEnabled: () => m3McpFlags.enabled,
    isLearnM3ByokVaultEnabled: () => m3ByokFlags.enabled,
  }
})

vi.mock('../../../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return m3BillingFlags.enabled },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: m3BillingFlags.enabled,
        stripeCheckout: m3BillingFlags.enabled,
        stripeWebhooks: m3BillingFlags.enabled,
      }
    },
    isLearnM3BillingEnabled: () => m3BillingFlags.enabled,
    isLearnM3StripeCheckoutEnabled: () => m3BillingFlags.enabled,
    isLearnM3StripeWebhooksEnabled: () => m3BillingFlags.enabled,
  }
})

vi.mock('../../utils/convex-client', () => ({
  makeConvexClient: vi.fn((event: H3Event) => {
    const token = (event.context as Record<string, unknown>).convexToken
    if (!token) return null
    return mocks.client
  }),
}))

vi.mock('../../utils/ai-gateway', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/ai-gateway')>()
  return {
    ...actual,
    generateCompletion: (...args: Parameters<typeof actual.generateCompletion>) =>
      mocks.generateCompletion(args[0]),
  }
})

vi.stubGlobal('defineEventHandler', (handler: (event: H3Event) => unknown) => handler)
vi.stubGlobal('createError', (options: { statusCode: number, message: string, data?: unknown }) =>
  Object.assign(new Error(options.message), options))
vi.stubGlobal('readBody', (event: H3Event) => mocks.readBody(event))
vi.stubGlobal('setResponseHeader', (...args: unknown[]) => mocks.setResponseHeader(...args))

const tutorHandler = (await import('./tutor.post')).default
const convexModules = import.meta.glob('../../../convex/**/*.ts')

const OWNER = {
  tokenIdentifier: 'https://auth.example.com|tutor_api_owner',
  name: 'Tutor API Owner',
  email: 'tutor.api@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 12, 0, 0)

function makeModelCompletion(payload: Record<string, unknown>, model = 'qwen/qwen3-32b'): GenerateResponse {
  return {
    id: 'gen_secret_provider_id_123',
    model,
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: JSON.stringify({
          reply: 'Clear grounded explanation.',
          provenanceTier: 'T0',
          t2TeachingUse: null,
          citedSourceSnapshotIds: [],
          mermaidSource: null,
          mermaidDescription: null,
          revisionCheckpoints: null,
          ...payload,
        }),
      },
      finish_reason: 'stop',
    }],
    usage: {
      prompt_tokens: 180,
      completion_tokens: 95,
      total_tokens: 275,
      cost: 0.00012,
    },
  }
}

async function seedApiFixture(options: {
  withWebSource?: boolean
  lockedAssessment?: boolean
} = {}) {
  const t = convexTest(schema, convexModules)
  const owner = t.withIdentity(OWNER)
  const canary = 'API_RUBRIC_CANARY_7744'
  const webUrl = 'https://oer.example.org/calculus/chain-rule'

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: OWNER.tokenIdentifier,
      name: OWNER.name,
      email: OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
    })
    const folderId = await ctx.db.insert('folders', {
      userId: OWNER.tokenIdentifier,
      name: 'Calculus Folder',
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId: OWNER.tokenIdentifier,
      folderId,
      filename: 'chain-rule.txt',
      status: 'success',
      fileSize: 256,
      sourceType: 'file',
      contentHash: 'c'.repeat(64),
      sourceRevision: 'calc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: OWNER.tokenIdentifier,
      folderId,
      title: 'Calculus I',
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: options.withWebSource ? 'folder_plus_web' : 'folder_only',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Chain Rule for Composite Functions',
      capability: 'Differentiate composite functions by multiplying outer and inner derivatives',
      depth: 'working',
      assessmentContract: {
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: `PRIVATE_RUBRIC_INSTR_${canary}`,
        passingScorePercent: 80,
        criteria: [
          { key: `outer_inner_secret_${canary}`, description: `SECRET_DESC_${canary}`, weightPercent: 100 },
        ],
      },
    })
    const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${documentId}`,
      folderDocumentId: documentId,
      title: 'Chain Rule Notes',
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: folderIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'c'.repeat(64),
      sourceRevision: 'calc.r1',
      folderId,
      filename: 'chain-rule.txt',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_TIME,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: folderSnapshotId,
      locator: 'p.2',
      excerpt: 'If y = f(g(x)), then dy/dx = f\'(g(x)) * g\'(x).',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER.tokenIdentifier,
      objectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    let webSnapshotId: Id<'learnSourceSnapshots'> | undefined
    if (options.withWebSource) {
      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: OWNER.tokenIdentifier,
        learningVoidId,
        origin: 'open_database',
        externalKey: webUrl,
        canonicalUrl: webUrl,
        publicLocator: webUrl,
        privateLocator: webUrl,
        title: 'OpenStax Calculus Chain Rule',
      })
      webSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: OWNER.tokenIdentifier,
        sourceIdentityId: webIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash: 'd'.repeat(64),
        publicLocator: webUrl,
        privateLocator: webUrl,
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        trustClassification: 'untrusted_source_data',
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: OWNER.tokenIdentifier,
        sourceSnapshotId: webSnapshotId,
        locator: 'sec.3.6',
        privateLocator: webUrl,
        excerpt: 'Identify the outer function f and inner function g before differentiating.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: OWNER.tokenIdentifier,
        objectiveId,
        sourceSnapshotId: webSnapshotId,
        coverage: 'strong',
      })
    }

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: OWNER.tokenIdentifier,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: BASE_TIME,
      scheduledEndAt: BASE_TIME + 30 * 60_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'learning',
      effectiveDurationMinutes: 30,
      ...(options.lockedAssessment
        ? { assessmentPurpose: 'retained_transfer' as const, schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION }
        : {}),
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: OWNER.tokenIdentifier,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: 'sha256:in',
      candidateDigest: 'sha256:out',
      assessmentRubricSnapshot: JSON.stringify({
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: `SESSION_RUBRIC_${canary}`,
        passingScorePercent: 80,
        criteria: [{ key: `sess_key_${canary}`, description: `SESS_DESC_${canary}`, weightPercent: 100 }],
      }),
      ...(webSnapshotId ? { publicSourceSnapshotIds: [webSnapshotId], publicSourceAuditStatus: 'web_tracked' as const } : {}),
      createdAt: BASE_TIME,
      publishedAt: BASE_TIME,
    })
    const lessonHighlightText = 'WEB_DERIVED_LESSON_HIGHLIGHT_CHAIN_RULE: Differentiate the outer shell before scaling by the inner slope.'
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER.tokenIdentifier,
      sessionContentId,
      order: 0,
      kind: 'concept_explanation',
      content: lessonHighlightText,
    })

    return {
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      folderSnapshotId,
      webSnapshotId,
      webUrl,
      canary,
      lessonHighlightText,
    }
  })

  const querySpy = vi.fn((ref: unknown, args: unknown) => owner.query(ref as never, args as never))
  const mutationSpy = vi.fn((ref: unknown, args: unknown) => owner.mutation(ref as never, args as never))
  mocks.client = { query: querySpy, mutation: mutationSpy }

  return { t, owner, ids, querySpy, mutationSpy }
}

const authedEvent = () => ({ context: { convexToken: 'valid-jwt-token' } }) as unknown as H3Event

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2Flags.enabled = true
  m3ByokFlags.enabled = false
  m3McpFlags.enabled = false
  m3BillingFlags.enabled = false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
  vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
  mocks.generateCompletion.mockReset()
  mocks.readBody.mockReset()
  mocks.setResponseHeader.mockReset()
  mocks.client = null
})

afterEach(() => {
  m2Flags.enabled = true
  m3ByokFlags.enabled = false
  m3McpFlags.enabled = false
  m3BillingFlags.enabled = false
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('POST /api/learn/tutor', () => {
  test('fails closed with 404 when inSessionTutor capability is disabled (zero Convex/LLM calls)', async () => {
    m2Flags.enabled = false
    const { querySpy, mutationSpy } = await seedApiFixture()
    mocks.readBody.mockResolvedValue({ studySessionId: 'studySession_123456', action: 'explain_simpler' })

    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 404, message: 'Not found' })
    expect(querySpy).not.toHaveBeenCalled()
    expect(mutationSpy).not.toHaveBeenCalled()
    expect(mocks.generateCompletion).not.toHaveBeenCalled()
  })

  test('enforces authentication (401) and strict pre-DB schema validation (400) rejecting client-supplied sourceBody/rubric/answerKey', async () => {
    const { querySpy, mutationSpy, ids } = await seedApiFixture()

    await expect(tutorHandler({ context: {} } as unknown as H3Event)).rejects.toMatchObject({ statusCode: 401 })

    // Client attempts to inject sourceBody, rubric, or answerKey -> rejected at 400 BEFORE Convex or LLM.
    for (const badBody of [
      { studySessionId: String(ids.studySessionId), action: 'explain_simpler', sourceBody: 'Injected text' },
      { studySessionId: String(ids.studySessionId), action: 'explain_simpler', rubric: 'Injected rubric' },
      { studySessionId: String(ids.studySessionId), action: 'explain_simpler', answerKey: '42' },
      { studySessionId: String(ids.studySessionId), action: 'progressive_hint' },
      { studySessionId: String(ids.studySessionId), action: 'revise_before_answer' },
    ]) {
      mocks.readBody.mockResolvedValueOnce(badBody)
      await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 400 })
    }

    expect(querySpy).not.toHaveBeenCalled()
    expect(mutationSpy).not.toHaveBeenCalled()
    expect(mocks.generateCompletion).not.toHaveBeenCalled()
  })

  test('runs grounded end-to-end tutor pipeline through R3_socratic_tutor open-weight router, persists in Convex, enforces allowlist, and supports hint ladder + fresh problem reset', async () => {
    const { t, ids, querySpy, mutationSpy } = await seedApiFixture()

    // 1. explain_simpler grounded in verified T0 folder snapshot.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'Can you break down the chain rule more simply?',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Differentiate the outer layer while keeping the inner expression intact, then multiply by the inner derivative.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))

    const explainRes = await tutorHandler(authedEvent()) as Record<string, unknown>
    expect(explainRes.enabled).toBe(true)
    expect(explainRes.policyVersion).toBe(LEARN_M2_TUTOR_POLICY_VERSION)
    expect(explainRes.provenanceTier).toBe('T0')
    expect(explainRes.awardsMastery).toBe(false)
    // Strict allowlist check: zero provider IDs, model names, usage, or rubric leaks.
    expect(explainRes).not.toHaveProperty('model')
    expect(explainRes).not.toHaveProperty('usage')
    expect(JSON.stringify(explainRes)).not.toContain('gen_secret_provider_id_123')
    expect(JSON.stringify(explainRes)).not.toContain('qwen/qwen3-32b')
    expect(JSON.stringify(explainRes)).not.toContain(ids.canary)

    // Verify open-weight R3_socratic_tutor router was invoked with privacy controls and server-verified context only.
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)
    const callParams = mocks.generateCompletion.mock.calls[0]![0]
    expect(callParams.model).toBe('qwen/qwen3-32b')
    expect(callParams.providerOrder).toEqual(['DeepInfra'])
    expect(callParams.denyProviderDataCollection).toBe(true)
    expect(callParams.collectLogPayload).toBe(false)
    expect(callParams.redactUpstreamErrorBody).toBe(true)
    expect(callParams.messages[1]!.content).toContain('If y = f(g(x))')
    expect(callParams.messages[1]!.content).not.toContain(ids.canary)

    // 2. show_diagram validates safe Mermaid and downgrades ungrounded T0 claim to labelled T2 (awardsMastery: false).
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'show_diagram',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Think of peeling an onion from the outer layer to the inner core.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [],
      t2TeachingUse: 'analogy',
      mermaidSource: 'flowchart TD\n  A[Outer Function] --> B[Multiply by Inner Derivative]',
      mermaidDescription: 'Differentiate the outer function then multiply by the inner derivative.',
    }))
    const diagramRes = await tutorHandler(authedEvent()) as { provenanceTier: string, provenanceLabel: string, awardsMastery: boolean, turn: { mermaidSource: string } }
    expect(diagramRes.provenanceTier).toBe('T2')
    expect(diagramRes.provenanceLabel).toBe(T2_REQUIRED_LABEL)
    expect(diagramRes.awardsMastery).toBe(false)
    expect(diagramRes.turn.mermaidSource).toContain('flowchart TD')

    // 3. Skipping H1 -> requesting H3 directly fails with 409 BEFORE calling LLM!
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'progressive_hint',
      requestedHintTier: 'H3_partial_example',
    })
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(2)

    // 4. H1 progressive hint succeeds and contaminates current cycle.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'progressive_hint',
      requestedHintTier: 'H1_question',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Which part of sin(x^2) is the outer function and which part is inside it?',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))
    const h1Res = await tutorHandler(authedEvent()) as { state: { currentHintTier: number, assistedAttemptContaminated: boolean, freshProblemEligible: boolean } }
    expect(h1Res.state.currentHintTier).toBe(1)
    expect(h1Res.state.assistedAttemptContaminated).toBe(true)
    expect(h1Res.state.freshProblemEligible).toBe(true)

    // 5. fresh_independent_problem executes directly through Convex mutation without calling LLM, advancing cycle to 2 & resetting tier to 0.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'fresh_independent_problem',
    })
    const freshRes = await tutorHandler(authedEvent()) as { handoffToken: string, previousAttemptCycle: number, state: { attemptCycle: number, currentHintTier: number, assistedAttemptContaminated: boolean } }
    expect(freshRes.handoffToken).toMatch(/^srv_fresh_problem_/u)
    expect(freshRes.previousAttemptCycle).toBe(1)
    expect(freshRes.state.attemptCycle).toBe(2)
    expect(freshRes.state.currentHintTier).toBe(0)
    expect(freshRes.state.assistedAttemptContaminated).toBe(false)
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(3)
    expect(querySpy).toHaveBeenCalled()
    expect(mutationSpy).toHaveBeenCalled()

    const persistedTurns = await t.run(ctx => ctx.db.query('learnSessionTutorTurns').collect())
    expect(persistedTurns).toHaveLength(4)
  })

  test('fails closed on unsafe Mermaid, Learn #20 rubric echoes, locked assessments, withdrawn submission evidence, and AbortError timeouts', async () => {
    const { t, ids } = await seedApiFixture({ withWebSource: true })

    // 1. Unsafe Mermaid from LLM fails closed with 502 and writes zero rows.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'show_diagram',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Diagram',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      mermaidSource: 'flowchart TD\n  A[Node] --> B[Next]\n  click A "javascript:alert(1)"',
      mermaidDescription: 'Bad click diagram',
    }))
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 502 })

    // 2. Model echoing DB-stored private rubric criterion key in reply OR criterion description in revisionCheckpoints is blocked fail-closed (403) with zero persistence.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'revise_before_answer',
      learnerDraft: 'I multiplied outer by inner.',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: `Your draft matches outer_inner_secret_${ids.canary}.`,
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      revisionCheckpoints: ['Verify the inner derivative factor.'],
    }))
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 403 })

    // F1: Clean reply + stored private rubric criterion inside revisionCheckpoints MUST also reject with 403 and persist 0 rows.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'revise_before_answer',
      learnerDraft: 'I multiplied outer by inner.',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Your draft is heading in the right direction — check the steps below.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      revisionCheckpoints: [
        'Double-check the inner function derivative.',
        `Make sure your answer includes SECRET_DESC_${ids.canary}.`,
      ],
    }))
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 403 })

    // 3. Provider AbortError (`new DOMException('Aborted', 'AbortError')`) maps cleanly to 504 timeout.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
    })
    mocks.generateCompletion.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'))
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 504 })

    // 4. Withdrawn submission-linked evidence blocks tutor request with 409 BEFORE calling LLM.
    const submissionId = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      const baseResp = (await ctx.db.get(m.rows.learnResponses))!
      const { _id, _creationTime, ...rest } = baseResp
      const respId = await ctx.db.insert('learnResponses', {
        ...rest,
        learningVoidId: ids.learningVoidId,
        blueprintRevisionId: ids.blueprintRevisionId,
        objectiveId: ids.objectiveId,
        contextPins: {
          ...(rest.contextPins as Extract<typeof rest.contextPins, { kind: 'session' }>),
          studyPlanId: ids.studyPlanId,
          studyPlanRevisionId: ids.studyPlanRevisionId,
          studySessionId: ids.studySessionId,
          sessionContentId: ids.sessionContentId,
        },
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: OWNER.tokenIdentifier,
        submissionId: respId,
        learningVoidId: ids.learningVoidId,
        aggregate: { learningVoidId: ids.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: ids.webSnapshotId!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:m',
        },
        evidenceStatus: 'available',
        createdAt: BASE_TIME,
      })
      await withdrawObservedPublicAccess(ctx, {
        urls: [ids.webUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 1_000,
      })
      return respId
    })

    const callsBeforeWithdrawal = mocks.generateCompletion.mock.calls.length
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
      submissionId: String(submissionId),
    })
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(callsBeforeWithdrawal)

    // 5. Locked/held-out assessment returns 403 BEFORE calling LLM.
    const locked = await seedApiFixture({ lockedAssessment: true })
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(locked.ids.studySessionId),
      action: 'progressive_hint',
      requestedHintTier: 1,
    })
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(callsBeforeWithdrawal)

    // Zero tutor turns persisted across all rejected attempts.
    const turns = await t.run(ctx => ctx.db.query('learnSessionTutorTurns').collect())
    expect(turns).toHaveLength(0)
  })

  test('F2: canonical withdrawal suppresses derived lessonHighlights from reaching the provider prompt in POST /api/learn/tutor', async () => {
    const { t, ids } = await seedApiFixture({ withWebSource: true })

    // 1. Before withdrawal: derived lesson highlight is supplied to the provider prompt alongside the verified web source.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Start with the outer function, then multiply by the derivative of the inside.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))
    await tutorHandler(authedEvent())
    const beforeCall = mocks.generateCompletion.mock.calls[0]?.[0] as GenerateParams
    const beforeUserPayload = JSON.parse(String(beforeCall.messages[1]?.content ?? '{}')) as {
      lessonHighlights: string[]
      verifiedSources: Array<{ sourceSnapshotId: string }>
    }
    expect(beforeUserPayload.lessonHighlights).toContain(ids.lessonHighlightText)
    expect(beforeUserPayload.verifiedSources.map(s => s.sourceSnapshotId)).toContain(String(ids.webSnapshotId))

    // 2. Canonically withdraw the backing web source (NO withdrawn submission links).
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [ids.webUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 2_000,
      })
    })

    // 3. After canonical withdrawal: provider prompt receives empty lessonHighlights and zero withdrawn web text.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Using your own folder notes, differentiate outer then inner.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))
    await tutorHandler(authedEvent())
    const afterCall = mocks.generateCompletion.mock.calls[1]?.[0] as GenerateParams
    const afterUserPayload = JSON.parse(String(afterCall.messages[1]?.content ?? '{}')) as {
      lessonHighlights: string[]
      verifiedSources: Array<{ sourceSnapshotId: string }>
    }
    expect(afterUserPayload.lessonHighlights).toEqual([])
    expect(afterUserPayload.verifiedSources.map(s => s.sourceSnapshotId)).not.toContain(String(ids.webSnapshotId))
    expect(JSON.stringify(afterCall.messages)).not.toContain(ids.lessonHighlightText)
  })

  test('Stage B P1: POST /api/learn/tutor rejects CJK and symbol-only held-out prompts across response, diagram, and checkpoints with 403 and zero persistence', async () => {
    const { t, ids } = await seedApiFixture()
    await t.run(async (ctx) => {
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: ids.sessionContentId,
        order: 9,
        kind: 'independent_application',
        content: '计算37×19',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: OWNER.tokenIdentifier,
        sessionContentId: ids.sessionContentId,
        order: 10,
        kind: 'assessment_prompt',
        content: '▲ ● ▲ ● ?',
      })
    })

    const payloads = [
      { body: { studySessionId: String(ids.studySessionId), action: 'explain_simpler' }, completion: { reply: '我们来计算37×19。' } },
      { body: { studySessionId: String(ids.studySessionId), action: 'revise_before_answer', learnerDraft: 'Step 1' }, completion: { reply: 'Check your steps.', revisionCheckpoints: ['我们来计算37×19。'] } },
      { body: { studySessionId: String(ids.studySessionId), action: 'explain_simpler' }, completion: { reply: 'Next shape: ▲ ● ▲ ● ?' } },
      { body: { studySessionId: String(ids.studySessionId), action: 'show_diagram' }, completion: { reply: 'Clean.', mermaidSource: 'flowchart TD\n  A[Start] --> B[End]', mermaidDescription: 'Next shape: ▲ ● ▲ ● ?' } },
    ]

    for (const item of payloads) {
      mocks.readBody.mockResolvedValueOnce(item.body)
      mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
        ...item.completion,
        provenanceTier: 'T0',
        citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      }))
      await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 403 })
    }

    const turns = await t.run(ctx => ctx.db.query('learnSessionTutorTurns').collect())
    expect(turns).toHaveLength(0)
  })

  test('M3 BYOK tutor integration: routes through encrypted BYOK vault when active, persists turn with #20 isolation, and falls back to open-weight after instant revoke', async () => {
    m3ByokFlags.enabled = true
    const convexSiteUrl = 'https://convex.tutor-byok.invalid'
    const bridgeSecret = ['tutor', 'e2e', 'byok', 'bridge', '0'.repeat(16)].join('_')
    const masterKeyBytes = Uint8Array.from({ length: 32 }, (_, idx) => (91 + idx * 5) & 0xff)
    const masterKeyHex = Array.from(masterKeyBytes, b => b.toString(16).padStart(2, '0')).join('')
    const syntheticByokKey = ['tutor', 'e2e', 'or', 'z'.repeat(20), '5C3E'].join('-')

    vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', bridgeSecret)
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', masterKeyHex)
    vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY_VERSION', '1')
    vi.stubGlobal('useRuntimeConfig', () => ({
      convexSiteUrl,
      public: { convex: { url: convexSiteUrl } },
    }))

    const { t, owner, ids } = await seedApiFixture()
    const userRow = await t.run(ctx =>
      ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
    )
    const keyId = generateByokKeyId('direct_api_key')
    const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: masterKeyBytes } })
    const encrypted = await encryptByokSecret(
      syntheticByokKey,
      {
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        canonicalOwner: String(userRow!._id),
        provider: 'openrouter',
        keyId,
      },
      keyring,
    )

    await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
      userId: userRow!._id,
      keyId,
      provider: 'openrouter',
      connectionSource: 'direct_api_key',
      envelopeVersion: encrypted.envelopeVersion,
      keyVersion: formatByokKeyVersion(encrypted.keyVersion),
      ciphertext: encrypted.ciphertext,
      nonce: encrypted.nonce,
      aadDigest: encrypted.aadDigest,
      maskedSuffix: formatMaskedCredentialSuffix(syntheticByokKey),
      activateLane: true,
      strictZeroDataRetention: false,
      fallbackToOpenWeight: true,
    })

    const byokUpstreamCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin === convexSiteUrl && url.pathname === M3_BYOK_BRIDGE_PATH) {
        return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
      }
      if (url.toString() === BYOK_OPENROUTER_CHAT_COMPLETIONS_URL) {
        byokUpstreamCalls.push({
          url: url.toString(),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        })
        return Response.json({
          id: 'or_byok_gen_999',
          model: 'anthropic/claude-sonnet-5.5',
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'BYOK grounded chain rule explanation: differentiate outer then multiply by inner.',
                provenanceTier: 'T0',
                t2TeachingUse: null,
                citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
                mermaidSource: null,
                mermaidDescription: null,
                revisionCheckpoints: null,
              }),
            },
            finish_reason: 'stop',
          }],
        })
      }
      throw new Error(`Unexpected fetch to ${url.toString()}`)
    })

    // 1. First tutor turn routes through BYOK (ZERO open-weight generateCompletion calls)
    //    and carries canonical M2_TUTOR_RESPONSE_JSON_SCHEMA in response_format + system prompt.
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'Walk me through the chain rule.',
    })
    const byokRes = await tutorHandler(authedEvent()) as Record<string, unknown>
    expect(byokRes.enabled).toBe(true)
    expect(byokRes.provenanceTier).toBe('T0')
    expect(byokRes.awardsMastery).toBe(false)
    expect(byokUpstreamCalls).toHaveLength(1)
    expect(byokUpstreamCalls[0]!.body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: M2_TUTOR_RESPONSE_JSON_SCHEMA.name,
        strict: true,
        schema: M2_TUTOR_RESPONSE_JSON_SCHEMA.schema,
      },
    })
    const byokSentMessages = byokUpstreamCalls[0]!.body.messages as Array<{ role: string; content: string }>
    expect(byokSentMessages[0]!.role).toBe('system')
    expect(byokSentMessages[0]!.content).toContain(JSON.stringify(M2_TUTOR_RESPONSE_JSON_SCHEMA.schema))
    expect(mocks.generateCompletion).not.toHaveBeenCalled()
    expect(JSON.stringify(byokRes)).not.toContain(syntheticByokKey)
    expect(JSON.stringify(byokRes)).not.toContain('or_byok_gen_999')
    expect(JSON.stringify(byokRes)).not.toContain(ids.canary)

    // 2. Instant revocation resets lane -> next tutor turn falls back seamlessly to open-weight R3_socratic_tutor!
    await owner.mutation(api.learnM3Byok.revokeByokCredential, { keyId })
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'go_deeper',
    })
    mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
      reply: 'Open-weight fallback explanation after BYOK key revocation.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))
    const fallbackRes = await tutorHandler(authedEvent()) as Record<string, unknown>
    expect(fallbackRes.enabled).toBe(true)
    expect(byokUpstreamCalls).toHaveLength(1)
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)
  })

  test('M3 BYOK tutor fail-closed: returns 503 with zero open-weight generateCompletion calls when getByokVaultSummary rejects', async () => {
    m3ByokFlags.enabled = true
    const { owner, ids } = await seedApiFixture()

    mocks.client = {
      query: vi.fn(async (ref: unknown, args: unknown) => {
        if (getFunctionName(ref as never) === 'learnM3Byok:getByokVaultSummary') {
          throw new Error('Transient Convex BYOK vault summary outage')
        }
        return await owner.query(ref as never, args as never)
      }),
      mutation: vi.fn((ref: unknown, args: unknown) => owner.mutation(ref as never, args as never)),
    }

    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'Explain the chain rule.',
    })

    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
      statusCode: 503,
      message: 'BYOK routing preferences are temporarily unavailable. Please retry shortly.',
    })
    expect(mocks.generateCompletion).not.toHaveBeenCalled()
  })

  test('M3 billing hosted tutor quota: blocks Free at 25 turns/day with 429 before generateCompletion, unlocks on Harness Pro (150), honors BYOK zero-hosted-quota, and enforces immediate revocation', async () => {
    m3BillingFlags.enabled = true
    m3ByokFlags.enabled = true
    const originalFetch = globalThis.fetch
    const prevUseRuntimeConfig = (globalThis as Record<string, unknown>).useRuntimeConfig
    const utcDayKey = new Date(BASE_TIME).toISOString().slice(0, 10)

    try {
      const { t, owner, ids } = await seedApiFixture()
      const ownerDoc = await t.run(async ctx =>
        await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
      )
      const ownerUserId = ownerDoc!._id

      // Seed 25 authoritative hosted tutor reservation consumptions today (hitting Free Explorer daily cap)
      await t.run(async (ctx) => {
        for (let i = 0; i < 25; i++) {
          await ctx.db.insert('learnM3BillingHostedTutorReservations', {
            userId: ownerUserId,
            utcDayKey,
            reservationKey: `seeded-free-turn-${i + 1}`,
            status: 'consumed',
            outcomeReason: 'recorded',
            createdAt: BASE_TIME - 60_000 + i * 1_000,
            updatedAt: BASE_TIME - 60_000 + i * 1_000,
            finalizedAt: BASE_TIME - 60_000 + i * 1_000,
          })
        }
      })

      mocks.client = {
        query: vi.fn((ref: unknown, args: unknown) => owner.query(ref as never, args as never)),
        mutation: vi.fn((ref: unknown, args: unknown) => owner.mutation(ref as never, args as never)),
      }

      // 1. Free learner at 25/25 gets 429 BEFORE generateCompletion is invoked
      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Can you simplify?',
      })
      await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
        statusCode: 429,
        message: expect.stringMatching(/Daily hosted tutor turn limit reached/i),
      })
      expect(mocks.generateCompletion).not.toHaveBeenCalled()

      // 2. Upgrade learner to active Harness Pro (150 hosted turns/day) -> hosted tutor turn succeeds!
      await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
        userId: ownerUserId,
        provider: 'stripe',
        providerCustomerId: 'cus_tutor_api_b2_001',
      })
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'f'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_tutor_api_pro_active',
          eventType: 'subscription.created',
          occurredAt: BASE_TIME,
          customerRef: 'cus_tutor_api_b2_001',
          subscriptionRef: 'sub_tutor_api_b2_001',
          checkoutSessionRef: null,
          chargeRef: null,
          paymentIntentRef: null,
          ownerUserRef: String(ownerUserId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'active',
          currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
          cancelAtPeriodEnd: false,
          revokedImmediately: false,
          refundScope: 'none',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: null,
        },
      })

      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Explain chain rule now that I am on Harness Pro.',
      })
      mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
        reply: 'Harness Pro hosted tutor explanation.',
        provenanceTier: 'T0',
        citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      }))
      const proRes = await tutorHandler(authedEvent()) as Record<string, unknown>
      expect(proRes.enabled).toBe(true)
      expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)

      // 3. Seed 124 more hosted reservations (reaching 150/150 Harness Pro cap) + configure active BYOK key:
      //    BYOK lane bypasses hosted tutor quota at $0 Budds LLM cost!
      await t.run(async (ctx) => {
        for (let i = 0; i < 124; i++) {
          await ctx.db.insert('learnM3BillingHostedTutorReservations', {
            userId: ownerUserId,
            utcDayKey,
            reservationKey: `seeded-pro-turn-${i + 1}`,
            status: 'consumed',
            outcomeReason: 'recorded',
            createdAt: BASE_TIME - 30_000 + i * 100,
            updatedAt: BASE_TIME - 30_000 + i * 100,
            finalizedAt: BASE_TIME - 30_000 + i * 100,
          })
        }
      })

      const convexSiteUrl = 'https://convex.tutor-b2-quota.invalid'
      const masterKeyBytes = Uint8Array.from({ length: 32 }, (_, idx) => (55 + idx * 3) & 0xff)
      const masterKeyHex = Array.from(masterKeyBytes, b => b.toString(16).padStart(2, '0')).join('')
      const bridgeSecret = ['tutor', 'b2', 'byok', 'bridge', '0'.repeat(16)].join('_')
      vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', bridgeSecret)
      vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', masterKeyHex)
      vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY_VERSION', '1')
      vi.stubGlobal('useRuntimeConfig', () => ({
        convexSiteUrl,
        public: { convex: { url: convexSiteUrl } },
      }))

      const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: masterKeyBytes } })
      const keyId = generateByokKeyId('direct_api_key')
      const syntheticByokKey = ['tutor', 'b2', 'or', 'q'.repeat(20), '9A1F'].join('-')
      const sealed = await encryptByokSecret(
        syntheticByokKey,
        {
          purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
          canonicalOwner: String(ownerUserId),
          provider: 'openrouter',
          keyId,
        },
        keyring,
      )
      await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
        userId: ownerUserId,
        keyId,
        provider: 'openrouter',
        connectionSource: 'direct_api_key',
        envelopeVersion: sealed.envelopeVersion,
        keyVersion: formatByokKeyVersion(sealed.keyVersion),
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
        aadDigest: sealed.aadDigest,
        maskedSuffix: formatMaskedCredentialSuffix(syntheticByokKey),
        activateLane: true,
        strictZeroDataRetention: false,
        fallbackToOpenWeight: true,
      })

      let byokCalls = 0
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url === `${convexSiteUrl}${M3_BYOK_BRIDGE_PATH}`) {
          return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
        }
        if (url === BYOK_OPENROUTER_CHAT_COMPLETIONS_URL) {
          byokCalls += 1
          return Response.json({
            id: 'or_byok_b2_quota_001',
            model: 'anthropic/claude-sonnet-5.5',
            choices: [{
              message: {
                content: JSON.stringify({
                  reply: 'BYOK zero-hosted-quota explanation.',
                  provenanceTier: 'T0',
                  t2TeachingUse: null,
                  citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
                }),
              },
            }],
            usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
          })
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      }) as typeof fetch

      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'BYOK turn beyond 150 hosted cap.',
      })
      const byokRes = await tutorHandler(authedEvent()) as Record<string, unknown>
      expect(byokRes.enabled).toBe(true)
      expect(byokCalls).toBe(1)
      expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)

      // 4. Immediate refund revocation -> BYOK lane denied (`entitlement_required`), falls back to hosted Free 25 cap -> 429!
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'e'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_tutor_api_pro_refunded',
          eventType: 'charge.refunded',
          occurredAt: BASE_TIME + 5_000,
          customerRef: 'cus_tutor_api_b2_001',
          subscriptionRef: 'sub_tutor_api_b2_001',
          checkoutSessionRef: null,
          chargeRef: 'ch_tutor_api_refund',
          paymentIntentRef: null,
          ownerUserRef: String(ownerUserId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'refunded',
          currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
          cancelAtPeriodEnd: false,
          revokedImmediately: true,
          refundScope: 'full',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: 1000,
        },
      })

      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Turn after revocation must fail closed.',
      })
      await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
        statusCode: 429,
        message: expect.stringMatching(/Daily hosted tutor turn limit reached/i),
      })
      expect(byokCalls).toBe(1)
      expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)
    }
    finally {
      m3BillingFlags.enabled = false
      m3ByokFlags.enabled = false
      globalThis.fetch = originalFetch
      if (prevUseRuntimeConfig === undefined) {
        delete (globalThis as Record<string, unknown>).useRuntimeConfig
      }
      else {
        (globalThis as Record<string, unknown>).useRuntimeConfig = prevUseRuntimeConfig
      }
      vi.unstubAllEnvs()
    }
  })

  test('P1 #1 atomic pre-dispatch hosted reservation: blocks concurrent 24/25 race, consumes rejected post-spend output, releases not_dispatched, and fails closed on disabled/absent reservation', async () => {
    m3BillingFlags.enabled = true
    const utcDayKey = new Date(BASE_TIME).toISOString().slice(0, 10)
    const { t, owner, ids } = await seedApiFixture()
    const ownerDoc = await t.run(async ctx =>
      await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
    )
    const ownerUserId = ownerDoc!._id

    // Seed 24/25 consumed hosted turns for Free Explorer (exactly 1 remaining slot)
    await t.run(async (ctx) => {
      for (let i = 0; i < 24; i++) {
        await ctx.db.insert('learnM3BillingHostedTutorReservations', {
          userId: ownerUserId,
          utcDayKey,
          reservationKey: `p1-1-seed-${i + 1}`,
          status: 'consumed',
          outcomeReason: 'recorded',
          createdAt: BASE_TIME - 60_000 + i * 1_000,
          updatedAt: BASE_TIME - 60_000 + i * 1_000,
          finalizedAt: BASE_TIME - 60_000 + i * 1_000,
        })
      }
    })

    // 1. Pre-provider not_dispatched error releases reservation -> 503 AND remaining stays 1/25!
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'First try hits pre-dispatch failure.',
    })
    mocks.generateCompletion.mockRejectedValueOnce(Object.assign(new Error('Missing gateway config'), {
      aiGatewayFailureKind: 'not_dispatched',
    }))
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
      statusCode: 503,
      message: 'Tutor model service unavailable',
    })
    const quotaAfterRelease = await owner.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})
    expect(quotaAfterRelease).toMatchObject({
      enabled: true,
      allowed: true,
      turnsUsedToday: 24,
      remainingTurns: 1,
    })

    // 2. Concurrent requests at 24/25 -> strictly ONE dispatches generateCompletion, ONE gets 429!
    mocks.readBody
      .mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Concurrent caller A',
      })
      .mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Concurrent caller B',
      })
    mocks.generateCompletion.mockImplementation(async () => makeModelCompletion({
      reply: 'Atomic reservation winner.',
      provenanceTier: 'T0',
      citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
    }))

    const [raceA, raceB] = await Promise.allSettled([
      tutorHandler(authedEvent()),
      tutorHandler(authedEvent()),
    ])
    const fulfilled = [raceA, raceB].filter(r => r.status === 'fulfilled')
    const rejected = [raceA, raceB].filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]!.reason).toMatchObject({
      statusCode: 429,
      message: expect.stringMatching(/Daily hosted tutor turn limit reached/i),
    })
    // 1 not_dispatched call + 1 winning concurrent call = 2 total generateCompletion calls (never 3!)
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(2)

    // 3. Post-spend rejected completion (invalid JSON / #20 violation) STILL consumes quota!
    const { t: t2, owner: owner2, ids: ids2 } = await seedApiFixture()
    const owner2Doc = await t2.run(async ctx =>
      await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
    )
    await t2.run(async (ctx) => {
      for (let i = 0; i < 24; i++) {
        await ctx.db.insert('learnM3BillingHostedTutorReservations', {
          userId: owner2Doc!._id,
          utcDayKey,
          reservationKey: `p1-1-postspend-${i + 1}`,
          status: 'consumed',
          outcomeReason: 'recorded',
          createdAt: BASE_TIME - 60_000 + i * 1_000,
          updatedAt: BASE_TIME - 60_000 + i * 1_000,
          finalizedAt: BASE_TIME - 60_000 + i * 1_000,
        })
      }
    })
    mocks.generateCompletion.mockReset()
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids2.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'Triggers invalid model JSON after provider spend.',
    })
    mocks.generateCompletion.mockResolvedValueOnce({
      ...makeModelCompletion({}),
      choices: [{ index: 0, message: { role: 'assistant', content: 'NOT VALID JSON {{{' }, finish_reason: 'stop' }],
    })
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
      statusCode: 502,
      message: 'Tutor model returned invalid JSON',
    })
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)

    const quotaAfterRejected = await owner2.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})
    expect(quotaAfterRejected).toMatchObject({
      enabled: true,
      allowed: false,
      turnsUsedToday: 25,
      remainingTurns: 0,
    })
    // Immediate retry must be blocked 429 BEFORE generateCompletion!
    mocks.readBody.mockResolvedValueOnce({
      studySessionId: String(ids2.studySessionId),
      action: 'explain_simpler',
      learnerMessage: 'Retry after post-spend rejection must be blocked.',
    })
    await expect(tutorHandler(authedEvent())).rejects.toMatchObject({ statusCode: 429 })
    expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)

    // 4. Disabled or absent reservation response fails closed with 503 and ZERO generateCompletion calls!
    mocks.generateCompletion.mockReset()
    for (const badResponse of [{ enabled: false, reason: 'm3_billing_disabled' }, null]) {
      mocks.client = {
        query: vi.fn((ref: unknown, args: unknown) => owner2.query(ref as never, args as never)),
        mutation: vi.fn(async (ref: unknown, args: unknown) => {
          if (getFunctionName(ref as never) === 'learnM3Billing:reserveHostedTutorTurn') {
            return badResponse
          }
          return await owner2.mutation(ref as never, args as never)
        }),
      }
      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids2.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Must fail closed when reservation returns disabled or absent.',
      })
      await expect(tutorHandler(authedEvent())).rejects.toMatchObject({
        statusCode: 503,
        message: 'Hosted tutor quota service is unavailable. Please retry shortly.',
      })
    }
    expect(mocks.generateCompletion).not.toHaveBeenCalled()
  })

  test('P2 #4 hosted quota isolation: BYOK turns and external MCP progressive_hint turns do NOT decrement hosted allowance, including switching back to hosted', async () => {
    m3BillingFlags.enabled = true
    m3ByokFlags.enabled = true
    m3McpFlags.enabled = true
    const originalFetch = globalThis.fetch
    const prevUseRuntimeConfig = (globalThis as Record<string, unknown>).useRuntimeConfig

    try {
      const { t, owner, ids } = await seedApiFixture()
      const ownerDoc = await t.run(async ctx =>
        await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique(),
      )
      const ownerUserId = ownerDoc!._id

      // Activate Harness Pro so BYOK lane is authorized
      await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
        userId: ownerUserId,
        provider: 'stripe',
        providerCustomerId: 'cus_p2_4_isolation',
      })
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: '9'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_p2_4_pro_active',
          eventType: 'subscription.created',
          occurredAt: BASE_TIME,
          customerRef: 'cus_p2_4_isolation',
          subscriptionRef: 'sub_p2_4_isolation',
          checkoutSessionRef: null,
          chargeRef: null,
          paymentIntentRef: null,
          ownerUserRef: String(ownerUserId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'active',
          currentPeriodEndAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
          cancelAtPeriodEnd: false,
          revokedImmediately: false,
          refundScope: 'none',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: null,
        },
      })

      // 1. Record external MCP progressive_hint turns (H1 and H2) directly via internalRecordHint
      for (const [idx, hintTierCode] of (['H1_question', 'H2_strategy'] as const).entries()) {
        const mcpRes = await t.mutation(internal.learnM3McpTools.internalRecordHint, {
          ownerUserId,
          grantId: 'grant_p2_4',
          lane: 'remote_mcp',
          input: {
            idempotencyKey: `mcp-p2-4-hint-${idx + 1}`,
            studySessionId: encodeM3ExternalId(String(ids.studySessionId)),
            expectedSessionRevision: idx + 1,
            hintTierCode,
            stepKey: 'step-1',
          },
        })
        expect(mcpRes).toMatchObject({ ok: true })
      }

      // 2. Configure active BYOK credential and execute 2 BYOK tutor turns via POST /api/learn/tutor
      const convexSiteUrl = 'https://convex.p2-4-byok.invalid'
      const masterKeyBytes = Uint8Array.from({ length: 32 }, (_, idx) => (77 + idx * 5) & 0xff)
      const masterKeyHex = Array.from(masterKeyBytes, b => b.toString(16).padStart(2, '0')).join('')
      const bridgeSecret = ['p2', '4', 'byok', 'bridge', '0'.repeat(16)].join('_')
      vi.stubEnv('BUDDS_M3_BYOK_BRIDGE_SECRET', bridgeSecret)
      vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY', masterKeyHex)
      vi.stubEnv('BYOK_KEY_ENCRYPTION_KEY_VERSION', '1')
      vi.stubGlobal('useRuntimeConfig', () => ({
        convexSiteUrl,
        public: { convex: { url: convexSiteUrl } },
      }))

      const keyring = createByokKeyring({ currentKeyVersion: 1, keys: { 1: masterKeyBytes } })
      const keyId = generateByokKeyId('direct_api_key')
      const syntheticByokKey = ['p2', '4', 'or', 'z'.repeat(20), '8C3D'].join('-')
      const sealed = await encryptByokSecret(
        syntheticByokKey,
        {
          purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
          canonicalOwner: String(ownerUserId),
          provider: 'openrouter',
          keyId,
        },
        keyring,
      )
      await t.mutation(internal.learnM3Byok.internalUpsertEncryptedByokCredential, {
        userId: ownerUserId,
        keyId,
        provider: 'openrouter',
        connectionSource: 'direct_api_key',
        envelopeVersion: sealed.envelopeVersion,
        keyVersion: formatByokKeyVersion(sealed.keyVersion),
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
        aadDigest: sealed.aadDigest,
        maskedSuffix: formatMaskedCredentialSuffix(syntheticByokKey),
        activateLane: true,
        strictZeroDataRetention: false,
        fallbackToOpenWeight: true,
      })

      let byokCalls = 0
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url === `${convexSiteUrl}${M3_BYOK_BRIDGE_PATH}`) {
          return await t.fetch(M3_BYOK_BRIDGE_PATH, init)
        }
        if (url === BYOK_OPENROUTER_CHAT_COMPLETIONS_URL) {
          byokCalls += 1
          return Response.json({
            id: `or_byok_p2_4_${byokCalls}`,
            model: 'anthropic/claude-sonnet-5.5',
            choices: [{
              message: {
                content: JSON.stringify({
                  reply: `BYOK isolated turn #${byokCalls}.`,
                  provenanceTier: 'T0',
                  t2TeachingUse: null,
                  citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
                }),
              },
            }],
            usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 },
          })
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      }) as typeof fetch

      for (let i = 0; i < 2; i++) {
        mocks.readBody.mockResolvedValueOnce({
          studySessionId: String(ids.studySessionId),
          action: 'explain_simpler',
          learnerMessage: `BYOK question ${i + 1}`,
        })
        const res = await tutorHandler(authedEvent()) as Record<string, unknown>
        expect(res.enabled).toBe(true)
      }
      expect(byokCalls).toBe(2)
      expect(mocks.generateCompletion).not.toHaveBeenCalled()

      // 3. Hosted quota MUST remain 0/150 despite 2 MCP turns + 2 BYOK turns in learnSessionTutorTurns!
      const quotaBeforeHosted = await owner.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})
      expect(quotaBeforeHosted).toMatchObject({
        enabled: true,
        effectiveTier: 'harness_pro',
        allowed: true,
        turnsUsedToday: 0,
        dailyLimit: 150,
        remainingTurns: 150,
      })

      // 4. Revoke BYOK key -> switch back to hosted generation -> succeeds cleanly and consumes strictly 1 hosted turn!
      await owner.mutation(api.learnM3Byok.revokeByokCredential, { keyId })
      mocks.readBody.mockResolvedValueOnce({
        studySessionId: String(ids.studySessionId),
        action: 'explain_simpler',
        learnerMessage: 'Back on hosted lane after BYOK.',
      })
      mocks.generateCompletion.mockResolvedValueOnce(makeModelCompletion({
        reply: 'Hosted turn after BYOK revocation.',
        provenanceTier: 'T0',
        citedSourceSnapshotIds: [String(ids.folderSnapshotId)],
      }))
      const hostedRes = await tutorHandler(authedEvent()) as Record<string, unknown>
      expect(hostedRes.enabled).toBe(true)
      expect(mocks.generateCompletion).toHaveBeenCalledTimes(1)

      const quotaAfterHosted = await owner.query(api.learnM3Billing.getHostedTutorQuotaStatus, {})
      expect(quotaAfterHosted).toMatchObject({
        enabled: true,
        turnsUsedToday: 1,
        remainingTurns: 149,
      })
    }
    finally {
      m3BillingFlags.enabled = false
      m3ByokFlags.enabled = false
      m3McpFlags.enabled = false
      globalThis.fetch = originalFetch
      if (prevUseRuntimeConfig === undefined) {
        delete (globalThis as Record<string, unknown>).useRuntimeConfig
      }
      else {
        (globalThis as Record<string, unknown>).useRuntimeConfig = prevUseRuntimeConfig
      }
      vi.unstubAllEnvs()
    }
  })
})
