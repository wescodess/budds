// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  handleM3McpBridgeHttpRequest,
  scorePreparedM3AttemptWithCertifiedScorer,
  type M3AuthoritativeCriterionEvaluation,
} from './lib/learnM3McpBridge'
import type { ActionCtx } from './_generated/server'
import {
  encodeM3ExternalId,
  M3_MCP_TOOL_BOUNDED_LIMITS,
} from './learnM3McpTools'
import { sourceRepresentationRightsKey, sourceRightsKey } from './lib/learnPhaseGSourceAuthority'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2SessionStates'
import {
  advanceReviewClock,
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_DEFAULT_WEIGHTS_DIGEST,
  FSRS7_GRADES,
  initializeReviewClock,
} from './lib/fsrs'
import { buildConceptCapabilityTargetKey, toFsrs7ClockState } from './lib/learnReviewClock'
import { localDateAtInstant } from '../shared/learn-m2-timetable'
import { LEARN_CONCEPT_MAPPING_POLICY_VERSION } from '../shared/learn-concept-identity'
import { measuredModules, observeParityCase } from '../tests/fixtures/c4-off-parity/registration-parity'
import {
  CONFORMANCE_BASE_NOW_MS,
  CONFORMANCE_CANARIES,
  CONFORMANCE_FIXTURE_IDS,
  CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
  runFourLaneHarnessConformanceSuite,
  type BuddsHarnessLaneAdapter,
  type BuddsHarnessToolInvocationResult,
  type FourLaneConformanceAdapters,
} from '../tests/fixtures/learn-m3-harness-conformance'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../shared/learn-m2-capabilities'
import { LEARN_M3_HARNESS_COLLECTIONS } from '../shared/learn-m3-capabilities'
import { MAX_PORTFOLIO_SUBJECTS } from '../shared/learn-m3-billing'
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  M3_HARNESS_LIMITS,
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_SEALED_TODAY_DEEP_LINK_BASE,
  M3_HARNESS_T2_REQUIRED_LABEL,
  isValidBuddsSealedDeepLinkUrl,
  validateHarnessMcpToolInput,
  validateHarnessMcpToolOutput,
  type BuddsHarnessLane,
  type BuddsHarnessMcpError,
  type BuddsHarnessMcpToolInputMap,
  type BuddsHarnessMcpToolName,
  type BuddsHarnessMcpToolOutputMap,
} from '../shared/learn-m3-harness-mcp'
import {
  computeKeyedPurposeDigest,
  computePkceS256Challenge,
  M3_OAUTH_BRIDGE_PATH,
  M3_OAUTH_BRIDGE_SIGNATURE_HEADER,
  M3_OAUTH_BRIDGE_TIMESTAMP_HEADER,
  M3_OAUTH_CANONICAL_ISSUER,
  M3_OAUTH_CANONICAL_RESOURCE,
  M3_OAUTH_DIGEST_PURPOSES,
  signInternalBridgeRequest,
  type M3InternalBridgePayload,
} from '../shared/learn-m3-oauth-mcp'
import { LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import {
  LEARN_REVIEW_CLOCK_ALGORITHM,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_LIBRARY_PIN,
} from '../shared/learn-review-clock'
import {
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_V2_ASSESSMENT_V2_VERSION, LEARN_V2_ASSESSMENT_VERSION } from '../shared/learn-v2-blueprint'
import { LEARN_V2_MASTERY_THRESHOLD } from '../shared/learn-v2-mastery'

const m3Flags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: true,
  byokVault: false,
  billingEnabled: false,
  dailyLoopEnabled: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() { return m3Flags.dailyLoopEnabled },
    get LEARN_M2_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_CAPABILITIES,
        dailyLoop: m3Flags.dailyLoopEnabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        dailyLoop: m3Flags.dailyLoopEnabled,
      }
    },
    isLearnM2DailyLoopEnabled: () => m3Flags.dailyLoopEnabled,
  }
})

vi.mock('../shared/learn-m3-billing-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-billing-capabilities')>()
  return {
    ...actual,
    get HAS_M3_BILLING_CAPABILITIES() { return m3Flags.billingEnabled },
    get LEARN_M3_BILLING_CAPABILITIES() {
      return {
        billingVault: m3Flags.billingEnabled,
        stripeCheckout: m3Flags.billingEnabled,
        stripeWebhooks: m3Flags.billingEnabled,
      }
    },
    isLearnM3BillingEnabled: () => m3Flags.billingEnabled,
    isLearnM3StripeCheckoutEnabled: () => m3Flags.billingEnabled,
    isLearnM3StripeWebhooksEnabled: () => m3Flags.billingEnabled,
  }
})

vi.mock('../shared/learn-m3-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m3-capabilities')>()
  return {
    ...actual,
    get HAS_M3_HARNESS_CAPABILITIES() {
      return m3Flags.hasAny
    },
    get LEARN_M3_HARNESS_CAPABILITIES() {
      return {
        harnessPreferences: m3Flags.harnessPreferences,
        remoteMcp: m3Flags.remoteMcp,
        byokVault: m3Flags.byokVault,
      }
    },
    isLearnM3HarnessEnabled: () => m3Flags.hasAny && m3Flags.harnessPreferences,
    isLearnM3RemoteMcpEnabled: () => m3Flags.hasAny && m3Flags.remoteMcp,
    isLearnM3ByokVaultEnabled: () => m3Flags.hasAny && m3Flags.byokVault,
  }
})

const rawModules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const modules = measuredModules(rawModules)

const BASE_TIME = CONFORMANCE_BASE_NOW_MS
const TEST_HMAC_KEY = 'local-test-m3-tools-hmac-key-0000'
const TEST_BRIDGE_SECRET = 'local-test-m3-tools-bridge-secret-0000'
const TEST_PKCE_VERIFIER = 'tools-verifier-alpha-00000000000000000000000000'

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|m3_tools_owner_a',
  name: 'Alice Harness',
  email: 'alice.harness@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|m3_tools_owner_b',
  name: 'Bob Harness',
  email: 'bob.harness@example.com',
}

async function seedOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: { entitled?: boolean } = {},
): Promise<Id<'users'>> {
  const entitled = options.entitled ?? true
  return await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      })
      return existing._id
    }
    return await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: identity.email,
      ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
    })
  })
}

async function issueAccessTokenDigest(
  t: TestConvex<typeof schema>,
  identity: typeof USER_A,
  profile: 'claude' | 'chatgpt' | 'budds_bridge' = 'claude',
  scopes: string[] = ['budds.learn.read', 'budds.learn.write'],
): Promise<{
  readonly tokenDigest: string
  readonly refreshToken: string
  readonly grantId: string
  readonly clientId: string
  readonly lane: 'remote_mcp' | 'budds_bridge'
}> {
  const redirectUris = profile === 'claude'
    ? ['https://claude.ai/api/mcp/auth_callback']
    : profile === 'chatgpt'
      ? ['https://chatgpt.com/connector_platform_oauth_redirect']
      : ['http://127.0.0.1:43211/callback']
  const reg = await t.mutation(internal.learnM3OAuth.internalRegisterOAuthClient, {
    profile,
    displayName: `Test ${profile}`,
    redirectUris,
    allowedScopes: scopes,
  })
  if (!reg.ok) throw new Error(`Client registration failed: ${reg.error}`)
  const challenge = await computePkceS256Challenge(TEST_PKCE_VERIFIER)
  const state = `state-${profile}-${Math.random().toString(36).slice(2)}-${Date.now()}`
  const auth = await t.withIdentity(identity).mutation(api.learnM3OAuth.createHarnessOAuthAuthorization, {
    responseType: 'code',
    clientId: reg.clientId,
    redirectUri: redirectUris[0]!,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    issuer: M3_OAUTH_CANONICAL_ISSUER,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    state,
    requestedScopes: scopes,
    sessionBinding: 'tools-session-binding-0001',
  })
  if (!auth.enabled) throw new Error('Expected enabled auth')
  const codeDigest = await computeKeyedPurposeDigest(TEST_HMAC_KEY, M3_OAUTH_DIGEST_PURPOSES.authCode, auth.authorizationCode)
  const exchanged = await t.mutation(internal.learnM3OAuth.internalExchangeAuthorizationCode, {
    codeDigest,
    codeVerifier: TEST_PKCE_VERIFIER,
    clientId: reg.clientId,
    redirectUri: redirectUris[0]!,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    issuer: M3_OAUTH_CANONICAL_ISSUER,
  })
  if (!exchanged.ok) throw new Error(`Token exchange failed: ${exchanged.error}`)
  const tokenDigest = await computeKeyedPurposeDigest(
    TEST_HMAC_KEY,
    M3_OAUTH_DIGEST_PURPOSES.accessToken,
    exchanged.accessToken,
  )
  return {
    tokenDigest,
    refreshToken: exchanged.refreshToken,
    grantId: exchanged.grantId,
    clientId: reg.clientId,
    lane: profile === 'budds_bridge' ? 'budds_bridge' : 'remote_mcp',
  }
}

async function refreshAccessTokenDigest(
  t: TestConvex<typeof schema>,
  grant: { readonly refreshToken: string, readonly clientId: string },
): Promise<{ readonly tokenDigest: string, readonly refreshToken: string }> {
  const refreshTokenDigest = await computeKeyedPurposeDigest(
    TEST_HMAC_KEY,
    M3_OAUTH_DIGEST_PURPOSES.refreshToken,
    grant.refreshToken,
  )
  const rotated = await t.mutation(internal.learnM3OAuth.internalRotateRefreshToken, {
    refreshTokenDigest,
    clientId: grant.clientId,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    issuer: M3_OAUTH_CANONICAL_ISSUER,
  })
  if (!rotated.ok) throw new Error(`Token refresh failed: ${rotated.error}`)
  const tokenDigest = await computeKeyedPurposeDigest(
    TEST_HMAC_KEY,
    M3_OAUTH_DIGEST_PURPOSES.accessToken,
    rotated.accessToken,
  )
  return {
    tokenDigest,
    refreshToken: rotated.refreshToken,
  }
}

interface ParsedScorerRequestEnvelope {
  readonly model: string
  readonly temperature: number
  readonly reasoning?: {
    readonly enabled?: boolean
  }
  readonly provider?: {
    readonly order?: string[]
    readonly only?: string[]
    readonly max_price?: {
      readonly prompt?: number
      readonly completion?: number
    }
  }
  readonly response_format?: {
    readonly type?: string
    readonly json_schema?: {
      readonly name?: string
      readonly strict?: boolean
    }
  }
  readonly messages: Array<{ readonly role: string, readonly content: string }>
}

interface ParsedScorerPayload {
  readonly rubric: {
    readonly version: string
    readonly criteria: Array<{ readonly key: string, readonly description?: string, readonly weightPercent: number }>
  }
  readonly challenge: string
  readonly evidence: Array<{ readonly alias: string, readonly claim: string, readonly excerpt?: string }>
  readonly learnerResponse: string
}

const CERTIFIED_R5_PRIMARY_MODEL = 'qwen/qwen3-32b'
const CERTIFIED_R5_GUARD_MODEL = 'deepseek/deepseek-v3.2'

interface ScorerVerdictOverride {
  readonly criterionResults: Array<{ readonly key: string, readonly awarded: boolean }>
  readonly misconceptionTags?: string[]
}

type ScorerLegResolver = (
  envelope: ParsedScorerRequestEnvelope,
  payload: ParsedScorerPayload,
) => Response | ScorerVerdictOverride

interface CertifiedM3ScorerDualLegOptions {
  readonly primaryVerdict?: Response | ScorerVerdictOverride | ScorerLegResolver
  readonly guardVerdict?: Response | ScorerVerdictOverride | ScorerLegResolver
  readonly guardStatus?: number
  readonly guardModel?: string
}

function extractRequestedScorerModels(fetchSpy: ReturnType<typeof vi.fn>): string[] {
  return fetchSpy.mock.calls.map((call) => {
    const init = call[1] as RequestInit | undefined
    const rawBody = typeof init?.body === 'string' ? init.body : '{}'
    const parsed = JSON.parse(rawBody) as { model?: string }
    return parsed.model ?? ''
  })
}

function stubCertifiedM3MasteryScorer(
  resolverOrOptions?: ScorerLegResolver | CertifiedM3ScorerDualLegOptions,
) {
  vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
  vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-m3-scorer-key')
  vi.stubEnv('CF_ACCOUNT_ID', 'test-m3-cf-account')
  vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-m3-cf-gateway')

  let callSequence = 0
  const scorerFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    callSequence += 1
    const rawBody = typeof init?.body === 'string' ? init.body : ''
    const envelope = JSON.parse(rawBody) as ParsedScorerRequestEnvelope
    const userMessage = envelope.messages.find(m => m.role === 'user')?.content ?? '{}'
    const payload = JSON.parse(userMessage) as ParsedScorerPayload

    // Verify canonical buildOpenWeightMasteryCascadeRequests wire contract + R5_mastery_scorer slot options per leg
    expect([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]).toContain(envelope.model)
    expect(envelope.temperature).toBe(0)
    expect(envelope.reasoning).toEqual({ enabled: false })
    expect(envelope.response_format?.type).toBe('json_schema')
    expect(envelope.response_format?.json_schema?.name).toBe('learn_v2_mastery_score')
    expect(envelope.response_format?.json_schema?.strict).toBe(true)

    const isGuard = envelope.model === CERTIFIED_R5_GUARD_MODEL
    if (isGuard) {
      expect(envelope.provider?.order).toBeUndefined()
      expect(envelope.provider?.only).toBeUndefined()
      expect(envelope.provider?.max_price).toEqual({ prompt: 0.4, completion: 1 })
    }
    else {
      expect(envelope.provider?.order).toEqual(['DeepInfra'])
      expect(envelope.provider?.only).toEqual(['DeepInfra'])
      expect(envelope.provider?.max_price).toEqual({ prompt: 0.35, completion: 0.8 })
    }

    const defaultVerdict = (): ScorerVerdictOverride => ({
      criterionResults: payload.rubric.criteria.map(criterion => ({
        key: criterion.key,
        awarded: true,
      })),
      misconceptionTags: [],
    })

    let resolved: Response | ScorerVerdictOverride
    let responseModel = envelope.model
    if (typeof resolverOrOptions === 'function') {
      resolved = resolverOrOptions(envelope, payload)
    }
    else if (resolverOrOptions && typeof resolverOrOptions === 'object') {
      if (isGuard && resolverOrOptions.guardStatus !== undefined && resolverOrOptions.guardStatus !== 200) {
        return new Response('upstream guard error', { status: resolverOrOptions.guardStatus })
      }
      if (isGuard && resolverOrOptions.guardModel !== undefined) {
        responseModel = resolverOrOptions.guardModel
      }
      const legSpec = isGuard ? resolverOrOptions.guardVerdict : resolverOrOptions.primaryVerdict
      if (typeof legSpec === 'function') {
        resolved = legSpec(envelope, payload)
      }
      else if (legSpec !== undefined) {
        resolved = legSpec
      }
      else {
        resolved = defaultVerdict()
      }
    }
    else {
      resolved = defaultVerdict()
    }

    if (resolved instanceof Response) {
      return resolved
    }

    return new Response(
      JSON.stringify({
        id: `m3-r5-score-gen-${isGuard ? 'guard' : 'primary'}-${callSequence}`,
        model: responseModel,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                criterionResults: resolved.criterionResults,
                misconceptionTags: resolved.misconceptionTags ?? [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })

  vi.stubGlobal('fetch', scorerFetch)
  return scorerFetch
}

async function callMcpToolViaBridge(
  t: TestConvex<typeof schema>,
  tokenDigest: string,
  toolName: string,
  toolArgs: unknown,
  rpcId: number | string = 1,
): Promise<{ readonly status: number, readonly body: Record<string, unknown> }> {
  const payload: M3InternalBridgePayload = {
    operation: 'mcp_rpc',
    tokenDigest,
    resource: M3_OAUTH_CANONICAL_RESOURCE,
    rpc: {
      jsonrpc: '2.0',
      id: rpcId,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: toolArgs,
      },
    },
  }
  const rawBody = JSON.stringify(payload)
  const timestamp = String(Date.now())
  const signature = await signInternalBridgeRequest(TEST_BRIDGE_SECRET, {
    method: 'POST',
    path: M3_OAUTH_BRIDGE_PATH,
    timestamp,
    rawBody,
  })
  const res = await t.fetch(M3_OAUTH_BRIDGE_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
      [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
    },
    body: rawBody,
  })
  const body = await res.json() as Record<string, unknown>
  return { status: res.status, body }
}

interface SeededLearningFixture {
  readonly ownerId: Id<'users'>
  readonly userId: string
  readonly primaryVoidId: Id<'learningVoids'>
  readonly secondaryVoidId: Id<'learningVoids'>
  readonly primaryBpRevId: Id<'learnBlueprintRevisions'>
  readonly primaryPlanRevId: Id<'studyPlanRevisions'>
  readonly primaryObjectiveId: Id<'learnObjectives'>
  readonly sealedObjectiveId: Id<'learnObjectives'>
  readonly t2ObjectiveId: Id<'learnObjectives'>
  readonly guidedSessionId: Id<'studySessions'>
  readonly independentSessionId: Id<'studySessions'>
  readonly sealedSessionId: Id<'studySessions'>
  readonly t2SessionId: Id<'studySessions'>
  readonly missedSessionId: Id<'studySessions'>
  readonly contentId: Id<'sessionContent'>
  readonly independentContentId: Id<'sessionContent'>
  readonly webSourceUrl: string
  readonly webSnapshotId: Id<'learnSourceSnapshots'>
  readonly folderSnapshotId: Id<'learnSourceSnapshots'>
}

async function seedLearningWorld(
  t: TestConvex<typeof schema>,
  identity: typeof USER_A,
  options: { includeRubricCanaries?: boolean, missedSession?: boolean } = {},
): Promise<SeededLearningFixture> {
  const ownerId = await seedOwner(t, identity)
  const userId = identity.tokenIdentifier
  const webSourceUrl = 'https://openstax.org/books/introduction-python-programming/pages/recursion'

  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: 'Python Foundations Folder',
      documentCount: 1,
      updatedAt: BASE_TIME,
    })

    const docId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'recursion-notes.txt',
      status: 'success',
      mimeType: 'text/plain',
      fileSize: 512,
    })

    // Primary active subject
    const primaryVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Python Foundations',
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })

    // Secondary maintenance subject
    const secondaryVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Relational SQL',
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })

    await ctx.db.insert('learnSubjectPortfolioProfiles', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      learningVoidId: primaryVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })

    await ctx.db.insert('learnSubjectPortfolioProfiles', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      learningVoidId: secondaryVoidId,
      lifecycle: 'maintenance',
      priority: 'medium',
      targetWeeklyMinutes: 45,
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })

    await ctx.db.insert('learnWeeklyAvailabilityProfiles', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      weeklyMinutesCap: 240,
      dailyWindows: [
        { weekday: 1, start: '18:00', end: '19:00' },
        { weekday: 2, start: '18:00', end: '19:00' },
        { weekday: 3, start: '18:00', end: '19:00' },
        { weekday: 4, start: '18:00', end: '19:00' },
        { weekday: 5, start: '18:00', end: '19:00' },
      ],
      minRestMinutes: 10,
      preferredEnergyMode: 'standard_25',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })

    // Blueprints & objectives
    const primaryBpId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId: primaryVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const primaryBpRevId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId: primaryBpId,
      learningVoidId: primaryVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(primaryVoidId, { activeBlueprintRevisionId: primaryBpRevId })

    const secondaryBpId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId: secondaryVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const secondaryBpRevId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId: secondaryBpId,
      learningVoidId: secondaryVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(secondaryVoidId, { activeBlueprintRevisionId: secondaryBpRevId })

    const primaryAssessmentContract = JSON.stringify({
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: options.includeRubricCanaries
        ? `Grade strictly on termination invariants without revealing ${CONFORMANCE_CANARIES[2]}.`
        : 'Grade strictly on termination invariants.',
      passingScorePercent: 80,
      criteria: [
        {
          key: 'base-case-condition',
          description: 'Specify the halting base case',
          weightPercent: 50,
        },
        {
          key: 'recursion-termination',
          description: 'Explain stack termination stopping recursion',
          weightPercent: 50,
        },
      ],
      essentialCriterionKeys: ['base-case-condition', 'recursion-termination'],
    })

    const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: primaryBpRevId,
      order: 1,
      title: 'Recursive base cases',
      capability: 'Trace recursive call stacks and identify terminating base cases.',
      estimatedMinutes: 25,
      assessmentContract: primaryAssessmentContract,
    })

    const sealedObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: primaryBpRevId,
      order: 2,
      title: 'Delayed retention transfer check',
      capability: 'Complete a delayed retention transfer check without external hints.',
      estimatedMinutes: 20,
      assessmentContract: primaryAssessmentContract,
    })

    const t2ObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: secondaryBpRevId,
      order: 1,
      title: 'SQL join analogies',
      capability: 'Explore SQL join analogies before accepted T0 source verification.',
      estimatedMinutes: 25,
    })

    // Accepted T0 folder source + T0 public web source for primaryObjectiveId
    const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: primaryVoidId,
      origin: 'folder_document',
      externalKey: `folder_doc:${docId}`,
      folderDocumentId: docId,
      title: 'Lecture Notes: Recursion',
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId: folderIdentityId,
      learningVoidId: primaryVoidId,
      blueprintRevisionId: primaryBpRevId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'f'.repeat(64),
      sourceRevision: 'v1',
      folderId,
      filename: 'recursion-notes.txt',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_TIME,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: folderSnapshotId,
      locator: 'p.1',
      excerpt: 'Every recursive function requires a base case that terminates recursion and a recursive step moving toward that base case.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId: primaryObjectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    const webPathKey = (await sourceRightsKey(webSourceUrl))!
    const webReprKey = (await sourceRepresentationRightsKey(webSourceUrl))!
    const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId: primaryVoidId,
      origin: 'open_database',
      externalKey: `web:${webSourceUrl}`,
      canonicalUrl: webSourceUrl,
      publicLocator: webSourceUrl,
      privateLocator: webSourceUrl,
      title: 'OpenStax Introduction to Python',
    })
    const webSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId: webIdentityId,
      learningVoidId: primaryVoidId,
      blueprintRevisionId: primaryBpRevId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'a'.repeat(64),
      publicLocator: webSourceUrl,
      privateLocator: webSourceUrl,
      contentType: 'text/html',
      rightsStatus: 'permitted',
      rightsProvenance: 'link_license',
      conflictStatus: 'clear',
      publicRightsKey: webReprKey,
      publicRightsRevision: 0,
      rightsKeysIndexed: true,
      publicAccess: {
        submitted: { key: webPathKey, revision: 0, pathOnly: true },
        fetched: { key: webPathKey, revision: 0, pathOnly: true },
        hops: [
          { key: webPathKey, revision: 0, pathOnly: true },
          { key: webReprKey, revision: 0 },
        ],
        backfilled: true,
      },
      createdAt: BASE_TIME,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: webSnapshotId,
      locator: 'sec-1',
      excerpt: 'Each nested function invocation pushes a stack frame until the base condition returns.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId: primaryObjectiveId,
      sourceSnapshotId: webSnapshotId,
      coverage: 'strong',
    })

    // Study plans & active revisions
    const primaryPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId: primaryVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const primaryPlanRevId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId: primaryPlanId,
      learningVoidId: primaryVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId: primaryBpRevId,
      createdAt: BASE_TIME,
    })
    await ctx.db.patch(primaryPlanId, { activeRevisionId: primaryPlanRevId })

    const secondaryPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId: secondaryVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const secondaryPlanRevId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId: secondaryPlanId,
      learningVoidId: secondaryVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId: secondaryBpRevId,
      createdAt: BASE_TIME,
    })
    await ctx.db.patch(secondaryPlanId, { activeRevisionId: secondaryPlanRevId })

    // Sessions: guided, independent, sealed delayed check, T2 exploratory, and missed (for reflow)
    const guidedSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: primaryPlanRevId,
      primaryObjectiveId,
      status: 'ready',
      revision: 1,
      scheduledStartAt: BASE_TIME + 2 * 60 * 60 * 1000,
      scheduledEndAt: BASE_TIME + 2 * 60 * 60 * 1000 + 25 * 60_000,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      placementKind: 'learning',
      effectiveDurationMinutes: 25,
    })

    const independentSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: primaryPlanRevId,
      primaryObjectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: BASE_TIME + 3 * 60 * 60 * 1000,
      scheduledEndAt: BASE_TIME + 3 * 60 * 60 * 1000 + 25 * 60_000,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      placementKind: 'learning',
      effectiveDurationMinutes: 25,
    })

    const sealedSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: primaryPlanRevId,
      primaryObjectiveId: sealedObjectiveId,
      status: 'ready',
      revision: 1,
      scheduledStartAt: BASE_TIME + 60 * 60 * 1000,
      scheduledEndAt: BASE_TIME + 80 * 60 * 1000,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      placementKind: 'retained_review',
      schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
      assessmentPurpose: 'retained_transfer',
      effectiveDurationMinutes: 20,
    })

    const t2SessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: secondaryPlanRevId,
      primaryObjectiveId: t2ObjectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: BASE_TIME + 4 * 60 * 60 * 1000,
      scheduledEndAt: BASE_TIME + 4 * 60 * 60 * 1000 + 25 * 60_000,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      placementKind: 'learning',
      effectiveDurationMinutes: 25,
    })

    const missedSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId: primaryPlanRevId,
      primaryObjectiveId,
      status: options.missedSession === false ? 'planned' : 'missed',
      revision: 1,
      scheduledStartAt: BASE_TIME - 3 * 60 * 60 * 1000,
      scheduledEndAt: BASE_TIME - 3 * 60 * 60 * 1000 + 25 * 60_000,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
      placementKind: 'learning',
      effectiveDurationMinutes: 25,
      missedAt: options.missedSession === false ? undefined : BASE_TIME - 2 * 60 * 60 * 1000,
    })

    // Seed sessionContent with a T2 exploratory scaffold AND held-out/rubric canary blocks
    const contentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId: guidedSessionId,
      studyPlanRevisionId: primaryPlanRevId,
      blueprintRevisionId: primaryBpRevId,
      objectiveId: primaryObjectiveId,
      revision: 1,
      status: 'published',
      publicSourceSnapshotIds: [webSnapshotId],
      publicSourceAuditStatus: 'web_tracked',
      assessmentRubricSnapshot: primaryAssessmentContract,
      createdAt: BASE_TIME,
      publishedAt: BASE_TIME,
    })

    const independentContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId: independentSessionId,
      studyPlanRevisionId: primaryPlanRevId,
      blueprintRevisionId: primaryBpRevId,
      objectiveId: primaryObjectiveId,
      revision: 1,
      status: 'published',
      publicSourceSnapshotIds: [webSnapshotId],
      publicSourceAuditStatus: 'web_tracked',
      assessmentRubricSnapshot: primaryAssessmentContract,
      createdAt: BASE_TIME,
      publishedAt: BASE_TIME,
    })
    await ctx.db.patch(independentSessionId, {
      startedSessionContentId: independentContentId,
      startedSessionContentRevision: 1,
    })

    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId: contentId,
      order: 1,
      kind: 'analogy',
      content: 'Think of Russian nesting dolls where opening the smallest doll stops the process.',
      provenanceTier: 'T2_illustrative_synthesis',
      releaseBoundary: 'immediate',
    })

    if (options.includeRubricCanaries) {
      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId: contentId,
        order: 2,
        kind: 'rubric',
        content: `Hidden rubric ${CONFORMANCE_CANARIES[0]} ${CONFORMANCE_CANARIES[3]}`,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId: contentId,
        order: 3,
        kind: 'analogy',
        content: `Post-seal held-out ${CONFORMANCE_CANARIES[1]} ${CONFORMANCE_CANARIES[4]}`,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'after_application_sealed_and_teach_back_response',
      })
    }

    return {
      ownerId,
      userId,
      primaryVoidId,
      secondaryVoidId,
      primaryBpRevId,
      primaryPlanRevId,
      primaryObjectiveId,
      sealedObjectiveId,
      t2ObjectiveId,
      guidedSessionId,
      independentSessionId,
      sealedSessionId,
      t2SessionId,
      missedSessionId,
      contentId,
      independentContentId,
      webSourceUrl,
      webSnapshotId,
      folderSnapshotId,
    }
  })
}

describe('M3 PR 3: 8 Canonical budds.harness-mcp.v1 Domain Tool Adapters & Authenticated Bridge Wiring', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('M3_OAUTH_TOKEN_HMAC_KEY', TEST_HMAC_KEY)
    vi.stubEnv('M3_MCP_INTERNAL_BRIDGE_SECRET', TEST_BRIDGE_SECRET)
    vi.stubEnv('SITE_URL', 'https://budds.app')
    vi.stubEnv('BETTER_AUTH_SECRET', 'tools-test-better-auth-secret-0000')
    m3Flags.hasAny = true
    m3Flags.harnessPreferences = false
    m3Flags.remoteMcp = true
    m3Flags.byokVault = false
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('executes all 8 canonical MCP tools end-to-end through the authenticated HTTP bridge with strict schema & #20 validation', async () => {
    const scorerFetch = stubCertifiedM3MasteryScorer()
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })
    const claudeGrant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const bridgeGrant = await issueAccessTokenDigest(t, USER_A, 'budds_bridge')

    // 1. budds_start_day
    const startRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_start_day', {
      energyMode: 'standard_25',
      localDate: CONFORMANCE_FIXTURE_IDS.localDate,
      timezone: CONFORMANCE_FIXTURE_IDS.timezone,
    }, 1)
    expect(startRes.status).toBe(200)
    const startStructured = (startRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_start_day'], isError: boolean, content: Array<{ type: string, text: string }> })
    expect(startStructured.isError).toBe(false)
    expect(JSON.parse(startStructured.content[0]!.text)).toEqual(startStructured.structuredContent)
    expect(validateHarnessMcpToolOutput('budds_start_day', startStructured.structuredContent, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(startStructured.structuredContent.activeSubjects).toHaveLength(2)
    expect(startStructured.structuredContent.hasHighStakesSealedCheck).toBe(true)
    expect(startStructured.structuredContent.sealedInAppPreferredSignal.required).toBe(true)
    expect(isValidBuddsSealedDeepLinkUrl(startStructured.structuredContent.sealedInAppPreferredSignal.sealedDeepLinkUrl!)).toBe(true)

    // 2. budds_get_session_context (guided session: admits ready -> in_progress, returns T0 excerpts + T2 scaffold, ZERO #20 canaries!)
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))
    const ctxRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 2)
    expect(ctxRes.status).toBe(200)
    const ctxOut = (ctxRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_get_session_context', ctxOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(ctxOut.assessmentMode).toBe('guided_or_practice')
    expect(ctxOut.externalHintDeliveryAllowed).toBe(true)
    expect(ctxOut.permittedExcerpts).toHaveLength(2)
    expect(ctxOut.permittedExcerpts.every(e => e.rightsStatus === 'permitted' && e.citationAlias.startsWith('src_'))).toBe(true)
    expect(ctxOut.t2ExploratoryScaffolds).toHaveLength(1)
    expect(ctxOut.t2ExploratoryScaffolds![0]).toMatchObject({
      provenanceTier: 'T2',
      provenanceLabel: M3_HARNESS_T2_REQUIRED_LABEL,
      awardsMastery: false,
      countsAsT0Evidence: false,
    })
    // Verify ready -> in_progress canonical admission persisted with content pins & incremented revision
    const admittedSession = await t.run(async ctx => await ctx.db.get(fx.guidedSessionId))
    expect(admittedSession?.status).toBe('in_progress')
    expect(admittedSession?.startedSessionContentId).toBe(fx.contentId)
    expect(admittedSession?.startedSessionContentRevision).toBe(1)
    expect(ctxOut.sessionRevision).toBe(2)

    // Sealed session context sets sealed_in_app_preferred + externalHintDeliveryAllowed=false + valid deep link
    const sealedExtId = encodeM3ExternalId(String(fx.sealedSessionId))
    const sealedCtxRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_get_session_context', {
      studySessionId: sealedExtId,
    }, 3)
    const sealedCtxOut = (sealedCtxRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(sealedCtxOut.assessmentMode).toBe('sealed_in_app_preferred')
    expect(sealedCtxOut.externalHintDeliveryAllowed).toBe(false)
    expect(sealedCtxOut.sealedDeepLinkUrl).toBe(`${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=${sealedExtId}`)

    // 3. budds_save_session_draft
    const draftRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_save_session_draft', {
      idempotencyKey: 'idem_e2e_draft_0001',
      studySessionId: guidedExtId,
      expectedSessionRevision: ctxOut.sessionRevision,
      phase: 'guided_practice',
      draftText: 'def fact(n): return 1 if n <= 1 else n * fact(n - 1)',
      activeStudySeconds: 180,
    }, 4)
    const draftOut = (draftRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_save_session_draft'] }).structuredContent
    expect(draftOut.sessionRevision).toBe(ctxOut.sessionRevision + 1)
    expect(draftOut.handoffReady).toBe(true)

    // 4. budds_record_hint (marks guided, bumps sessionRevision, blocks sealed)
    const hintRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_record_hint', {
      idempotencyKey: 'idem_e2e_hint_00001',
      studySessionId: guidedExtId,
      expectedSessionRevision: draftOut.sessionRevision,
      hintTierCode: 'H1_question',
    }, 5)
    const hintOut = (hintRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_record_hint'] }).structuredContent
    expect(hintOut.sessionRevision).toBe(draftOut.sessionRevision + 1)
    expect(hintOut.attemptMode).toBe('guided')
    expect(hintOut.awardsMastery).toBe(false)

    // 5. budds_submit_attempt (guided -> awardsMastery=false; independent T0 -> awardsMastery=true; localLabSummary on budds_bridge vs remote_mcp)
    const guidedSubmitRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_e2e_subm_g0001',
      studySessionId: guidedExtId,
      expectedSessionRevision: hintOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'When n <= 1 return 1; otherwise return n * fact(n - 1).',
      confidence: 4,
    }, 6)
    const guidedSubmitOut = (guidedSubmitRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(guidedSubmitOut.attemptMode).toBe('guided')
    expect(guidedSubmitOut.awardsMastery).toBe(false)
    expect(guidedSubmitOut.satisfiesT0Mastery).toBe(false)

    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))
    // localLabSummary rejected on remote_mcp
    const remoteLabRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_e2e_lab_rem001',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'All 6 unit tests pass and base case terminates recursion.',
      confidence: 5,
      localLabSummary: CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
    }, 7)
    expect(remoteLabRes.body.error).toMatchObject({ data: { code: 'local_lab_lane_unsupported' } })

    // localLabSummary accepted on budds_bridge + awards T0 independent mastery
    const bridgeLabRes = await callMcpToolViaBridge(t, bridgeGrant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_e2e_lab_brg001',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'All 6 unit tests pass and base case terminates recursion.',
      confidence: 5,
      provenanceBasis: 'T0',
      localLabSummary: CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
    }, 8)
    const bridgeLabOut = (bridgeLabRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', bridgeLabOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(bridgeLabOut.lane).toBe('budds_bridge')
    expect(bridgeLabOut.attemptMode).toBe('independent')
    expect(bridgeLabOut.provenanceTier).toBe('T0')
    expect(bridgeLabOut.awardsMastery).toBe(true)
    expect(bridgeLabOut.satisfiesT0Mastery).toBe(true)
    expect(bridgeLabOut.updatedMasteryRung).toBe('independent')
    // Dual-family R5 cascade (primary + guard) invoked ONLY for the independent T0 submission (NOT guided or rejected remote_mcp lab)
    expect(scorerFetch).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(scorerFetch))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )

    // 6. budds_log_misconception (advisory Layer 2 ONLY, never mutates masteryRecords)
    const masteryBeforeMisc = await t.run(async ctx =>
      await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', fx.userId)).collect(),
    )
    const miscRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_log_misconception', {
      idempotencyKey: 'idem_e2e_misc_00001',
      studySessionId: guidedExtId,
      conceptId: CONFORMANCE_FIXTURE_IDS.conceptId,
      pattern: 'Omitted base case check',
      triggerContext: 'Wrote recursive factorial without n <= 1 guard.',
    }, 9)
    const miscOut = (miscRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_log_misconception'] }).structuredContent
    expect(miscOut.layer).toBe('support_advisory')
    expect(miscOut.awardsMastery).toBe(false)
    expect(miscOut.mutatesKnowledgeLayer).toBe(false)
    const masteryAfterMisc = await t.run(async ctx =>
      await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', fx.userId)).collect(),
    )
    expect(masteryAfterMisc).toEqual(masteryBeforeMisc)

    // 7. budds_manage_subject (propose -> zero mutation -> confirm -> mutates)
    const primaryVoidExtId = encodeM3ExternalId(String(fx.primaryVoidId))
    const proposeRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_e2e_subj_prop1',
      stage: 'propose',
      action: 'pause',
      learningVoidId: primaryVoidExtId,
    }, 10)
    const proposeOut = (proposeRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_manage_subject'], { stage: 'propose' }> }).structuredContent
    expect(proposeOut.mutated).toBe(false)
    expect(proposeOut.confirmationToken).toMatch(/^cnf_/u)
    const statusAfterPropose = await t.run(async ctx => (await ctx.db.get(fx.primaryVoidId))?.status)
    expect(statusAfterPropose).toBe('active')

    const confirmRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_e2e_subj_conf1',
      stage: 'confirm',
      action: 'pause',
      learningVoidId: primaryVoidExtId,
      confirmationToken: proposeOut.confirmationToken,
    }, 11)
    const confirmOut = (confirmRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_manage_subject'], { stage: 'confirm' }> }).structuredContent
    expect(confirmOut.mutated).toBe(true)
    expect(confirmOut.resultingLifecycle).toBe('paused')
    const statusAfterConfirm = await t.run(async ctx => (await ctx.db.get(fx.primaryVoidId))?.status)
    expect(statusAfterConfirm).toBe('paused')

    // Resume primary subject so missed session is active for reflow
    const proposeResume = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_e2e_subj_res01',
      stage: 'propose',
      action: 'resume',
      learningVoidId: primaryVoidExtId,
    }, 12)
    const resumeTok = (proposeResume.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_manage_subject'], { stage: 'propose' }> }).structuredContent.confirmationToken
    await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_e2e_subj_res02',
      stage: 'confirm',
      action: 'resume',
      learningVoidId: primaryVoidExtId,
      confirmationToken: resumeTok,
    }, 13)

    // 8. budds_reflow_week (preview -> stale/moved schedule rejected -> fresh preview -> accept updates session & calendarProjection)
    await t.run(async (ctx) => {
      await ctx.db.insert('calendarProjections', {
        userId: fx.userId,
        studySessionId: fx.missedSessionId,
        status: 'projected',
        pinnedSessionRevision: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })

    const previewRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 14)
    const previewOut = (previewRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewOut.committed).toBe(false)
    expect(previewOut.calendarProjectionUpdated).toBe(false)
    expect(previewOut.changes.some(c => c.changeKind === 'moved')).toBe(true)
    expect(previewOut.changes.some(c => c.changeKind === 'preserved_retention')).toBe(true)

    // If schedule moves before accept, accept fails closed with preview_revision_mismatch!
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.missedSessionId, { revision: 2 })
    })
    const staleScheduleAccept = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_e2e_reflow_st1',
      previewRevision: previewOut.previewRevision,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 15)
    expect(staleScheduleAccept.body.error).toMatchObject({ data: { code: 'preview_revision_mismatch' } })

    // Re-preview after schedule change, then accept cleanly
    const freshPreviewRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 16)
    const freshPreviewOut = (freshPreviewRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    const acceptRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_e2e_reflow_ac1',
      previewRevision: freshPreviewOut.previewRevision,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 17)
    const acceptOut = (acceptRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'accept' }> }).structuredContent
    expect(acceptOut.committed).toBe(true)
    expect(acceptOut.calendarProjectionUpdated).toBe(true)
    expect(acceptOut.appliedChangeCount).toBe(freshPreviewOut.changes.length)

    const updatedMissed = await t.run(async ctx => await ctx.db.get(fx.missedSessionId))
    expect(updatedMissed?.status).toBe('planned')
    const updatedProj = await t.run(async ctx =>
      await ctx.db.query('calendarProjections')
        .withIndex('by_userId_and_studySessionId', q => q.eq('userId', fx.userId).eq('studySessionId', fx.missedSessionId))
        .unique(),
    )
    expect(updatedProj?.status).toBe('pending_projection')

    // Verify atomic owner markers were stamped
    const ownerRow = await t.run(async ctx => await ctx.db.get(fx.ownerId))
    expect(ownerRow?.hasM3HarnessRecords).toBe(true)
    expect(ownerRow?.hasM2DailyLoopRecords).toBe(true)
  }, 30_000)

  test('enforces live canonical rights-withdrawal fail-closed (forceCanonicalCheck: true) on budds_get_session_context and budds_submit_attempt', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // Before withdrawal: both folder + web T0 excerpts are returned
    const beforeRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 1)
    const beforeOut = (beforeRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(beforeOut.permittedExcerpts).toHaveLength(2)

    // Withdraw the web source canonically in phaseGSharedPublicSources WITHOUT updating the cached permitted flag on learnSourceSnapshots!
    const webPathKey = (await sourceRightsKey(fx.webSourceUrl))!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webPathKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME,
        rightsRevision: 1,
        observationVersion: 1,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
    })

    // Snapshot row still has cached rightsStatus='permitted', yet live canonical check excludes it immediately!
    const snapStillCachedPermitted = await t.run(async ctx => (await ctx.db.get(fx.webSnapshotId))?.rightsStatus)
    expect(snapStillCachedPermitted).toBe('permitted')

    const afterRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 2)
    const afterOut = (afterRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(afterOut.permittedExcerpts).toHaveLength(1)
    expect(afterOut.permittedExcerpts[0]!.sourceTitle).toBe('Lecture Notes: Recursion')

    // Also prove legacy unkeyed web snapshot (NO publicAccess/publicRightsKey) requires forceCanonicalCheck: true!
    const legacyWebUrl = 'https://legacy-oer.example.org/cs101/recursion-guide'
    const legacyWebPathKey = (await sourceRightsKey(legacyWebUrl))!
    await t.run(async (ctx) => {
      const legacyIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: fx.userId,
        learningVoidId: fx.primaryVoidId,
        origin: 'user_url',
        externalKey: `legacy_web:${legacyWebUrl}`,
        canonicalUrl: legacyWebUrl,
        publicLocator: legacyWebUrl,
        privateLocator: legacyWebUrl,
        title: 'Legacy Unkeyed OER Guide',
      })
      const legacySnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId: fx.userId,
        sourceIdentityId: legacyIdentityId,
        learningVoidId: fx.primaryVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash: 'e'.repeat(64),
        publicLocator: legacyWebUrl,
        privateLocator: legacyWebUrl,
        contentType: 'text/html',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: fx.userId,
        sourceSnapshotId: legacySnapshotId,
        locator: 'sec-legacy',
        excerpt: 'Legacy unkeyed excerpt that must be blocked when canonically withdrawn.',
        rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId: fx.userId,
        objectiveId: fx.primaryObjectiveId,
        sourceSnapshotId: legacySnapshotId,
        coverage: 'strong',
      })
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: legacyWebPathKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME,
        rightsRevision: 1,
        observationVersion: 2,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
    })

    const afterLegacyWithdrawnRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 20)
    const afterLegacyOut = (afterLegacyWithdrawnRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(afterLegacyOut.permittedExcerpts).toHaveLength(1)
    expect(afterLegacyOut.permittedExcerpts[0]!.sourceTitle).toBe('Lecture Notes: Recursion')

    // Now also purge the folder snapshot so ZERO clean T0 sources remain -> budds_submit_attempt MUST downgrade to T2 with awardsMastery=false!
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.folderSnapshotId, { evidencePurgedAt: BASE_TIME })
    })
    const submitNoT0 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_withdrawn_t0_1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'Attempting to claim T0 mastery after all T0 sources were withdrawn.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 3)
    const submitNoT0Out = (submitNoT0.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(submitNoT0Out.provenanceTier).toBe('T2')
    expect(submitNoT0Out.awardsMastery).toBe(false)
    expect(submitNoT0Out.satisfiesT0Mastery).toBe(false)
  })

  test('enforces cross-user denial, tombstoned account denial, missing owner row fail-closed, and atomic hasM3HarnessRecords stamping', async () => {
    const t = convexTest(schema, modules)
    const fxA = await seedLearningWorld(t, USER_A)
    const ownerBId = await seedOwner(t, USER_B)

    const grantA = await issueAccessTokenDigest(t, USER_A, 'claude')
    const grantB = await issueAccessTokenDigest(t, USER_B, 'claude')

    const sessionAExtId = encodeM3ExternalId(String(fxA.guidedSessionId))
    const voidAExtId = encodeM3ExternalId(String(fxA.primaryVoidId))

    // Cross-user read & write denials (non-disclosing)
    const bReadA = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_get_session_context', {
      studySessionId: sessionAExtId,
    }, 1)
    expect(bReadA.body.error).toMatchObject({ data: { code: 'not_found' } })

    const bHintA = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_record_hint', {
      idempotencyKey: 'idem_xuser_hint_001',
      studySessionId: sessionAExtId,
      expectedSessionRevision: 1,
      hintTierCode: 'H1_question',
    }, 2)
    expect(bHintA.body.error).toMatchObject({ data: { code: 'not_found' } })

    const bManageA = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_xuser_subj_001',
      stage: 'propose',
      action: 'pause',
      learningVoidId: voidAExtId,
    }, 3)
    expect(bManageA.body.error).toMatchObject({ data: { code: 'not_found' } })

    // Cross-user confirmation token replay fails closed
    const aPropose = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_a_prop_xuser_1',
      stage: 'propose',
      action: 'pause',
      learningVoidId: voidAExtId,
    }, 4)
    const aTok = (aPropose.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_manage_subject'], { stage: 'propose' }> }).structuredContent.confirmationToken
    const bConfirmATok = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_b_conf_xuser_1',
      stage: 'confirm',
      action: 'pause',
      learningVoidId: voidAExtId,
      confirmationToken: aTok,
    }, 5)
    expect(bConfirmATok.body.error).toMatchObject({ data: { code: 'not_found' } })

    // Atomic users.hasM3HarnessRecords = true stamping on fresh direct write
    await t.run(async (ctx) => {
      await ctx.db.patch(ownerBId, { hasM3HarnessRecords: undefined })
    })
    const bProposeEnroll = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
      ownerUserId: ownerBId,
      grantId: grantB.grantId,
      lane: 'remote_mcp',
      input: {
        idempotencyKey: 'idem_b_atomic_mark1',
        stage: 'propose',
        action: 'enroll_proposal',
        subjectTitle: 'Linear Algebra',
      },
    })
    expect(bProposeEnroll.ok).toBe(true)
    const ownerBAfter = await t.run(async ctx => await ctx.db.get(ownerBId))
    expect(ownerBAfter?.hasM3HarnessRecords).toBe(true)

    // Tombstoned account fails closed on both direct internal adapter and HTTP bridge
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_B.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })
    await expect(t.query(internal.learnM3McpTools.internalStartDay, {
      ownerUserId: ownerBId,
      grantId: grantB.grantId,
      lane: 'remote_mcp',
      input: {},
    })).rejects.toThrow(/Account deletion is active/)

    const bTombstoneBridge = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_start_day', {}, 6)
    expect(bTombstoneBridge.status).toBe(401)

    // Deleted / missing users row fails closed with zero writes
    await t.run(async (ctx) => {
      await ctx.db.delete(ownerBId)
    })
    await expect(t.mutation(internal.learnM3McpTools.internalReflowWeek, {
      ownerUserId: ownerBId,
      grantId: grantB.grantId,
      lane: 'remote_mcp',
      input: { mode: 'preview' },
    })).rejects.toThrow(/Harness resource access denied/)
  })

  test('fails closed on .take(N + 1) overflow sentinels and guarantees +0 off-mode parity', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    // 1. Off-mode +0 DB reads & +0 DB writes parity across all 8 internal adapters + HTTP bridge
    m3Flags.hasAny = false
    m3Flags.remoteMcp = false

    // 1a. HTTP bridge off-mode +0 ranges, +0 documents, +0 writes parity across ALL 8 tools
    const bridgeOffObserved = await observeParityCase(
      t,
      ['users', 'learningVoids', 'studySessions', ...LEARN_M3_HARNESS_COLLECTIONS],
      false,
      async () => {
        for (const toolName of BUDDS_HARNESS_MCP_TOOLS) {
          const res = await callMcpToolViaBridge(t, grant.tokenDigest, toolName, {}, 99)
          expect(res.status).toBe(404)
        }
        return null
      },
    )
    expect(bridgeOffObserved.cost.ranges).toBe(0)
    expect(bridgeOffObserved.cost.documents).toBe(0)
    expect(bridgeOffObserved.cost.writes).toBe(0)

    // 1b. Direct internal adapter off-mode calls return capability_disabled with 0 documents read & 0 writes
    const offObserved = await observeParityCase(
      t,
      ['users', 'learningVoids', 'studySessions', ...LEARN_M3_HARNESS_COLLECTIONS],
      false,
      async () => {
        const startOff = await t.query(internal.learnM3McpTools.internalStartDay, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {},
        })
        expect(startOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const ctxOff = await t.mutation(internal.learnM3McpTools.internalGetSessionContext, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: { studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)) },
        })
        expect(ctxOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const hintOff = await t.mutation(internal.learnM3McpTools.internalRecordHint, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_hint_00001',
            studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)),
            expectedSessionRevision: 1,
            hintTierCode: 'H1_question',
          },
        })
        expect(hintOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const prepareSubmitOff = await t.query(internal.learnM3McpTools.internalPrepareSubmitAttemptScoring, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_subm_00001',
            studySessionId: encodeM3ExternalId(String(fx.independentSessionId)),
            expectedSessionRevision: 1,
            expectedAssessmentRevision: 1,
            response: 'Off mode response text.',
            confidence: 4,
          },
        })
        expect(prepareSubmitOff).toMatchObject({ status: 'error', error: { code: 'capability_disabled' } })

        const submitOff = await t.mutation(internal.learnM3McpTools.internalSubmitAttempt, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_subm_00001',
            studySessionId: encodeM3ExternalId(String(fx.independentSessionId)),
            expectedSessionRevision: 1,
            expectedAssessmentRevision: 1,
            response: 'Off mode response text.',
            confidence: 4,
          },
        })
        expect(submitOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const miscOff = await t.mutation(internal.learnM3McpTools.internalLogMisconception, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_misc_00001',
            studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)),
            conceptId: CONFORMANCE_FIXTURE_IDS.conceptId,
            pattern: 'Off pattern',
            triggerContext: 'Off context',
          },
        })
        expect(miscOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const draftOff = await t.mutation(internal.learnM3McpTools.internalSaveSessionDraft, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_draft_0001',
            studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)),
            expectedSessionRevision: 1,
            phase: 'orient',
            draftText: '',
            activeStudySeconds: 10,
          },
        })
        expect(draftOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const manageOff = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: {
            idempotencyKey: 'idem_off_subj_00001',
            stage: 'propose',
            action: 'pause',
            learningVoidId: encodeM3ExternalId(String(fx.primaryVoidId)),
          },
        })
        expect(manageOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })

        const reflowOff = await t.mutation(internal.learnM3McpTools.internalReflowWeek, {
          ownerUserId: fx.ownerId,
          grantId: grant.grantId,
          lane: 'remote_mcp',
          input: { mode: 'preview' },
        })
        expect(reflowOff).toMatchObject({ ok: false, error: { code: 'capability_disabled' } })
        return null
      },
    )
    expect(offObserved.cost.documents).toBe(0)
    expect(offObserved.cost.writes).toBe(0)

    // 2. Re-enable and verify .take(N + 1) overflow-sentinel fail-closed on learningVoids (> 64) and learnObjectiveSources (> 32)
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true

    await t.run(async (ctx) => {
      const folder = (await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', fx.userId)).first())!
      // Already have 2 voids; insert 63 more to hit maxOwnerVoids + 1 = 65
      for (let i = 0; i < M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerVoids - 1; i++) {
        await ctx.db.insert('learningVoids', {
          userId: fx.userId,
          folderId: folder._id,
          title: `Overflow Subject ${i}`,
          status: 'active',
          revision: 1,
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME,
        })
      }
      // Also exceed maxObjectiveSources (32) by adding 31 more objective-source links (already have 2 -> 33)
      for (let i = 0; i < M3_MCP_TOOL_BOUNDED_LIMITS.maxObjectiveSources - 1; i++) {
        await ctx.db.insert('learnObjectiveSources', {
          userId: fx.userId,
          objectiveId: fx.primaryObjectiveId,
          sourceSnapshotId: fx.folderSnapshotId,
          coverage: 'strong',
        })
      }
    })

    await expect(t.query(internal.learnM3McpTools.internalStartDay, {
      ownerUserId: fx.ownerId,
      grantId: grant.grantId,
      lane: 'remote_mcp',
      input: {},
    })).rejects.toThrow(/bounded_query_overflow/)

    const bridgeOverflow = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 100)
    expect(bridgeOverflow.status).toBe(503)
    expect(bridgeOverflow.body).toMatchObject({ error: 'bounded_query_overflow' })

    await expect(t.mutation(internal.learnM3McpTools.internalGetSessionContext, {
      ownerUserId: fx.ownerId,
      grantId: grant.grantId,
      lane: 'remote_mcp',
      input: { studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)) },
    })).rejects.toThrow(/bounded_query_overflow/)
  })

  test('passes 100% of runFourLaneHarnessConformanceSuite backed by real registered Convex adapters and HTTP bridge', async () => {
    stubCertifiedM3MasteryScorer()
    function createRegisteredConvexLaneAdapter(lane: BuddsHarnessLane): BuddsHarnessLaneAdapter {
      let t!: TestConvex<typeof schema>
      let fx!: SeededLearningFixture
      let grantId = `m3g_conformance_${lane}_00000000`
      let tokenDigest = ''
      let toRealId = new Map<string, string>()
      let toFixtureId = new Map<string, string>()

      function rewriteIds(value: unknown, map: ReadonlyMap<string, string>): unknown {
        if (typeof value === 'string') {
          if (map.has(value)) return map.get(value)!
          if (value.startsWith(`${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=`)) {
            const rawSession = value.slice(`${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=`.length)
            if (map.has(rawSession)) {
              return `${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=${map.get(rawSession)!}`
            }
          }
          return value
        }
        if (Array.isArray(value)) return value.map(item => rewriteIds(item, map))
        if (value !== null && typeof value === 'object') {
          const out: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            out[k] = rewriteIds(v, map)
          }
          return out
        }
        return value
      }

      async function reset(): Promise<void> {
        vi.setSystemTime(BASE_TIME)
        t = convexTest(schema, modules)
        fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })

        if (lane === 'remote_mcp' || lane === 'budds_bridge') {
          const issued = await issueAccessTokenDigest(t, USER_A, lane === 'budds_bridge' ? 'budds_bridge' : 'claude')
          tokenDigest = issued.tokenDigest
          grantId = issued.grantId
        }
        else {
          grantId = `m3g_conformance_${lane}_00000000`
          tokenDigest = ''
          await t.run(async (ctx) => {
            await ctx.db.insert('learnM3OAuthGrants', {
              userId: fx.ownerId,
              grantId,
              clientId: `m3c_conformance_${lane}`,
              lane: 'remote_mcp',
              audience: M3_OAUTH_CANONICAL_RESOURCE,
              scopes: ['budds.learn.read', 'budds.learn.write'],
              generation: 1,
              status: 'active',
              expiresAt: BASE_TIME + 30 * 24 * 60 * 60 * 1000,
              createdAt: BASE_TIME,
            })
          })
        }

        const pairs: Array<[string, string]> = [
          [CONFORMANCE_FIXTURE_IDS.learningVoidId, encodeM3ExternalId(String(fx.primaryVoidId))],
          [CONFORMANCE_FIXTURE_IDS.secondaryVoidId, encodeM3ExternalId(String(fx.secondaryVoidId))],
          [CONFORMANCE_FIXTURE_IDS.objectiveId, encodeM3ExternalId(String(fx.primaryObjectiveId))],
          [CONFORMANCE_FIXTURE_IDS.sealedObjectiveId, encodeM3ExternalId(String(fx.sealedObjectiveId))],
          [CONFORMANCE_FIXTURE_IDS.t2ObjectiveId, encodeM3ExternalId(String(fx.t2ObjectiveId))],
          [CONFORMANCE_FIXTURE_IDS.guidedSessionId, encodeM3ExternalId(String(fx.guidedSessionId))],
          [CONFORMANCE_FIXTURE_IDS.independentSessionId, encodeM3ExternalId(String(fx.independentSessionId))],
          [CONFORMANCE_FIXTURE_IDS.sealedSessionId, encodeM3ExternalId(String(fx.sealedSessionId))],
          [CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId, encodeM3ExternalId(String(fx.t2SessionId))],
        ]
        toRealId = new Map(pairs)
        toFixtureId = new Map(pairs.map(([fixId, realId]) => [realId, fixId]))
      }

      return {
        lane,
        listTools() {
          return [...BUDDS_HARNESS_MCP_TOOLS]
        },
        reset,
        async invoke<T extends BuddsHarnessMcpToolName>(
          tool: T,
          rawInput: unknown,
          context: { readonly nowMs?: number } = {},
        ): Promise<BuddsHarnessToolInvocationResult<T>> {
          vi.setSystemTime(context.nowMs ?? BASE_TIME)
          const mappedInput = rewriteIds(rawInput, toRealId)

          // Lanes 2 & 3 go end-to-end through the REAL authenticated HTTP bridge!
          if (lane === 'remote_mcp' || lane === 'budds_bridge') {
            const res = await callMcpToolViaBridge(t, tokenDigest, tool, mappedInput, 1)
            if (res.body.error) {
              const errObj = res.body.error as { message: string, data?: { code?: string, retryable?: boolean } }
              return {
                ok: false,
                error: {
                  code: (errObj.data?.code ?? 'invalid_input') as BuddsHarnessMcpError['code'],
                  message: errObj.message,
                  retryable: errObj.data?.retryable ?? false,
                },
              }
            }
            const structured = (res.body.result as { structuredContent: unknown }).structuredContent
            return {
              ok: true,
              data: rewriteIds(structured, toFixtureId) as BuddsHarnessMcpToolOutputMap[T],
            }
          }

          // Lanes 1 & 4 invoke the exact same input validator + registered Convex internal adapters + output validator.
          const validated = validateHarnessMcpToolInput(tool, mappedInput)
          if (!validated.ok) return { ok: false, error: validated.error }

          const baseArgs = { ownerUserId: fx.ownerId, grantId, lane }
          let outcome: { ok: true, data: unknown } | { ok: false, error: BuddsHarnessMcpError }
          switch (tool) {
            case 'budds_start_day':
              outcome = await t.query(internal.learnM3McpTools.internalStartDay, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_get_session_context':
              outcome = await t.mutation(internal.learnM3McpTools.internalGetSessionContext, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_record_hint':
              outcome = await t.mutation(internal.learnM3McpTools.internalRecordHint, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_submit_attempt': {
              const submitInput = validated.data as BuddsHarnessMcpToolInputMap['budds_submit_attempt']
              const prepared = await t.query(internal.learnM3McpTools.internalPrepareSubmitAttemptScoring, {
                ...baseArgs,
                input: submitInput,
              })
              if (prepared.status === 'error') {
                outcome = { ok: false, error: prepared.error }
                break
              }
              let authoritativeCriterionEvaluation: M3AuthoritativeCriterionEvaluation | undefined
              if (
                prepared.status === 'ready'
                && prepared.pinnedContentPublicAuthorityOk
                && !prepared.isNonAnswer
                && !prepared.alreadyAssisted
                && prepared.effectiveProvenance === 'T0'
                && prepared.labPassed
                && prepared.rubricJson !== null
                && prepared.rubricDigest !== null
              ) {
                authoritativeCriterionEvaluation = await scorePreparedM3AttemptWithCertifiedScorer({
                  rubricJson: prepared.rubricJson,
                  rubricDigest: prepared.rubricDigest,
                  objectiveTitle: prepared.objectiveTitle,
                  objectiveCapability: prepared.objectiveCapability,
                  promptText: prepared.promptText,
                  response: submitInput.response,
                  evidence: prepared.evidence,
                })
              }
              outcome = await t.mutation(internal.learnM3McpTools.internalSubmitAttempt, {
                ...baseArgs,
                input: submitInput,
                ...(authoritativeCriterionEvaluation !== undefined ? { authoritativeCriterionEvaluation } : {}),
              })
              break
            }
            case 'budds_log_misconception':
              outcome = await t.mutation(internal.learnM3McpTools.internalLogMisconception, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_save_session_draft':
              outcome = await t.mutation(internal.learnM3McpTools.internalSaveSessionDraft, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_manage_subject':
              outcome = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
            case 'budds_reflow_week':
              outcome = await t.mutation(internal.learnM3McpTools.internalReflowWeek, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
          }

          if (!outcome.ok) return { ok: false, error: outcome.error }
          const outputValid = validateHarnessMcpToolOutput(tool, outcome.data, { canaries: CONFORMANCE_CANARIES })
          if (!outputValid.ok) return { ok: false, error: outputValid.error }
          return {
            ok: true,
            data: rewriteIds(outputValid.data, toFixtureId) as BuddsHarnessMcpToolOutputMap[T],
          }
        },
      }
    }

    const adapters: FourLaneConformanceAdapters = {
      web_open_weight: createRegisteredConvexLaneAdapter('web_open_weight'),
      budds_bridge: createRegisteredConvexLaneAdapter('budds_bridge'),
      remote_mcp: createRegisteredConvexLaneAdapter('remote_mcp'),
      byok_openrouter: createRegisteredConvexLaneAdapter('byok_openrouter'),
    }

    const report = await runFourLaneHarnessConformanceSuite(adapters, {
      canaries: CONFORMANCE_CANARIES,
      nowMs: BASE_TIME,
    })

    expect(report.failures).toEqual([])
    expect(report.passed).toBe(true)
    expect(report.checksRun).toBeGreaterThan(250)
  }, 30_000)

  test('bridge output gate fails closed and never leaks raw payload if a tool adapter emits forbidden #20 fields', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    const payload: M3InternalBridgePayload = {
      operation: 'mcp_rpc',
      tokenDigest: grant.tokenDigest,
      resource: M3_OAUTH_CANONICAL_RESOURCE,
      rpc: {
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: {
          name: 'budds_start_day',
          arguments: { energyMode: 'standard_25' },
        },
      },
    }
    const rawBody = JSON.stringify(payload)
    const timestamp = String(Date.now())
    const signature = await signInternalBridgeRequest(TEST_BRIDGE_SECRET, {
      method: 'POST',
      path: M3_OAUTH_BRIDGE_PATH,
      timestamp,
      rawBody,
    })

    let queryCallIndex = 0
    const forgedActionCtx = {
      runQuery: async (_ref: unknown, queryArgs: unknown) => {
        queryCallIndex += 1
        if (queryCallIndex === 1) {
          return {
            ok: true,
            ownerUserId: fx.ownerId,
            grantId: grant.grantId,
            clientId: grant.clientId,
            lane: 'remote_mcp',
            audience: M3_OAUTH_CANONICAL_RESOURCE,
            scopes: ['budds.learn.read', 'budds.learn.write'],
            generation: 1,
          }
        }
        expect(queryArgs).toBeDefined()
        // Simulate a buggy adapter attempting to return a Learn #20 forbidden field!
        return {
          ok: true,
          data: {
            contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
            lane: 'remote_mcp',
            energyMode: 'standard_25',
            recommendedDurationMinutes: 25,
            briefingSummary: 'Leaked briefing',
            answerKey: 'SECRET_ANSWER_KEY_SHOULD_NEVER_SERIALIZE',
          },
        }
      },
      runMutation: async () => {
        throw new Error('Unexpected mutation')
      },
    } as unknown as ActionCtx

    const response = await handleM3McpBridgeHttpRequest(
      forgedActionCtx,
      new Request(`https://convex.test.invalid${M3_OAUTH_BRIDGE_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
          [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
        },
        body: rawBody,
      }),
    )

    expect(response.status).toBe(200)
    const rawText = await response.text()
    expect(rawText).not.toContain('SECRET_ANSWER_KEY_SHOULD_NEVER_SERIALIZE')
    expect(rawText).not.toContain('Leaked briefing')
    expect(JSON.parse(rawText)).toMatchObject({
      jsonrpc: '2.0',
      id: 77,
      error: {
        code: -32603,
        data: {
          code: 'learn_standard_20_violation',
          retryable: false,
          tool: 'budds_start_day',
          lane: 'remote_mcp',
        },
      },
    })
  })

  test('P1 #1 (Learn #20 / G-03): excludes independent_application_b, guide surfaceRoles, unallowlisted kinds, and rubric/held-out/CJK/symbol/cross-field leaks in budds_get_session_context', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))

    const structuredRubric = JSON.stringify({
      version: LEARN_V2_ASSESSMENT_VERSION,
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Grade the learner strictly on base case termination invariants.',
      passingScorePercent: 80,
      criteria: [
        {
          key: 'base_case_termination_invariant',
          description: 'Must prove finite recursion depth using strict decreasing measure.',
          weightPercent: 100,
        },
      ],
    })
    const heldOutCaseBText = 'HELD_OUT_CASE_B_PROMPT_NEVER_EMIT'
    const retrievalGuideText = 'RETRIEVAL_GUIDE_SECRET_NEVER_EMIT'
    const practiceGuideText = 'PRACTICE_GUIDE_SECRET_NEVER_EMIT'
    const unallowlistedKindText = 'UNALLOWLISTED_KIND_SECRET_NEVER_EMIT'
    const cjkHeldOutPrompt = '秘密评估题目仅限评分参考不可泄露'
    const symbolOnlyHeldOutPrompt = '∑∫∂∇≠≈≡⊕⊗'
    const splitPromptPartA = 'AlphaQuantumLattice'
    const splitPromptPartB = 'OmegaTransferCheck'
    const splitHeldOutPrompt = `${splitPromptPartA} ${splitPromptPartB}`

    await t.run(async (ctx) => {
      await ctx.db.patch(fx.primaryObjectiveId, {
        assessmentContract: structuredRubric,
      })
      await ctx.db.patch(fx.contentId, {
        assessmentRubricSnapshot: structuredRubric,
      })
      // 1. caseRole: 'independent_application_b' masquerading as immediate T2 analogy
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 10,
        kind: 'analogy',
        caseRole: 'independent_application_b',
        content: heldOutCaseBText,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      // 2. surfaceRole: 'retrieval_guide' & 'practice_guide'
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 11,
        kind: 'analogy',
        surfaceRole: 'retrieval_guide',
        content: retrievalGuideText,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 12,
        kind: 'example',
        surfaceRole: 'practice_guide',
        content: practiceGuideText,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      // 3. Unallowlisted block kind (not in SAFE_TEACHING_BLOCK_KINDS)
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 13,
        kind: 'internal_editorial_notes',
        content: unallowlistedKindText,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      // 4. Held-out CJK, symbol-only, and split-phrase prompts
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 14,
        kind: 'independent_application_prompt',
        surfaceRole: 'independent_application_prompt',
        content: cjkHeldOutPrompt,
        releaseBoundary: 'after_application_sealed_and_teach_back_response',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 15,
        kind: 'independent_application_prompt',
        surfaceRole: 'independent_application_prompt',
        content: symbolOnlyHeldOutPrompt,
        releaseBoundary: 'after_application_sealed_and_teach_back_response',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 16,
        kind: 'independent_application_prompt',
        surfaceRole: 'independent_application_prompt',
        content: splitHeldOutPrompt,
        releaseBoundary: 'after_application_sealed_and_teach_back_response',
      })
      // 5. Safe-kind T2 scaffolds echoing structured rubric, CJK held-out, and symbol-only held-out
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 17,
        kind: 'analogy',
        content: 'Remember criterion `base_case_termination_invariant`: Must prove finite recursion depth using strict decreasing measure.',
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 18,
        kind: 'analogy',
        content: `Teaching note echoing CJK: ${cjkHeldOutPrompt}`,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 19,
        kind: 'analogy',
        content: `Symbol overlap test: ${symbolOnlyHeldOutPrompt}`,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
    })

    const res = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
      includePriorDraft: true,
    }, 101)
    expect(res.status).toBe(200)
    const rawJson = JSON.stringify(res.body)
    expect(rawJson).not.toContain(heldOutCaseBText)
    expect(rawJson).not.toContain(retrievalGuideText)
    expect(rawJson).not.toContain(practiceGuideText)
    expect(rawJson).not.toContain(unallowlistedKindText)
    expect(rawJson).not.toContain('base_case_termination_invariant')
    expect(rawJson).not.toContain(cjkHeldOutPrompt)
    expect(rawJson).not.toContain(symbolOnlyHeldOutPrompt)
    // Only the clean original T2 analogy block survives
    const ctxOut = (res.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(ctxOut.t2ExploratoryScaffolds).toHaveLength(1)
    expect(ctxOut.t2ExploratoryScaffolds![0]!.text).toContain('Russian nesting dolls')

    // Now prove cross-field concatenation detection: split the held-out prompt across T2 scaffold + priorDraft
    await t.run(async (ctx) => {
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 20,
        kind: 'analogy',
        content: splitPromptPartA,
        provenanceTier: 'T2_illustrative_synthesis',
        releaseBoundary: 'immediate',
      })
      await ctx.db.insert('learnSessionWorkingState', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId: fx.userId,
        studySessionId: fx.guidedSessionId,
        learningVoidId: fx.primaryVoidId,
        phase: 'guided_practice',
        resumePhase: 'guided_practice',
        draftText: splitPromptPartB,
        draftRevision: 1,
        activeStudySeconds: 60,
        activeStudyMinutes: 1,
        hintTierUsed: 0,
        assistedHelpUsed: false,
        timerState: 'running',
        lastSavedAt: BASE_TIME,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })

    const splitRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
      includePriorDraft: true,
    }, 102)
    expect(splitRes.status).toBe(200)
    const splitOut = (splitRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    // Cross-field concatenation detected -> t2ExploratoryScaffolds suppressed so combined payload NEVER reassembles the held-out prompt!
    expect(splitOut.t2ExploratoryScaffolds).toBeUndefined()
    const combinedVisible = [
      splitOut.objectiveCapability,
      splitOut.learnerBrief.knowledgeSummary,
      splitOut.learnerBrief.supportSummary,
      ...(splitOut.t2ExploratoryScaffolds?.map(s => s.text) ?? []),
      splitOut.priorDraft?.draftText ?? '',
    ].join(' ')
    expect(combinedVisible).not.toContain(splitHeldOutPrompt)
  })

  test('P1 #2 (G-01): suppresses t2ExploratoryScaffolds when sessionContent.publicSourceSnapshotIds pins a canonically withdrawn web snapshot (even with stale cached permitted flag)', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))

    // Before withdrawal: t2ExploratoryScaffolds is emitted cleanly
    const beforeRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 201)
    expect(beforeRes.status).toBe(200)
    const beforeOut = (beforeRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(beforeOut.t2ExploratoryScaffolds).toHaveLength(1)

    // Canonically withdraw the pinned web snapshot WITHOUT touching cached learnSourceSnapshots.rightsStatus ('permitted')!
    const webReprKey = (await sourceRepresentationRightsKey(fx.webSourceUrl))!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webReprKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME + 1_000,
        rightsRevision: 2,
        observationVersion: 2,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME + 1_000,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
      const snap = await ctx.db.get(fx.webSnapshotId)
      expect(snap?.rightsStatus).toBe('permitted')
    })

    const afterRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 202)
    expect(afterRes.status).toBe(200)
    const afterOut = (afterRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(afterOut.t2ExploratoryScaffolds).toBeUndefined()
    expect(JSON.stringify(afterOut)).not.toContain('Russian nesting dolls')
  })

  test('P1 #3 (G-08): 65 historical completed sessions and 65 non-due review clocks do not crowd bounded scans on budds_reflow_week or budds_start_day', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    const DAY_MS = 24 * 60 * 60 * 1000
    await t.run(async (ctx) => {
      // Seed 65 historical completed sessions 30-94 days before BASE_TIME (> maxSessionsPerStatus = 64)
      for (let i = 0; i < 65; i++) {
        const startAt = BASE_TIME - (30 + i) * DAY_MS
        await ctx.db.insert('studySessions', {
          userId: fx.userId,
          studyPlanRevisionId: fx.primaryPlanRevId,
          primaryObjectiveId: fx.primaryObjectiveId,
          status: 'completed',
          revision: 2,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 25 * 60_000,
          timezone: CONFORMANCE_FIXTURE_IDS.timezone,
          placementKind: 'learning',
          effectiveDurationMinutes: 25,
        })
      }

      // Seed 65 retracted/future learnReviewClocks + 1 due scheduled clock (> maxReviewClocks = 64)
      const policyId = await ctx.db.insert('learnReviewClockPolicies', {
        userId: fx.userId,
        policyKey: 'fsrs7_default',
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        libraryPin: LEARN_REVIEW_CLOCK_LIBRARY_PIN,
        algorithm: LEARN_REVIEW_CLOCK_ALGORITHM,
        weightsVersion: 'fsrs7.v1',
        weights: Array.from({ length: 34 }, () => 0.5),
        weightsDigest: 'b'.repeat(64),
        ratingAdapterVersion: 'adapter.v1',
        timePolicyVersion: 'time.v1',
        desiredRetention: 0.9,
        maximumInterval: 36500,
        enableFuzz: false,
        fractionalDays: true,
        enableShortTerm: false,
        learningSteps: [],
        relearningSteps: [],
        graduatingInterval: 1,
        allowModelOverride: true,
        createdAt: BASE_TIME,
      })
      for (let i = 0; i < 65; i++) {
        await ctx.db.insert('learnReviewClocks', {
          userId: fx.userId,
          policyId,
          policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
          targetKind: 'concept_capability',
          targetKey: `historical_clock_${i}`,
          targetRevision: 1,
          evidenceKind: 'concept_assessment',
          clockRevision: 1,
          resetEpoch: 0,
          initializationProvenance: 'prospective_new',
          pinnedTimezone: CONFORMANCE_FIXTURE_IDS.timezone,
          stability: 5,
          stabilityFast: 5,
          difficulty: 5,
          state: 'review',
          scheduleStatus: i < 40 ? 'retracted' : 'scheduled',
          lastReviewAtUtcMs: BASE_TIME - 10 * DAY_MS,
          dueAtUtcMs: i < 40 ? null : BASE_TIME + (i + 1) * DAY_MS,
          reps: 2,
          lapses: 0,
          scheduledDays: 10,
          step: null,
          lastEventSequence: 1,
          createdAt: BASE_TIME - 20 * DAY_MS,
          updatedAt: BASE_TIME - 10 * DAY_MS,
        })
      }
      await ctx.db.insert('learnReviewClocks', {
        userId: fx.userId,
        policyId,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        targetKind: 'concept_capability',
        targetKey: 'due_clock_active',
        targetRevision: 1,
        evidenceKind: 'concept_assessment',
        clockRevision: 1,
        resetEpoch: 0,
        initializationProvenance: 'prospective_new',
        pinnedTimezone: CONFORMANCE_FIXTURE_IDS.timezone,
        stability: 3,
        stabilityFast: 3,
        difficulty: 5,
        state: 'review',
        scheduleStatus: 'scheduled',
        lastReviewAtUtcMs: BASE_TIME - 5 * DAY_MS,
        dueAtUtcMs: BASE_TIME - 60_000,
        reps: 1,
        lapses: 0,
        scheduledDays: 5,
        step: null,
        lastEventSequence: 1,
        createdAt: BASE_TIME - 5 * DAY_MS,
        updatedAt: BASE_TIME - 5 * DAY_MS,
      })
    })

    // budds_start_day succeeds without bounded_query_overflow and counts the 1 due clock
    const startDayRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 301)
    expect(startDayRes.status).toBe(200)
    const startDayOut = (startDayRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_start_day'] }).structuredContent
    expect(startDayOut.overdueFsrs7ReviewsCount).toBeGreaterThanOrEqual(1)

    // budds_reflow_week (preview + accept) succeeds cleanly without bounded_query_overflow!
    const previewRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 302)
    expect(previewRes.status).toBe(200)
    const previewOut = (previewRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewOut.mode).toBe('preview')
    expect(previewOut.committed).toBe(false)
    expect(previewOut.changes.some(c => c.changeKind === 'moved')).toBe(true)

    const acceptRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_hist_reflow_ac1',
      previewRevision: previewOut.previewRevision,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 303)
    expect(acceptRes.status).toBe(200)
    const acceptOut = (acceptRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'accept' }> }).structuredContent
    expect(acceptOut.committed).toBe(true)
    expect(acceptOut.acceptedPreviewRevision).toBe(previewOut.previewRevision)
  })

  test('P2-low polish: readinessAttemptId lifecycle, draft effectiveSeconds + sealed refusal, cross-kind approval pruning, and bridge 401/403 authority mapping', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))
    const sealedExtId = encodeM3ExternalId(String(fx.sealedSessionId))

    // 1. budds_submit_attempt readinessAttemptId: pass -> fail clears -> subsequent pass refreshes
    stubCertifiedM3MasteryScorer()
    const pass1 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_readiness_p1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'Every recursive function requires a terminating base case and strictly smaller subproblem.',
      confidence: 5,
    }, 401)
    expect(pass1.status).toBe(200)
    const pass1Out = (pass1.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(pass1Out.awardsMastery).toBe(true)

    const masteryAfterPass1 = await t.run(ctx =>
      ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', fx.userId)).collect(),
    )
    expect(masteryAfterPass1).toHaveLength(1)
    const attempt1Id = masteryAfterPass1[0]!.readinessAttemptId
    expect(attempt1Id).toBeDefined()

    const fail2 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_readiness_f2',
      studySessionId: indepExtId,
      expectedSessionRevision: 2,
      expectedAssessmentRevision: 1,
      response: 'short',
      confidence: 2,
    }, 402)
    expect(fail2.status).toBe(200)
    const fail2Out = (fail2.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(fail2Out.updatedMasteryRung).toBe('needs_review')

    const masteryAfterFail2 = await t.run(ctx => ctx.db.get(masteryAfterPass1[0]!._id))
    expect(masteryAfterFail2?.state).toBe('needs_review')
    expect(masteryAfterFail2?.readinessAttemptId).toBeUndefined()

    const pass3 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_readiness_p3',
      studySessionId: indepExtId,
      expectedSessionRevision: 3,
      expectedAssessmentRevision: 1,
      response: 'Base case stops infinite recursion and each recursive step reduces the input size monotonically.',
      confidence: 5,
    }, 403)
    expect(pass3.status).toBe(200)
    const masteryAfterPass3 = await t.run(ctx => ctx.db.get(masteryAfterPass1[0]!._id))
    expect(masteryAfterPass3?.state).toBe('independent')
    expect(masteryAfterPass3?.readinessAttemptId).toBeDefined()
    expect(masteryAfterPass3?.readinessAttemptId).not.toBe(attempt1Id)

    // 2. budds_save_session_draft: refuses sealed sessions before revision increment & returns monotonic effectiveSeconds
    const sealedDraft = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_save_session_draft', {
      idempotencyKey: 'idem_sealed_draft_1',
      studySessionId: sealedExtId,
      expectedSessionRevision: 1,
      phase: 'guided_practice',
      draftText: 'Should be blocked on sealed check',
      activeStudySeconds: 60,
    }, 404)
    expect(sealedDraft.status).toBe(200)
    expect(sealedDraft.body.error).toMatchObject({ data: { code: 'sealed_assessment_in_app_required' } })
    const sealedRowAfter = await t.run(ctx => ctx.db.get(fx.sealedSessionId))
    expect(sealedRowAfter?.revision).toBe(1)

    const draftHi = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_save_session_draft', {
      idempotencyKey: 'idem_mono_draft_hi',
      studySessionId: guidedExtId,
      expectedSessionRevision: 1,
      phase: 'guided_practice',
      draftText: 'First draft at 240s',
      activeStudySeconds: 240,
    }, 405)
    expect(draftHi.status).toBe(200)
    const draftLo = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_save_session_draft', {
      idempotencyKey: 'idem_mono_draft_lo',
      studySessionId: guidedExtId,
      expectedSessionRevision: 2,
      phase: 'guided_practice',
      draftText: 'Second draft with lower client timer',
      activeStudySeconds: 30,
    }, 406)
    expect(draftLo.status).toBe(200)
    const draftLoOut = (draftLo.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_save_session_draft'] }).structuredContent
    expect(draftLoOut.activeStudySeconds).toBe(240)

    // 3. Cross-kind / rotated-grant approval pruning: 32 stale approvals from other kind/grant must not crowd maxOwnerApprovals
    await t.run(async (ctx) => {
      for (let i = 0; i < M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals; i++) {
        await ctx.db.insert('learnM3HarnessApprovals', {
          userId: fx.ownerId,
          grantId: `rotated_grant_${i}`,
          kind: i % 2 === 0 ? 'reflow_preview' : 'subject_confirmation',
          approvalDigest: `stale_digest_${i}_${'a'.repeat(40)}`,
          previewRevision: i + 1,
          lane: 'remote_mcp',
          action: i % 2 === 0 ? `reflow_week:${CONFORMANCE_FIXTURE_IDS.weekStartLocalDate}` : 'pause',
          canonicalPayloadDigest: 'c'.repeat(64),
          status: i % 3 === 0 ? 'consumed' : 'expired',
          expiresAt: BASE_TIME - 1_000,
          createdAt: BASE_TIME - 60_000,
        })
      }
    })

    const proposeAfterStale = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_prune_subj_01',
      stage: 'propose',
      action: 'pause',
      learningVoidId: encodeM3ExternalId(String(fx.secondaryVoidId)),
    }, 407)
    expect(proposeAfterStale.status).toBe(200)
    const proposeOut = (proposeAfterStale.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_manage_subject'] }).structuredContent
    expect(proposeOut.stage).toBe('propose')

    // Refill 31 stale subject_confirmation rows (total 32 with the 1 pending above) and verify reflow preview also prunes across kinds/grants!
    await t.run(async (ctx) => {
      for (let i = 0; i < M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals - 1; i++) {
        await ctx.db.insert('learnM3HarnessApprovals', {
          userId: fx.ownerId,
          grantId: `other_grant_${i}`,
          kind: 'subject_confirmation',
          approvalDigest: `stale_subj_${i}_${'b'.repeat(40)}`,
          lane: 'remote_mcp',
          action: 'pause',
          canonicalPayloadDigest: 'd'.repeat(64),
          status: 'consumed',
          expiresAt: BASE_TIME + 60_000,
          createdAt: BASE_TIME - 10_000,
        })
      }
    })

    const previewAfterStale = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 408)
    expect(previewAfterStale.status).toBe(200)
    const previewStaleOut = (previewAfterStale.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewStaleOut.mode).toBe('preview')

    // 4. Bridge error mapping: revoked Learn V2 entitlement -> HTTP 403, plus direct catch-block
    //    mapping for M3HarnessAuthorityError ('account_tombstoned' / 'owner_not_found' / 'resource_access_denied')
    //    and LearnAccessError -> HTTP 401/403 (never 500 server_error).
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.ownerId, {
        learnV2Entitlement: { enabled: false, updatedAt: BASE_TIME + 2_000 },
      })
    })
    const deniedRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 409)
    expect(deniedRes.status).toBe(403)
    expect(deniedRes.body).toMatchObject({ error: { code: -32003, data: { code: 'access_denied' } } })

    const authorityCases: Array<{
      readonly error: Error
      readonly expectedStatus: number
      readonly expectedError: string
    }> = [
      {
        error: Object.assign(new Error('Account deletion is active or completed'), {
          name: 'M3HarnessAuthorityError',
          code: 'account_tombstoned',
        }),
        expectedStatus: 401,
        expectedError: 'invalid_token',
      },
      {
        error: new Error('Uncaught M3HarnessAuthorityError: Account deletion is active or completed'),
        expectedStatus: 401,
        expectedError: 'invalid_token',
      },
      {
        error: Object.assign(new Error('Owner user record is required for M3 harness writes'), {
          name: 'M3HarnessAuthorityError',
          code: 'owner_not_found',
        }),
        expectedStatus: 401,
        expectedError: 'invalid_token',
      },
      {
        error: Object.assign(new Error('Owner user record is required for M2 writes'), {
          name: 'LearnAccessError',
        }),
        expectedStatus: 401,
        expectedError: 'invalid_token',
      },
      {
        error: Object.assign(new Error('Learn V2 access denied'), {
          name: 'M3HarnessAuthorityError',
          code: 'resource_access_denied',
        }),
        expectedStatus: 403,
        expectedError: 'access_denied',
      },
      {
        error: Object.assign(new Error('Tutor assistance is unavailable'), {
          name: 'LearnAccessError',
        }),
        expectedStatus: 403,
        expectedError: 'access_denied',
      },
    ]

    for (const [idx, testCase] of authorityCases.entries()) {
      const payload: M3InternalBridgePayload = {
        operation: 'mcp_rpc',
        tokenDigest: grant.tokenDigest,
        resource: M3_OAUTH_CANONICAL_RESOURCE,
        rpc: {
          jsonrpc: '2.0',
          id: 410 + idx,
          method: 'tools/call',
          params: {
            name: 'budds_start_day',
            arguments: {},
          },
        },
      }
      const rawBody = JSON.stringify(payload)
      const timestamp = String(Date.now())
      const signature = await signInternalBridgeRequest(TEST_BRIDGE_SECRET, {
        method: 'POST',
        path: M3_OAUTH_BRIDGE_PATH,
        timestamp,
        rawBody,
      })
      let queryStep = 0
      const stubCtx = {
        runQuery: async () => {
          queryStep += 1
          if (queryStep === 1) {
            return {
              ok: true,
              ownerUserId: fx.ownerId,
              grantId: grant.grantId,
              clientId: grant.clientId,
              lane: 'remote_mcp',
              audience: M3_OAUTH_CANONICAL_RESOURCE,
              scopes: ['budds.learn.read', 'budds.learn.write'],
              generation: 1,
            }
          }
          throw testCase.error
        },
        runMutation: async () => {
          throw testCase.error
        },
      } as unknown as ActionCtx

      const errRes = await handleM3McpBridgeHttpRequest(
        stubCtx,
        new Request(`https://convex.test.invalid${M3_OAUTH_BRIDGE_PATH}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [M3_OAUTH_BRIDGE_TIMESTAMP_HEADER]: timestamp,
            [M3_OAUTH_BRIDGE_SIGNATURE_HEADER]: signature,
          },
          body: rawBody,
        }),
      )
      expect(errRes.status).toBe(testCase.expectedStatus)
      expect(await errRes.json()).toMatchObject({ error: testCase.expectedError })
    }
  })

  test('Stage 0 re-check: enforces held-out #20 isolation even when publicAuthority fails and bounds mid-week reflow against next-week occupied sessions', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { missedSession: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    // 1. Canonically withdraw the pinned web snapshot so publicAuthority.ok === false,
    //    while sessionContentBlocks contains a held-out block overlapping priorDraft.
    const heldOutSecretPhrase = 'Compute exact Bayesian posterior calibration under conjugate prior shift'
    const webReprKey = (await sourceRepresentationRightsKey(fx.webSourceUrl))!
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.contentId, {
        publicSourceSnapshotIds: [fx.webSnapshotId],
        publicSourceAuditStatus: 'web_tracked',
      })
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webReprKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME + 1_000,
        rightsRevision: 2,
        observationVersion: 2,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME + 1_000,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 99,
        kind: 'guide',
        caseRole: 'independent_application_b',
        surfaceRole: 'retrieval_guide',
        releaseBoundary: 'immediate',
        provenanceTier: 'T2_illustrative_synthesis',
        content: heldOutSecretPhrase,
      })
      await ctx.db.insert('learnSessionWorkingState', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId: fx.userId,
        studySessionId: fx.guidedSessionId,
        learningVoidId: fx.primaryVoidId,
        phase: 'guided_practice',
        resumePhase: 'guided_practice',
        draftText: `My notes mention ${heldOutSecretPhrase} verbatim`,
        draftRevision: 1,
        activeStudySeconds: 90,
        activeStudyMinutes: 2,
        hintTierUsed: 0,
        assistedHelpUsed: false,
        timerState: 'running',
        lastSavedAt: BASE_TIME,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    })

    const ctxRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: encodeM3ExternalId(String(fx.guidedSessionId)),
      includePriorDraft: true,
    }, 501)
    expect(ctxRes.status).toBe(200)
    // Must suppress T2 scaffolds (proving publicAuthority.ok === false triggered) AND never leak heldOutSecretPhrase!
    const ctxOut = (ctxRes.body.result as {
      structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context']
    }).structuredContent
    expect(ctxOut.t2ExploratoryScaffolds).toBeUndefined()
    expect(JSON.stringify(ctxRes.body)).not.toContain(heldOutSecretPhrase)

    // 2. Mid-week Wednesday reflow (2026-12-16) with a next-week Monday (2026-12-21) occupied session
    //    in [weekEndMs, now + 7d): reflow must load next-week occupied intervals and never overlap them.
    const wednesdayNow = Date.parse('2026-12-16T18:00:00Z')
    const nextMondaySlotStart = Date.parse('2026-12-21T14:00:00Z')
    const nextMondaySlotEnd = Date.parse('2026-12-21T15:00:00Z')
    await t.run(async (ctx) => {
      const profiles = await ctx.db
        .query('learnWeeklyAvailabilityProfiles')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      expect(profiles.length).toBeGreaterThan(0)
      for (const p of profiles) {
        await ctx.db.patch(p._id, {
          timezone: 'UTC',
          weeklyMinutesCap: 60,
          dailyWindows: [{ weekday: 1, start: '14:00', end: '15:00' }],
        })
      }
      const existingGuided = await ctx.db.get(fx.guidedSessionId)
      const { _id: _omitId, _creationTime: _omitTime, ...baseSession } = existingGuided!
      await ctx.db.insert('studySessions', {
        ...baseSession,
        timezone: 'UTC',
        status: 'planned',
        scheduledStartAt: nextMondaySlotStart,
        scheduledEndAt: nextMondaySlotEnd,
        revision: 1,
      })
    })

    vi.useFakeTimers()
    vi.setSystemTime(wednesdayNow)
    try {
      const wedGrant = await issueAccessTokenDigest(t, USER_A, 'claude')
      const reflowRes = await callMcpToolViaBridge(t, wedGrant.tokenDigest, 'budds_reflow_week', {
        mode: 'preview',
        weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
      }, 502)
      expect(reflowRes.status).toBe(200)
      const reflowOut = (reflowRes.body.result as {
        structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>
      }).structuredContent
      // The missed session MUST NOT be double-booked onto next Monday 2026-12-21!
      const movedToOccupiedMonday = reflowOut.changes.filter(
        c => c.changeKind === 'moved' && c.toLocalDate === '2026-12-21',
      )
      expect(movedToOccupiedMonday).toHaveLength(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('Astra P1 #1 (ADR-0006 / ADR-0009 / G-01): authoritative rubric scoring rejects "I don\'t know", verifies pinned sessionContent live authority, and schedules via real FSRS-7 clocks', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // 1. Seed a real FSRS-7 review clock mapped to primaryObjectiveId via learnConceptMappings
    const DAY_MS = 24 * 60 * 60 * 1000
    const { clockId } = await t.run(async (ctx) => {
      const conceptId = await ctx.db.insert('learnConcepts', {
        userId: fx.userId,
        conceptKey: 'concept_recursion_base_cases',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'Recursive base cases',
        aliases: [],
        canonicalDefinition: 'Base cases that terminate recursive call stacks.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: `sha256:${'1'.repeat(64)}`,
        createdAt: BASE_TIME - 14 * DAY_MS,
        updatedAt: BASE_TIME - 14 * DAY_MS,
      })
      const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
        userId: fx.userId,
        conceptId,
        capabilityKey: 'cap_recursion_base_cases',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        operation: 'Identify terminating base cases in recursive functions',
        coverageSummary: 'Covers base case identification and recursive stack termination.',
        exclusions: [],
        depth: 'working',
        assumptionsContext: 'Standard recursive functions',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        responseRequirement: 'short_text',
        scoringDemandDigest: `sha256:${'9'.repeat(64)}`,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['base-case-condition', 'recursion-termination'],
        demandDigest: `sha256:${'2'.repeat(64)}`,
        createdAt: BASE_TIME - 14 * DAY_MS,
      })
      await ctx.db.insert('learnConceptMappings', {
        userId: fx.userId,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${String(fx.primaryObjectiveId)}`,
        subjectRevision: 1,
        subjectDigest: `sha256:${'3'.repeat(64)}`,
        learningVoidId: fx.primaryVoidId,
        blueprintRevisionId: fx.primaryBpRevId,
        objectiveId: fx.primaryObjectiveId,
        conceptId,
        conceptRevision: 1,
        capabilityId,
        capabilityDemandDigest: `sha256:${'2'.repeat(64)}`,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['base-case-condition', 'recursion-termination'],
        lastEventSequence: 1,
        createdAt: BASE_TIME - 14 * DAY_MS,
        updatedAt: BASE_TIME - 14 * DAY_MS,
      })
      const policyId = await ctx.db.insert('learnReviewClockPolicies', {
        userId: fx.userId,
        policyKey: `fsrs7:${LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION}:${FSRS7_DEFAULT_WEIGHTS_DIGEST}`,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        libraryPin: LEARN_REVIEW_CLOCK_LIBRARY_PIN,
        algorithm: LEARN_REVIEW_CLOCK_ALGORITHM,
        weightsVersion: 'fsrs7.defaults.v1',
        weights: [...FSRS7_DEFAULT_WEIGHTS],
        weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
        ratingAdapterVersion: 'fsrs7.rating.v1',
        timePolicyVersion: 'fsrs7.time.v1',
        desiredRetention: 0.9,
        maximumInterval: 36500,
        enableFuzz: false,
        fractionalDays: true,
        enableShortTerm: false,
        learningSteps: [],
        relearningSteps: [],
        graduatingInterval: 1,
        allowModelOverride: true,
        createdAt: BASE_TIME - 14 * DAY_MS,
      })
      const initial = initializeReviewClock({ initializedAtUtcMs: BASE_TIME - 10 * DAY_MS })
      const firstStep = advanceReviewClock(initial, {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_TIME - 10 * DAY_MS,
      }).nextClock
      const secondStep = advanceReviewClock(firstStep, {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_TIME - 5 * DAY_MS,
      }).nextClock
      const insertedClockId = await ctx.db.insert('learnReviewClocks', {
        userId: fx.userId,
        policyId,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        targetKind: 'concept_capability',
        targetKey: buildConceptCapabilityTargetKey(conceptId, capabilityId),
        targetRevision: 1,
        evidenceKind: 'concept_assessment',
        conceptId,
        capabilityId,
        clockRevision: 2,
        resetEpoch: 0,
        initializationProvenance: 'prospective_new',
        pinnedTimezone: CONFORMANCE_FIXTURE_IDS.timezone,
        stability: secondStep.stability,
        stabilityFast: secondStep.stabilityFast,
        difficulty: secondStep.difficulty,
        state: 'review',
        scheduleStatus: 'scheduled',
        lastReviewAtUtcMs: secondStep.lastReviewAtUtcMs,
        dueAtUtcMs: secondStep.dueAtUtcMs,
        reps: secondStep.reps,
        lapses: secondStep.lapses,
        scheduledDays: secondStep.scheduledDays,
        step: secondStep.step,
        lastEventSequence: 2,
        createdAt: BASE_TIME - 10 * DAY_MS,
        updatedAt: BASE_TIME - 5 * DAY_MS,
      })
      return { clockId: insertedClockId }
    })

    // 2. Paired differential control: submitting "I don't know" (12 chars!) MUST FAIL (< 80, awardsMastery=false, no independent promotion!)
    const scorerFetch = stubCertifiedM3MasteryScorer()
    const nonAnswerRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_p1_non_answer1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: "I don't know",
      confidence: 1,
      provenanceBasis: 'T0',
    }, 601)
    expect(nonAnswerRes.status).toBe(200)
    const nonAnswerOut = (nonAnswerRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', nonAnswerOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(nonAnswerOut.awardsMastery).toBe(false)
    expect(nonAnswerOut.satisfiesT0Mastery).toBe(false)
    expect(nonAnswerOut.updatedMasteryRung).not.toBe('independent')
    expect(nonAnswerOut.updatedMasteryRung).toBe('needs_review')
    // Must never echo rubric criterion keys or descriptions (#20)
    expect(nonAnswerOut.disclosurePermittedFeedback).not.toContain('base-case-condition')
    expect(nonAnswerOut.disclosurePermittedFeedback).not.toContain('recursion-termination')

    const nonAnswerAttempt = await t.run(async (ctx) => {
      const attempts = await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      return { attempt: attempts[0]!, record: records[0]! }
    })
    expect(nonAnswerAttempt.attempt.serverScorePercent).toBeLessThan(LEARN_V2_MASTERY_THRESHOLD)
    expect(nonAnswerAttempt.attempt.allEssentialCriteriaMet).toBe(false)
    expect(nonAnswerAttempt.record.state).not.toBe('independent')
    // Non-answer pre-filter rejects before making any outbound scorer call
    expect(scorerFetch).toHaveBeenCalledTimes(0)

    // 3. Paired differential variant: substantive answer addressing essential criteria passes AND matches real FSRS-7 due date!
    const expectedFsrsBefore = await t.run(async (ctx) => {
      const clockDoc = (await ctx.db.get(clockId))!
      const advanced = advanceReviewClock(toFsrs7ClockState(clockDoc, BASE_TIME), {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_TIME,
      })
      return localDateAtInstant(advanced.nextClock.dueAtUtcMs, CONFORMANCE_FIXTURE_IDS.timezone)
    })

    const substantiveRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_p1_substantive1',
      studySessionId: indepExtId,
      expectedSessionRevision: nonAnswerOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 602)
    expect(substantiveRes.status).toBe(200)
    const substantiveOut = (substantiveRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', substantiveOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(substantiveOut.awardsMastery).toBe(true)
    expect(substantiveOut.satisfiesT0Mastery).toBe(true)
    expect(substantiveOut.updatedMasteryRung).toBe('independent')
    // Must match real FSRS-7 scheduling state (NOT hardcoded +3d = 2026-12-17!)
    expect(substantiveOut.nextFsrs7ReviewDate).toBe(expectedFsrsBefore)
    expect(substantiveOut.nextFsrs7ReviewDate).not.toBe('2026-12-17')

    // 4. Advance the linked learnReviewClocks row and prove nextFsrs7ReviewDate tracks the updated FSRS-7 clock!
    const expectedFsrsAfterAdvance = await t.run(async (ctx) => {
      const clockDoc = (await ctx.db.get(clockId))!
      const step3 = advanceReviewClock(toFsrs7ClockState(clockDoc, BASE_TIME), {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_TIME,
      }).nextClock
      await ctx.db.patch(clockId, {
        stability: step3.stability,
        stabilityFast: step3.stabilityFast,
        difficulty: step3.difficulty,
        lastReviewAtUtcMs: step3.lastReviewAtUtcMs,
        dueAtUtcMs: step3.dueAtUtcMs,
        reps: step3.reps,
        lapses: step3.lapses,
        scheduledDays: step3.scheduledDays,
        clockRevision: clockDoc.clockRevision + 1,
        updatedAt: BASE_TIME,
      })
      const updatedDoc = (await ctx.db.get(clockId))!
      const step4 = advanceReviewClock(toFsrs7ClockState(updatedDoc, BASE_TIME + DAY_MS), {
        grade: FSRS7_GRADES.Good,
        reviewedAtUtcMs: BASE_TIME + DAY_MS,
      })
      return localDateAtInstant(step4.nextClock.dueAtUtcMs, CONFORMANCE_FIXTURE_IDS.timezone)
    })

    vi.setSystemTime(BASE_TIME + DAY_MS)
    const grantDay2 = await issueAccessTokenDigest(t, USER_A, 'claude')
    const afterAdvanceRes = await callMcpToolViaBridge(t, grantDay2.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_p1_fsrs_adv_01',
      studySessionId: indepExtId,
      expectedSessionRevision: substantiveOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'A terminating base case stops recursion so the call stack unwinds safely.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 603)
    expect(afterAdvanceRes.status).toBe(200)
    const afterAdvanceOut = (afterAdvanceRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(afterAdvanceOut.awardsMastery).toBe(true)
    expect(afterAdvanceOut.nextFsrs7ReviewDate).toBe(expectedFsrsAfterAdvance)
    expect(afterAdvanceOut.nextFsrs7ReviewDate).not.toBe(expectedFsrsBefore)

    // 5. Withdraw the pinned sessionContent web dependency while folderSnapshotId STILL remains permitted ->
    //    MUST force awardsMastery=false and downgrade provenanceTier to T2!
    const webReprKey = (await sourceRepresentationRightsKey(fx.webSourceUrl))!
    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webReprKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME + DAY_MS + 1_000,
        rightsRevision: 3,
        observationVersion: 3,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME + DAY_MS + 1_000,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
      // Confirm separate folder snapshot is STILL clean & permitted!
      const folderSnap = await ctx.db.get(fx.folderSnapshotId)
      expect(folderSnap?.rightsStatus).toBe('permitted')
      expect(folderSnap?.evidencePurgedAt).toBeUndefined()
    })

    const withdrawnPinnedRes = await callMcpToolViaBridge(t, grantDay2.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_p1_pinned_wd1',
      studySessionId: indepExtId,
      expectedSessionRevision: afterAdvanceOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'The base case condition terminates recursion and stops the call stack.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 604)
    expect(withdrawnPinnedRes.status).toBe(200)
    const withdrawnPinnedOut = (withdrawnPinnedRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(withdrawnPinnedOut.provenanceTier).toBe('T2')
    expect(withdrawnPinnedOut.awardsMastery).toBe(false)
    expect(withdrawnPinnedOut.satisfiesT0Mastery).toBe(false)
  })

  test('Astra P1 #2: budds_get_session_context pins startedSessionContentId & revision for Web/Mobile getSessionContent continuation and never leaves withdrawn/unready sessions pinless in_progress', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    // Align blueprint & study plan revision statuses to canonical Learn V2 'accepted' and seed a claim+support
    // (matching real published sessionContent) so Web/Mobile getSessionContent continuation runs end-to-end.
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.primaryBpRevId, { status: 'accepted' })
      await ctx.db.patch(fx.primaryPlanRevId, { status: 'accepted', blueprintRecordRevision: 1 })
      const folderDocs = await ctx.db
        .query('documents')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      for (const doc of folderDocs) {
        await ctx.db.patch(doc._id, {
          contentHash: 'f'.repeat(64),
          sourceRevision: 'v1',
        })
      }
      const folderExcerpts = await ctx.db
        .query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
          q.eq('userId', fx.userId).eq('sourceSnapshotId', fx.folderSnapshotId).eq('evidencePurgedAt', undefined))
        .collect()
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: fx.userId,
        sessionContentId: fx.contentId,
        order: 1,
        claim: 'Recursive routines halt when they reach their terminating condition.',
        provenanceTier: 'T0_accepted_evidence',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: fx.userId,
        sessionContentClaimId: claimId,
        sourceSnapshotId: fx.folderSnapshotId,
        sourceExcerptId: folderExcerpts[0]!._id,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
    })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))

    // 1. Admit ready session via budds_get_session_context
    const ctxRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 701)
    expect(ctxRes.status).toBe(200)
    const ctxOut = (ctxRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    expect(ctxOut.sessionRevision).toBe(2)

    const admitted = await t.run(async ctx => await ctx.db.get(fx.guidedSessionId))
    expect(admitted?.status).toBe('in_progress')
    expect(admitted?.startedSessionContentId).toBe(fx.contentId)
    expect(admitted?.startedSessionContentRevision).toBe(1)
    expect(admitted?.revision).toBe(2)

    // 2. Call the REAL registered Web/Mobile continuation endpoint api.learnV2SessionContent.getSessionContent
    const webContinuation = await t.withIdentity(USER_A).query(api.learnV2SessionContent.getSessionContent, {
      studySessionId: fx.guidedSessionId,
    })
    expect(webContinuation).not.toBeNull()
    expect(webContinuation).toMatchObject({
      _id: fx.contentId,
      studySessionId: fx.guidedSessionId,
      revision: 1,
      status: 'published',
    })

    // 3. Create a second ready session with a canonically withdrawn web snapshot in its sessionContent ->
    //    budds_get_session_context MUST NOT transition it to pinless in_progress!
    const withdrawnSessionId = await t.run(async (ctx) => {
      const sId = await ctx.db.insert('studySessions', {
        userId: fx.userId,
        studyPlanRevisionId: fx.primaryPlanRevId,
        primaryObjectiveId: fx.primaryObjectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: BASE_TIME + 5 * 60 * 60 * 1000,
        scheduledEndAt: BASE_TIME + 5 * 60 * 60 * 1000 + 25 * 60_000,
        timezone: CONFORMANCE_FIXTURE_IDS.timezone,
        placementKind: 'learning',
        effectiveDurationMinutes: 25,
      })
      await ctx.db.insert('sessionContent', {
        userId: fx.userId,
        studySessionId: sId,
        studyPlanRevisionId: fx.primaryPlanRevId,
        blueprintRevisionId: fx.primaryBpRevId,
        objectiveId: fx.primaryObjectiveId,
        revision: 1,
        status: 'published',
        publicSourceSnapshotIds: [fx.webSnapshotId],
        publicSourceAuditStatus: 'web_tracked',
        createdAt: BASE_TIME,
        publishedAt: BASE_TIME,
      })
      const webReprKey = (await sourceRepresentationRightsKey(fx.webSourceUrl))!
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webReprKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME + 1_000,
        rightsRevision: 4,
        observationVersion: 4,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME + 1_000,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
      return sId
    })

    const wdCtxRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: encodeM3ExternalId(String(withdrawnSessionId)),
    }, 702)
    expect(wdCtxRes.status).toBe(200)
    const wdSessionAfter = await t.run(async ctx => await ctx.db.get(withdrawnSessionId))
    expect(wdSessionAfter?.status).toBe('ready')
    expect(wdSessionAfter?.startedSessionContentId).toBeUndefined()
    expect(wdSessionAfter?.startedSessionContentRevision).toBeUndefined()
    expect(wdSessionAfter?.revision).toBe(1)
  }, 45_000)

  test('Astra P2 #3: budds_reflow_week issues strictly monotonic non-reused previewRevision across replacements and binds accept to exact scheduled intervals', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { missedSession: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    // 1. Preview A -> previewRevision: 1
    const previewARes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 801)
    expect(previewARes.status).toBe(200)
    const previewA = (previewARes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA.previewRevision).toBe(1)

    // 2. Change schedule and run Preview B -> MUST receive previewRevision: 2 (NEVER reuse 1!)
    await t.run(async (ctx) => {
      await ctx.db.patch(fx.missedSessionId, { revision: 2 })
    })
    const previewBRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 802)
    expect(previewBRes.status).toBe(200)
    const previewB = (previewBRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewB.previewRevision).toBe(2)

    // 3. Attempting accept with superseded previewRevision: 1 MUST fail closed with preview_revision_mismatch!
    const acceptRev1 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_p2_reflow_old1',
      previewRevision: 1,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 803)
    expect(acceptRev1.status).toBe(200)
    expect(acceptRev1.body.error).toMatchObject({ data: { code: 'preview_revision_mismatch' } })

    // 4. Changing ONLY dailyWindows time-of-day (same toLocalDate, DIFFERENT exact scheduled interval!)
    //    must reject accept of previewRevision: 2 with preview_revision_mismatch!
    await t.run(async (ctx) => {
      const profiles = await ctx.db
        .query('learnWeeklyAvailabilityProfiles')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      for (const p of profiles) {
        await ctx.db.patch(p._id, {
          dailyWindows: [
            { weekday: 1, start: '19:30', end: '20:30' },
            { weekday: 2, start: '19:30', end: '20:30' },
            { weekday: 3, start: '19:30', end: '20:30' },
            { weekday: 4, start: '19:30', end: '20:30' },
            { weekday: 5, start: '19:30', end: '20:30' },
          ],
        })
      }
    })
    const acceptMovedInterval = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_p2_reflow_int2',
      previewRevision: 2,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 804)
    expect(acceptMovedInterval.status).toBe(200)
    expect(acceptMovedInterval.body.error).toMatchObject({ data: { code: 'preview_revision_mismatch' } })

    // 5. Preview C -> previewRevision: 3, then accept with previewRevision: 3 succeeds cleanly!
    const previewCRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 805)
    expect(previewCRes.status).toBe(200)
    const previewC = (previewCRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewC.previewRevision).toBe(3)

    const acceptRev3 = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_p2_reflow_ok03',
      previewRevision: 3,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 806)
    expect(acceptRev3.status).toBe(200)
    const acceptRev3Out = (acceptRev3.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'accept' }> }).structuredContent
    expect(acceptRev3Out.committed).toBe(true)
    expect(acceptRev3Out.acceptedPreviewRevision).toBe(3)
  })

  test('Astra P2 #4: budds_reflow_week guarantees 1-to-1 bounds parity between preview changes and committed patches (never mutating unshown sessions)', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { missedSession: false })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')

    // Give wide daily windows + weekly cap so computeGuiltFreeMissedSessionReflow schedules > 64 sessions
    const candidateIds: Id<'studySessions'>[] = []
    await t.run(async (ctx) => {
      const profiles = await ctx.db
        .query('learnWeeklyAvailabilityProfiles')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      for (const p of profiles) {
        await ctx.db.patch(p._id, {
          timezone: 'UTC',
          weeklyMinutesCap: 2400,
          minRestMinutes: 5,
          dailyWindows: [
            { weekday: 1, start: '08:00', end: '22:00' },
            { weekday: 2, start: '08:00', end: '22:00' },
            { weekday: 3, start: '08:00', end: '22:00' },
            { weekday: 4, start: '08:00', end: '22:00' },
            { weekday: 5, start: '08:00', end: '22:00' },
            { weekday: 6, start: '08:00', end: '22:00' },
            { weekday: 7, start: '08:00', end: '22:00' },
          ],
        })
      }
      // Delete default overdue missedSessionId so candidateIds are the exact 68 reflowable sessions
      // (35 missed + 33 needs_reschedule: each status <= maxSessionsPerStatus = 64 while total > maxReflowChanges = 64!)
      await ctx.db.delete(fx.missedSessionId)
      for (let i = 0; i < 68; i++) {
        const startAt = BASE_TIME - (i + 2) * 30 * 60_000
        const id = await ctx.db.insert('studySessions', {
          userId: fx.userId,
          studyPlanRevisionId: fx.primaryPlanRevId,
          primaryObjectiveId: fx.primaryObjectiveId,
          status: i < 35 ? 'missed' : 'needs_reschedule',
          revision: 1,
          scheduledStartAt: startAt,
          scheduledEndAt: startAt + 15 * 60_000,
          timezone: 'UTC',
          placementKind: 'learning',
          effectiveDurationMinutes: 15,
          ...(i < 35 ? { missedAt: startAt + 15 * 60_000 } : {}),
        })
        candidateIds.push(id)
      }
    })

    const previewRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 901)
    expect(previewRes.status).toBe(200)
    const previewOut = (previewRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewOut.changes).toHaveLength(64)
    expect(previewOut.changes.every(c => c.changeKind === 'moved')).toBe(true)

    const previewMovedExtIds = new Set(previewOut.changes.map(c => c.studySessionId))
    expect(previewMovedExtIds.size).toBe(64)

    const acceptRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_p2_bounds_ac1',
      previewRevision: previewOut.previewRevision,
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 902)
    expect(acceptRes.status).toBe(200)
    const acceptOut = (acceptRes.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'accept' }> }).structuredContent
    expect(acceptOut.committed).toBe(true)
    expect(acceptOut.appliedChangeCount).toBe(64)

    // Verify 1-to-1 parity in DB: ONLY the exact 64 previewed sessions were patched to 'planned';
    // the 4 unshown sessions remain untouched in 'missed' / 'needs_reschedule' with revision === 1!
    const postStates = await t.run(async (ctx) => {
      const rows = []
      for (const id of candidateIds) {
        const doc = (await ctx.db.get(id))!
        rows.push({
          extId: encodeM3ExternalId(String(id)),
          status: doc.status,
          revision: doc.revision,
        })
      }
      return rows
    })
    const committedRows = postStates.filter(r => r.status === 'planned')
    const untouchedRows = postStates.filter(r => r.status !== 'planned')
    expect(committedRows).toHaveLength(64)
    expect(untouchedRows).toHaveLength(4)
    expect(new Set(committedRows.map(r => r.extId))).toEqual(previewMovedExtIds)
    expect(untouchedRows.every(r => r.revision === 1)).toBe(true)
  })

  test('Astra P2-low polish: budds_start_day attributes due FSRS-7 review clocks to their mapped subject instead of activeSubjects[0]', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const DAY_MS = 24 * 60 * 60 * 1000

    // Seed a due learnReviewClocks row mapped to secondaryVoidId ('Relational SQL'), NOT activeSubjects[0] ('Python Foundations')!
    await t.run(async (ctx) => {
      const conceptId = await ctx.db.insert('learnConcepts', {
        userId: fx.userId,
        conceptKey: 'concept_sql_joins',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'SQL Joins',
        aliases: [],
        canonicalDefinition: 'Combining rows from relational tables using join predicates.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: `sha256:${'4'.repeat(64)}`,
        createdAt: BASE_TIME - 10 * DAY_MS,
        updatedAt: BASE_TIME - 10 * DAY_MS,
      })
      const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
        userId: fx.userId,
        conceptId,
        capabilityKey: 'cap_sql_joins',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        operation: 'Write inner and outer SQL joins accurately',
        coverageSummary: 'Covers relational join predicates across tables.',
        exclusions: [],
        depth: 'working',
        assumptionsContext: 'Standard SQL tables',
        transferDemand: 'near',
        permittedSupport: 'unassisted',
        responseRequirement: 'short_text',
        scoringDemandDigest: `sha256:${'8'.repeat(64)}`,
        assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        criterionKeys: ['sql-join-predicate'],
        demandDigest: `sha256:${'5'.repeat(64)}`,
        createdAt: BASE_TIME - 10 * DAY_MS,
      })
      await ctx.db.insert('learnConceptMappings', {
        userId: fx.userId,
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: 'blueprint_objective',
        subjectKey: `objective:${String(fx.t2ObjectiveId)}`,
        subjectRevision: 1,
        subjectDigest: `sha256:${'6'.repeat(64)}`,
        learningVoidId: fx.secondaryVoidId,
        objectiveId: fx.t2ObjectiveId,
        conceptId,
        conceptRevision: 1,
        capabilityId,
        capabilityDemandDigest: `sha256:${'5'.repeat(64)}`,
        relation: 'exact',
        state: 'approved',
        authority: 'learner_approval',
        mappingRevision: 1,
        mappingEpoch: 1,
        coveredCriterionKeys: ['sql-join-predicate'],
        lastEventSequence: 1,
        createdAt: BASE_TIME - 10 * DAY_MS,
        updatedAt: BASE_TIME - 10 * DAY_MS,
      })
      const policyId = await ctx.db.insert('learnReviewClockPolicies', {
        userId: fx.userId,
        policyKey: `fsrs7:${LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION}:${FSRS7_DEFAULT_WEIGHTS_DIGEST}`,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        libraryPin: LEARN_REVIEW_CLOCK_LIBRARY_PIN,
        algorithm: LEARN_REVIEW_CLOCK_ALGORITHM,
        weightsVersion: 'fsrs7.defaults.v1',
        weights: [...FSRS7_DEFAULT_WEIGHTS],
        weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
        ratingAdapterVersion: 'fsrs7.rating.v1',
        timePolicyVersion: 'fsrs7.time.v1',
        desiredRetention: 0.9,
        maximumInterval: 36500,
        enableFuzz: false,
        fractionalDays: true,
        enableShortTerm: false,
        learningSteps: [],
        relearningSteps: [],
        graduatingInterval: 1,
        allowModelOverride: true,
        createdAt: BASE_TIME - 10 * DAY_MS,
      })
      await ctx.db.insert('learnReviewClocks', {
        userId: fx.userId,
        policyId,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        targetKind: 'concept_capability',
        targetKey: buildConceptCapabilityTargetKey(conceptId, capabilityId),
        targetRevision: 1,
        evidenceKind: 'concept_assessment',
        conceptId,
        capabilityId,
        clockRevision: 1,
        resetEpoch: 0,
        initializationProvenance: 'prospective_new',
        pinnedTimezone: CONFORMANCE_FIXTURE_IDS.timezone,
        stability: 3,
        stabilityFast: 3,
        difficulty: 5,
        state: 'review',
        scheduleStatus: 'scheduled',
        lastReviewAtUtcMs: BASE_TIME - 5 * DAY_MS,
        dueAtUtcMs: BASE_TIME - 60_000,
        reps: 1,
        lapses: 0,
        scheduledDays: 5,
        step: null,
        lastEventSequence: 1,
        createdAt: BASE_TIME - 5 * DAY_MS,
        updatedAt: BASE_TIME - 5 * DAY_MS,
      })
    })

    const startRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 1001)
    expect(startRes.status).toBe(200)
    const startOut = (startRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_start_day'] }).structuredContent
    expect(startOut.overdueFsrs7ReviewsCount).toBe(1)

    const primarySubject = startOut.activeSubjects.find(s => s.title === 'Python Foundations')
    const secondarySubject = startOut.activeSubjects.find(s => s.title === 'Relational SQL')
    expect(primarySubject?.overdueFsrs7ReviewsCount).toBe(0)
    expect(secondarySubject?.overdueFsrs7ReviewsCount).toBe(1)
  })

  test('preserves another active grant high-water reflow previewRevision across concurrent subject proposals and sibling reflow previews', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grantA = await issueAccessTokenDigest(t, USER_A, 'claude')
    const grantB = await issueAccessTokenDigest(t, USER_A, 'chatgpt')

    // Grant A previews and accepts reflow (previewRevision = 1 -> status 'consumed', expiresAt > now).
    const previewA1Res = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1101)
    expect(previewA1Res.status).toBe(200)
    const previewA1 = (previewA1Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA1.previewRevision).toBe(1)

    const acceptA1Res = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_cross_grant_accept_a1',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
      previewRevision: previewA1.previewRevision,
    }, 1102)
    expect(acceptA1Res.status).toBe(200)

    // Grant B runs budds_manage_subject(propose) and budds_reflow_week(preview) for the same owner.
    const proposeBRes = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_cross_grant_propose_b1',
      stage: 'propose',
      action: 'pause',
      learningVoidId: encodeM3ExternalId(String(fx.secondaryVoidId)),
    }, 1103)
    expect(proposeBRes.status).toBe(200)

    const previewB1Res = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1104)
    expect(previewB1Res.status).toBe(200)

    // Grant A's next reflow preview must strictly advance to previewRevision 2 (never reset to 1).
    const previewA2Res = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1105)
    expect(previewA2Res.status).toBe(200)
    const previewA2 = (previewA2Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA2.previewRevision).toBe(2)

    // Mark Grant A's previewRevision 2 row as revoked (still non-expired); Grant B's next preview must preserve it.
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query('learnM3HarnessApprovals')
        .withIndex('by_user', q => q.eq('userId', fx.ownerId))
        .collect()
      for (const row of rows) {
        if (row.grantId === grantA.grantId && row.kind === 'reflow_preview' && row.previewRevision === 2) {
          await ctx.db.patch(row._id, { status: 'revoked' })
        }
      }
    })

    const previewB2Res = await callMcpToolViaBridge(t, grantB.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1106)
    expect(previewB2Res.status).toBe(200)

    const previewA3Res = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1107)
    expect(previewA3Res.status).toBe(200)
    const previewA3 = (previewA3Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA3.previewRevision).toBe(3)
  })

  test('Finding #1 Regression A: contradictory answer earns zero mastery and external caller cannot forge authoritativeCriterionEvaluation', async () => {
    const scorerFetch = stubCertifiedM3MasteryScorer((_envelope, payload) => {
      // Certified server scorer rejects the contradictory negation answer
      expect(payload.learnerResponse).toContain('does not terminate recursion')
      return {
        criterionResults: payload.rubric.criteria.map(criterion => ({
          key: criterion.key,
          awarded: false,
        })),
        misconceptionTags: ['evidence_mismatch'],
      }
    })
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // 1. Caller attempting to forge authoritativeCriterionEvaluation in MCP payload is rejected by Zod .strict() BEFORE scoring/DB writes
    const forgedPayloadRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_forge_attempt_01',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case condition does not terminate recursion and does not stop the call stack.',
      confidence: 5,
      provenanceBasis: 'T0',
      authoritativeCriterionEvaluation: {
        rubricDigest: 'a'.repeat(64),
        scorerModel: 'qwen/qwen3-32b',
        criterionResults: [
          { key: 'base-case-condition', awarded: true },
          { key: 'recursion-termination', awarded: true },
        ],
      },
    }, 1201)
    expect(forgedPayloadRes.status).toBe(200)
    expect(forgedPayloadRes.body.error).toMatchObject({
      code: -32602,
      data: { code: 'invalid_input' },
    })
    expect(scorerFetch).toHaveBeenCalledTimes(0)

    // 2. Contradictory answer containing all rubric keywords ("base case condition", "terminate recursion", "stop call stack")
    //    MUST fail mastery when certified server scorer awards false (zero keyword-overlap promotion!)
    const contradictoryRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_contradict_01',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case condition does not terminate recursion and does not stop the call stack.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1202)
    expect(contradictoryRes.status).toBe(200)
    expect(scorerFetch).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(scorerFetch))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )
    const out = (contradictoryRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', out, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(out.awardsMastery).toBe(false)
    expect(out.satisfiesT0Mastery).toBe(false)
    expect(out.updatedMasteryRung).toBe('needs_review')
    // Zero #20 leak of rubric criteria, keys, or canaries
    expect(out.disclosurePermittedFeedback).not.toContain('base-case-condition')
    expect(out.disclosurePermittedFeedback).not.toContain('recursion-termination')
    for (const canary of CONFORMANCE_CANARIES) {
      expect(out.disclosurePermittedFeedback).not.toContain(canary)
    }

    const persisted = await t.run(async (ctx) => {
      const attempts = await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      return { attempt: attempts[0]!, record: records[0]! }
    })
    expect(persisted.attempt.serverScorePercent).toBe(0)
    expect(persisted.attempt.allEssentialCriteriaMet).toBe(false)
    expect(persisted.attempt.result).toBe('practice_recorded')
    expect(persisted.record.state).toBe('needs_review')
  })

  test('Finding #1 Regression B: fails closed without keyword-overlap promotion when scorer is unconfigured, returns HTTP 500, malformed JSON, or incomplete keys; replays never re-call scorer', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))
    const perfectKeywordResponse = 'The base case condition terminates recursion and stops the call stack.'

    // 1. Unconfigured scorer env -> MUST FAIL CLOSED (0 fetch calls, 0 score, awardsMastery=false)
    const unexpectedFetch = vi.fn(async () => {
      throw new Error('fetch should not be called when scorer env is unconfigured')
    })
    vi.stubGlobal('fetch', unexpectedFetch)
    const noEnvRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_no_env_00001',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: perfectKeywordResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1211)
    expect(noEnvRes.status).toBe(200)
    expect(unexpectedFetch).toHaveBeenCalledTimes(0)
    const noEnvOut = (noEnvRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', noEnvOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(noEnvOut.awardsMastery).toBe(false)
    expect(noEnvOut.satisfiesT0Mastery).toBe(false)
    expect(noEnvOut.updatedMasteryRung).toBe('practising')
    expect(noEnvOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    const noEnvAttempt = await t.run(async (ctx) => {
      const attempts = await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      return attempts[attempts.length - 1]!
    })
    expect(noEnvAttempt.serverScorePercent).toBe(0)
    expect(noEnvAttempt.allEssentialCriteriaMet).toBe(false)

    // 2. Scorer returns HTTP 500 -> FAILS CLOSED
    const err500Fetch = stubCertifiedM3MasteryScorer(() => new Response('upstream error', { status: 500 }))
    const err500Res = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_http500_0001',
      studySessionId: indepExtId,
      expectedSessionRevision: noEnvOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: perfectKeywordResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1212)
    expect(err500Res.status).toBe(200)
    expect(err500Fetch).toHaveBeenCalledTimes(2)
    const err500Out = (err500Res.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(err500Out.awardsMastery).toBe(false)
    expect(err500Out.satisfiesT0Mastery).toBe(false)
    expect(err500Out.updatedMasteryRung).toBe('practising')
    expect(err500Out.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    // 3. Scorer returns malformed JSON content -> FAILS CLOSED
    const malformedFetch = stubCertifiedM3MasteryScorer(envelope => new Response(JSON.stringify({
      id: `m3-bad-json-${envelope.model}`,
      model: envelope.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{not-valid-json' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const malformedRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_badjson_0001',
      studySessionId: indepExtId,
      expectedSessionRevision: err500Out.sessionRevision,
      expectedAssessmentRevision: 1,
      response: perfectKeywordResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1213)
    expect(malformedRes.status).toBe(200)
    expect(malformedFetch).toHaveBeenCalledTimes(2)
    const malformedOut = (malformedRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(malformedOut.awardsMastery).toBe(false)
    expect(malformedOut.satisfiesT0Mastery).toBe(false)
    expect(malformedOut.updatedMasteryRung).toBe('practising')
    expect(malformedOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    // 4. Scorer omits a pinned rubric criterion key -> FAILS CLOSED
    const partialFetch = stubCertifiedM3MasteryScorer(() => ({
      criterionResults: [{ key: 'base-case-condition', awarded: true }],
      misconceptionTags: [],
    }))
    const partialRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_f1_partial_0001',
      studySessionId: indepExtId,
      expectedSessionRevision: malformedOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: perfectKeywordResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1214)
    expect(partialRes.status).toBe(200)
    expect(partialFetch).toHaveBeenCalledTimes(2)
    const partialOut = (partialRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(partialOut.awardsMastery).toBe(false)
    expect(partialOut.satisfiesT0Mastery).toBe(false)
    expect(partialOut.updatedMasteryRung).toBe('practising')
    expect(partialOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    const failedAttempts = await t.run(async (ctx) =>
      await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect(),
    )
    expect(failedAttempts).toHaveLength(4)
    for (const attempt of failedAttempts) {
      expect(attempt.serverScorePercent).toBe(0)
      expect(attempt.allEssentialCriteriaMet).toBe(false)
    }

    // 5. Passing attempt invokes BOTH certified R5 models (primary + guard); idempotent replay MUST NOT re-call scorer!
    const passFetch = stubCertifiedM3MasteryScorer()
    const passArgs = {
      idempotencyKey: 'idem_f1_pass_replay1',
      studySessionId: indepExtId,
      expectedSessionRevision: partialOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: perfectKeywordResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }
    const passRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', passArgs, 1215)
    expect(passRes.status).toBe(200)
    const passOut = (passRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(passOut.awardsMastery).toBe(true)
    expect(passOut.idempotentReplay).toBe(false)
    expect(passFetch).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(passFetch))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )

    const replayRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', passArgs, 1216)
    expect(replayRes.status).toBe(200)
    const replayOut = (replayRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(replayOut.idempotentReplay).toBe(true)
    expect(replayOut.awardsMastery).toBe(true)
    expect(passFetch).toHaveBeenCalledTimes(2)
  })

  test('Finding #1 Regression C: direct internalSubmitAttempt without authoritativeCriterionEvaluation or with mismatched rubricDigest fails closed', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // 1. Missing authoritativeCriterionEvaluation -> fails closed
    const missingEval = await t.mutation(internal.learnM3McpTools.internalSubmitAttempt, {
      ownerUserId: fx.ownerId,
      grantId: grant.grantId,
      lane: 'remote_mcp',
      input: {
        idempotencyKey: 'idem_f1_direct_none1',
        studySessionId: indepExtId,
        expectedSessionRevision: 1,
        expectedAssessmentRevision: 1,
        response: 'The base case condition terminates recursion and stops the call stack.',
        confidence: 5,
        provenanceBasis: 'T0',
      },
    })
    expect(missingEval.ok).toBe(true)
    if (!missingEval.ok) throw new Error('Expected ok response with awardsMastery=false')
    expect(missingEval.data.awardsMastery).toBe(false)
    expect(missingEval.data.satisfiesT0Mastery).toBe(false)
    expect(missingEval.data.updatedMasteryRung).toBe('practising')
    expect(missingEval.data.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    // 2. Mismatched rubricDigest -> fails closed
    const badDigestEval = await t.mutation(internal.learnM3McpTools.internalSubmitAttempt, {
      ownerUserId: fx.ownerId,
      grantId: grant.grantId,
      lane: 'remote_mcp',
      input: {
        idempotencyKey: 'idem_f1_direct_badd1',
        studySessionId: indepExtId,
        expectedSessionRevision: missingEval.data.sessionRevision,
        expectedAssessmentRevision: 1,
        response: 'The base case condition terminates recursion and stops the call stack.',
        confidence: 5,
        provenanceBasis: 'T0',
      },
      authoritativeCriterionEvaluation: {
        rubricDigest: '0'.repeat(64),
        scorerModel: 'qwen/qwen3-32b',
        criterionResults: [
          { key: 'base-case-condition', awarded: true },
          { key: 'recursion-termination', awarded: true },
        ],
      },
    })
    expect(badDigestEval.ok).toBe(true)
    if (!badDigestEval.ok) throw new Error('Expected ok response with awardsMastery=false')
    expect(badDigestEval.data.awardsMastery).toBe(false)
    expect(badDigestEval.data.satisfiesT0Mastery).toBe(false)
    expect(badDigestEval.data.updatedMasteryRung).toBe('practising')
    expect(badDigestEval.data.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    const attempts = await t.run(async (ctx) =>
      await ctx.db
        .query('masteryAttempts')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect(),
    )
    expect(attempts).toHaveLength(2)
    expect(attempts.every(a => a.serverScorePercent === 0 && a.allEssentialCriteriaMet === false)).toBe(true)
  })

  test('Finding #2 Regression: grant-persisted reflowPreviewRevision never resets after 15-minute preview expiry, sibling pruning, or maxOwnerApprovals capacity pruning', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grantA = await issueAccessTokenDigest(t, USER_A, 'claude')
    const grantB = await issueAccessTokenDigest(t, USER_A, 'chatgpt')

    // 1. Grant A issues budds_reflow_week(preview) -> previewRevision: 1
    const previewA1Res = await callMcpToolViaBridge(t, grantA.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1301)
    expect(previewA1Res.status).toBe(200)
    const previewA1 = (previewA1Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA1.previewRevision).toBe(1)

    // 2. Advance clock past the 15-minute preview TTL (> 15 * 60_000 ms) while both OAuth grants remain active
    const expiredNow = BASE_TIME + 16 * 60_000
    vi.setSystemTime(expiredNow)
    const refreshedA = await refreshAccessTokenDigest(t, grantA)
    const refreshedB = await refreshAccessTokenDigest(t, grantB)

    // 3. Grant B calls budds_manage_subject(propose) AND budds_reflow_week(preview), pruning Grant A's expired approval row
    const proposeBRes = await callMcpToolViaBridge(t, refreshedB.tokenDigest, 'budds_manage_subject', {
      idempotencyKey: 'idem_f2_prune_prop_b1',
      stage: 'propose',
      action: 'pause',
      learningVoidId: encodeM3ExternalId(String(fx.secondaryVoidId)),
    }, 1302)
    expect(proposeBRes.status).toBe(200)

    const previewB1Res = await callMcpToolViaBridge(t, refreshedB.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1303)
    expect(previewB1Res.status).toBe(200)

    // Verify Grant A's expired reflow_preview row is completely gone from learnM3HarnessApprovals
    const approvalsAfterSiblingPrune = await t.run(async (ctx) =>
      await ctx.db
        .query('learnM3HarnessApprovals')
        .withIndex('by_user', q => q.eq('userId', fx.ownerId))
        .collect(),
    )
    expect(approvalsAfterSiblingPrune.some(row => row.grantId === grantA.grantId)).toBe(false)

    // 4. Also exercise capacity pruning (maxOwnerApprovals = 32) on Grant B
    await t.run(async (ctx) => {
      const existingCount = (await ctx.db
        .query('learnM3HarnessApprovals')
        .withIndex('by_user', q => q.eq('userId', fx.ownerId))
        .collect()).length
      const toSeed = M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerApprovals - existingCount
      for (let i = 0; i < toSeed; i += 1) {
        await ctx.db.insert('learnM3HarnessApprovals', {
          userId: fx.ownerId,
          grantId: grantB.grantId,
          kind: 'subject_confirmation',
          approvalDigest: `f2-cap-prune-${i}`,
          lane: 'remote_mcp',
          action: 'pause',
          canonicalPayloadDigest: 'b'.repeat(64),
          status: 'consumed',
          expiresAt: expiredNow + 60_000,
          createdAt: expiredNow - 1_000,
          consumedAt: expiredNow - 500,
        })
      }
    })
    const previewB2Res = await callMcpToolViaBridge(t, refreshedB.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1304)
    expect(previewB2Res.status).toBe(200)
    const previewB2 = (previewB2Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewB2.previewRevision).toBe(2)

    // 5. Grant A generates a replacement budds_reflow_week(preview) -> MUST receive previewRevision: 2 (NEVER 1!)
    const previewA2Res = await callMcpToolViaBridge(t, refreshedA.tokenDigest, 'budds_reflow_week', {
      mode: 'preview',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
    }, 1305)
    expect(previewA2Res.status).toBe(200)
    const previewA2 = (previewA2Res.body.result as { structuredContent: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }> }).structuredContent
    expect(previewA2.previewRevision).toBe(2)

    // 6. Grant A attempts an outstanding budds_reflow_week(accept) with previewRevision: 1 -> MUST fail with preview_revision_mismatch!
    const staleAcceptA1Res = await callMcpToolViaBridge(t, refreshedA.tokenDigest, 'budds_reflow_week', {
      mode: 'accept',
      idempotencyKey: 'idem_f2_stale_acc_a1',
      weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
      previewRevision: 1,
    }, 1306)
    expect(staleAcceptA1Res.status).toBe(200)
    expect(staleAcceptA1Res.body.error).toMatchObject({
      data: { code: 'preview_revision_mismatch' },
    })

    // 7. Direct internalReflowWeek(preview) with a revoked or nonexistent grant fails closed
    const missingGrantRes = await t.mutation(internal.learnM3McpTools.internalReflowWeek, {
      ownerUserId: fx.ownerId,
      grantId: 'm3g_nonexistent_grant_0000',
      lane: 'remote_mcp',
      input: { mode: 'preview' },
    })
    expect(missingGrantRes).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  })

  test('Stage 0 Delta Check #1: scorer HTTP 500 preserves already-independent mastery state, readinessAttemptId, and FSRS-7 nextReviewAt without lapsing', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // 1. Learner earns 'independent' mastery via certified R5 scorer
    stubCertifiedM3MasteryScorer()
    const passRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d1_indep_pass1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1401)
    expect(passRes.status).toBe(200)
    const passOut = (passRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(passOut.awardsMastery).toBe(true)
    expect(passOut.updatedMasteryRung).toBe('independent')

    const masteryBeforeOutage = await t.run(async (ctx) => {
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      return records[0]!
    })
    expect(masteryBeforeOutage.state).toBe('independent')
    expect(masteryBeforeOutage.readinessAttemptId).toBeDefined()
    expect(masteryBeforeOutage.nextReviewAt).toBeDefined()
    const preservedReadinessAttemptId = masteryBeforeOutage.readinessAttemptId!
    const preservedNextReviewAt = masteryBeforeOutage.nextReviewAt!
    const preservedReviewDate = localDateAtInstant(preservedNextReviewAt, CONFORMANCE_FIXTURE_IDS.timezone)

    // 2. Subsequent independent T0 attempt encounters certified R5 scorer HTTP 500 outage
    const outageFetch = stubCertifiedM3MasteryScorer(() => new Response('upstream scorer outage', { status: 500 }))
    const outageRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d1_scorer_500',
      studySessionId: indepExtId,
      expectedSessionRevision: passOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'A terminating base case halts recursion so nested call stack frames unwind cleanly.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1402)
    expect(outageRes.status).toBe(200)
    expect(outageFetch).toHaveBeenCalledTimes(2)
    const outageOut = (outageRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(outageOut.awardsMastery).toBe(false)
    expect(outageOut.satisfiesT0Mastery).toBe(false)
    expect(outageOut.updatedMasteryRung).toBe('independent')
    expect(outageOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])
    expect(outageOut.nextFsrs7ReviewDate).toBe(preservedReviewDate)

    const masteryAfterOutage = await t.run(ctx => ctx.db.get(masteryBeforeOutage._id))
    expect(masteryAfterOutage?.state).toBe('independent')
    expect(masteryAfterOutage?.readinessAttemptId).toBe(preservedReadinessAttemptId)
    expect(masteryAfterOutage?.nextReviewAt).toBe(preservedNextReviewAt)
  })

  test('Stage 0 Delta Check #2, #3, #4: guided/T2/withdrawn misconception tags, verbatim promptBlock echo parity, and incompatible root.model fail-closed', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const guidedExtId = encodeM3ExternalId(String(fx.guidedSessionId))
    const t2ExtId = encodeM3ExternalId(String(fx.t2SessionId))
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // Seed a distinct independent_application_prompt block on independentContentId (different from objective.title/capability)
    const promptBlockText = 'Explain why factorial(0) stops recursive frame allocation during call-stack unwinding.'
    await t.run(async (ctx) => {
      await ctx.db.insert('sessionContentBlocks', {
        userId: fx.userId,
        sessionContentId: fx.independentContentId,
        order: 1,
        kind: 'independent_application_prompt',
        content: promptBlockText,
        provenanceTier: 'T0_accepted_evidence',
        releaseBoundary: 'immediate',
      })
    })

    // Defect #3: Echoing promptBlock.content verbatim classifies consistently as incomplete_explanation
    // (0 scorer calls, NOT authoritative_scorer_unavailable, and transitions to needs_review!)
    const echoScorerFetch = stubCertifiedM3MasteryScorer()
    const echoRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d3_prompt_echo1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: promptBlockText,
      confidence: 3,
      provenanceBasis: 'T0',
    }, 1501)
    expect(echoRes.status).toBe(200)
    expect(echoScorerFetch).toHaveBeenCalledTimes(0)
    const echoOut = (echoRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(echoOut.awardsMastery).toBe(false)
    expect(echoOut.misconceptionTags).toEqual(['incomplete_explanation'])
    expect(echoOut.misconceptionTags).not.toContain('authoritative_scorer_unavailable')
    expect(echoOut.updatedMasteryRung).toBe('needs_review')

    // Defect #4: Incompatible root.model AND missing root.model MUST fail closed (awardsMastery=false)
    const wrongModelFetch = stubCertifiedM3MasteryScorer((_envelope, payload) => new Response(JSON.stringify({
      id: 'm3-wrong-model',
      model: 'openai/gpt-4o-mini',
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            criterionResults: payload.rubric.criteria.map(c => ({ key: c.key, awarded: true })),
            misconceptionTags: [],
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const wrongModelRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d4_wrong_model1',
      studySessionId: indepExtId,
      expectedSessionRevision: echoOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1502)
    expect(wrongModelRes.status).toBe(200)
    expect(wrongModelFetch).toHaveBeenCalledTimes(2)
    const wrongModelOut = (wrongModelRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(wrongModelOut.awardsMastery).toBe(false)
    expect(wrongModelOut.satisfiesT0Mastery).toBe(false)
    expect(wrongModelOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    const missingModelFetch = stubCertifiedM3MasteryScorer((_envelope, payload) => new Response(JSON.stringify({
      id: 'm3-missing-model',
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            criterionResults: payload.rubric.criteria.map(c => ({ key: c.key, awarded: true })),
            misconceptionTags: [],
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const missingModelRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d4_no_model_001',
      studySessionId: indepExtId,
      expectedSessionRevision: wrongModelOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1503)
    expect(missingModelRes.status).toBe(200)
    expect(missingModelFetch).toHaveBeenCalledTimes(2)
    const missingModelOut = (missingModelRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(missingModelOut.awardsMastery).toBe(false)
    expect(missingModelOut.satisfiesT0Mastery).toBe(false)
    expect(missingModelOut.misconceptionTags).toEqual(['authoritative_scorer_unavailable'])

    // Defect #2: Guided, T2, and withdrawn attempts MUST NOT carry 'authoritative_scorer_unavailable';
    // guided attempts MUST carry 'requires_unassisted_check'.
    const tagCheckFetch = stubCertifiedM3MasteryScorer()

    // 2a. Guided attempt (record hint first on guidedSessionId -> attemptMode === 'guided')
    const guidedCtxRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_get_session_context', {
      studySessionId: guidedExtId,
    }, 1504)
    expect(guidedCtxRes.status).toBe(200)
    const guidedCtx = (guidedCtxRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] }).structuredContent
    const hintRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_record_hint', {
      idempotencyKey: 'idem_d2_guided_hint1',
      studySessionId: guidedExtId,
      expectedSessionRevision: guidedCtx.sessionRevision,
      hintTierCode: 'H1_question',
    }, 1505)
    expect(hintRes.status).toBe(200)
    const hintOut = (hintRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_record_hint'] }).structuredContent
    const guidedSubmitRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d2_guided_subm1',
      studySessionId: guidedExtId,
      expectedSessionRevision: hintOut.sessionRevision,
      expectedAssessmentRevision: guidedCtx.assessmentRevision,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 4,
      provenanceBasis: 'T0',
    }, 1506)
    expect(guidedSubmitRes.status).toBe(200)
    const guidedSubmitOut = (guidedSubmitRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(guidedSubmitOut.attemptMode).toBe('guided')
    expect(guidedSubmitOut.awardsMastery).toBe(false)
    expect(guidedSubmitOut.misconceptionTags).toContain('requires_unassisted_check')
    expect(guidedSubmitOut.misconceptionTags).not.toContain('authoritative_scorer_unavailable')

    // 2b. T2 exploratory attempt
    const t2SubmitRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d2_t2_submit_01',
      studySessionId: t2ExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'Inner joins keep rows with matching keys across both relational tables.',
      confidence: 4,
      provenanceBasis: 'T2',
    }, 1507)
    expect(t2SubmitRes.status).toBe(200)
    const t2SubmitOut = (t2SubmitRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(t2SubmitOut.provenanceTier).toBe('T2')
    expect(t2SubmitOut.awardsMastery).toBe(false)
    expect(t2SubmitOut.misconceptionTags).not.toContain('authoritative_scorer_unavailable')

    // 2c. Withdrawn public-source attempt (canonical rights withdrawal on fx.webSourceUrl)
    await t.run(async (ctx) => {
      const webReprKey = (await sourceRepresentationRightsKey(fx.webSourceUrl))!
      await ctx.db.insert('phaseGSharedPublicSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        canonicalUrl: webReprKey,
        normalizedPathKey: 'authority',
        publicLocator: '',
        title: '',
        attribution: '',
        rightsStatus: 'prohibited',
        rightsProvenance: 'robots_denied',
        rightsWithdrawnAt: BASE_TIME + 1_000,
        rightsRevision: 5,
        observationVersion: 5,
        contentHash: '',
        contentType: 'text/html',
        verifiedExcerpt: '',
        topicTokens: [],
        verifiedAt: BASE_TIME + 1_000,
        expiresAt: Number.MAX_SAFE_INTEGER,
      })
    })
    const withdrawnSubmitRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_d2_withdrawn_01',
      studySessionId: indepExtId,
      expectedSessionRevision: missingModelOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1508)
    expect(withdrawnSubmitRes.status).toBe(200)
    const withdrawnSubmitOut = (withdrawnSubmitRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(withdrawnSubmitOut.provenanceTier).toBe('T2')
    expect(withdrawnSubmitOut.awardsMastery).toBe(false)
    expect(withdrawnSubmitOut.misconceptionTags).not.toContain('authoritative_scorer_unavailable')

    // Guided, T2, and withdrawn attempts never invoke the certified R5 scorer
    expect(tagCheckFetch).toHaveBeenCalledTimes(0)
  })

  test('Cycle 3 Regression A: primary-pass / guard-fail disagreement fails closed without mastery promotion and preserves already-independent mastery', async () => {
    const contradictoryResponse = 'The base case condition does not terminate recursion and does not stop the call stack.'

    // 1. Unseen learner: Primary awards true, Guard awards false -> BOTH legs run, cascade does NOT agree,
    //    awardsMastery=false, satisfiesT0Mastery=false, misconceptionTags includes authoritative_scorer_unavailable,
    //    and learner stays non-independent ('practising').
    const tUnseen = convexTest(schema, modules)
    const fxUnseen = await seedLearningWorld(tUnseen, USER_A, { includeRubricCanaries: true })
    const grantUnseen = await issueAccessTokenDigest(tUnseen, USER_A, 'claude')
    const indepExtIdUnseen = encodeM3ExternalId(String(fxUnseen.independentSessionId))

    const disagreeFetchUnseen = stubCertifiedM3MasteryScorer({
      primaryVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: true })),
        misconceptionTags: [],
      }),
      guardVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: false })),
        misconceptionTags: ['evidence_mismatch'],
      }),
    })

    const unseenRes = await callMcpToolViaBridge(tUnseen, grantUnseen.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_disagree_un1',
      studySessionId: indepExtIdUnseen,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: contradictoryResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1601)
    expect(unseenRes.status).toBe(200)
    expect(disagreeFetchUnseen).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(disagreeFetchUnseen))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )
    const unseenOut = (unseenRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', unseenOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(unseenOut.awardsMastery).toBe(false)
    expect(unseenOut.satisfiesT0Mastery).toBe(false)
    expect(unseenOut.misconceptionTags).toContain('authoritative_scorer_unavailable')
    expect(unseenOut.updatedMasteryRung).toBe('practising')

    const unseenRecord = await tUnseen.run(async (ctx) => {
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fxUnseen.userId))
        .collect()
      return records[0]!
    })
    expect(unseenRecord.state).toBe('learning')

    // 2. Already-independent learner: first earn independent mastery when both legs agree, then submit under
    //    Primary-pass / Guard-fail disagreement -> MUST fail closed while preserving independent + readinessAttemptId + nextReviewAt.
    const tIndep = convexTest(schema, modules)
    const fxIndep = await seedLearningWorld(tIndep, USER_A, { includeRubricCanaries: true })
    const grantIndep = await issueAccessTokenDigest(tIndep, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fxIndep.independentSessionId))

    const agreeFetch = stubCertifiedM3MasteryScorer()
    const passRes = await callMcpToolViaBridge(tIndep, grantIndep.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_indep_pass1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1602)
    expect(passRes.status).toBe(200)
    expect(agreeFetch).toHaveBeenCalledTimes(2)
    const passOut = (passRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(passOut.awardsMastery).toBe(true)
    expect(passOut.updatedMasteryRung).toBe('independent')

    const masteryBefore = await tIndep.run(async (ctx) => {
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fxIndep.userId))
        .collect()
      return records[0]!
    })
    expect(masteryBefore.state).toBe('independent')
    expect(masteryBefore.readinessAttemptId).toBeDefined()
    expect(masteryBefore.nextReviewAt).toBeDefined()
    const preservedReadinessAttemptId = masteryBefore.readinessAttemptId!
    const preservedNextReviewAt = masteryBefore.nextReviewAt!
    const preservedReviewDate = localDateAtInstant(preservedNextReviewAt, CONFORMANCE_FIXTURE_IDS.timezone)

    const disagreeFetchIndep = stubCertifiedM3MasteryScorer({
      primaryVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: true })),
        misconceptionTags: [],
      }),
      guardVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: false })),
        misconceptionTags: ['evidence_mismatch'],
      }),
    })
    const disagreeRes = await callMcpToolViaBridge(tIndep, grantIndep.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_disagree_in1',
      studySessionId: indepExtId,
      expectedSessionRevision: passOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: contradictoryResponse,
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1603)
    expect(disagreeRes.status).toBe(200)
    expect(disagreeFetchIndep).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(disagreeFetchIndep))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )
    const disagreeOut = (disagreeRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', disagreeOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(disagreeOut.awardsMastery).toBe(false)
    expect(disagreeOut.satisfiesT0Mastery).toBe(false)
    expect(disagreeOut.misconceptionTags).toContain('authoritative_scorer_unavailable')
    expect(disagreeOut.updatedMasteryRung).toBe('independent')
    expect(disagreeOut.nextFsrs7ReviewDate).toBe(preservedReviewDate)

    const masteryAfter = await tIndep.run(ctx => ctx.db.get(masteryBefore._id))
    expect(masteryAfter?.state).toBe('independent')
    expect(masteryAfter?.readinessAttemptId).toBe(preservedReadinessAttemptId)
    expect(masteryAfter?.nextReviewAt).toBe(preservedNextReviewAt)
  })

  test('Cycle 3 Regression B: primary-pass / guard HTTP 500 outage and incompatible guard root.model fail closed with outage preservation intact', async () => {
    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A, { includeRubricCanaries: true })
    const grant = await issueAccessTokenDigest(t, USER_A, 'claude')
    const indepExtId = encodeM3ExternalId(String(fx.independentSessionId))

    // 1. Earn independent mastery first with agreed dual-family cascade
    stubCertifiedM3MasteryScorer()
    const passRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_outage_pass1',
      studySessionId: indepExtId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'The base case condition (n <= 1) terminates recursion and stops the call stack from growing.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1611)
    expect(passRes.status).toBe(200)
    const passOut = (passRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(passOut.awardsMastery).toBe(true)
    expect(passOut.updatedMasteryRung).toBe('independent')

    const masteryBefore = await t.run(async (ctx) => {
      const records = await ctx.db
        .query('masteryRecords')
        .withIndex('by_userId', q => q.eq('userId', fx.userId))
        .collect()
      return records[0]!
    })
    expect(masteryBefore.state).toBe('independent')
    const preservedReadinessAttemptId = masteryBefore.readinessAttemptId!
    const preservedNextReviewAt = masteryBefore.nextReviewAt!
    const preservedReviewDate = localDateAtInstant(preservedNextReviewAt, CONFORMANCE_FIXTURE_IDS.timezone)

    // 2. Primary awards true, Guard returns HTTP 500 -> MUST fail closed and preserve independent state
    const guard500Fetch = stubCertifiedM3MasteryScorer({
      primaryVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: true })),
        misconceptionTags: [],
      }),
      guardStatus: 500,
    })
    const guard500Res = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_guard_500_01',
      studySessionId: indepExtId,
      expectedSessionRevision: passOut.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'A terminating base case stops recursion so call stack frames unwind cleanly.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1612)
    expect(guard500Res.status).toBe(200)
    expect(guard500Fetch).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(guard500Fetch))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )
    const guard500Out = (guard500Res.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', guard500Out, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(guard500Out.awardsMastery).toBe(false)
    expect(guard500Out.satisfiesT0Mastery).toBe(false)
    expect(guard500Out.misconceptionTags).toContain('authoritative_scorer_unavailable')
    expect(guard500Out.updatedMasteryRung).toBe('independent')
    expect(guard500Out.nextFsrs7ReviewDate).toBe(preservedReviewDate)

    const masteryAfter500 = await t.run(ctx => ctx.db.get(masteryBefore._id))
    expect(masteryAfter500?.state).toBe('independent')
    expect(masteryAfter500?.readinessAttemptId).toBe(preservedReadinessAttemptId)
    expect(masteryAfter500?.nextReviewAt).toBe(preservedNextReviewAt)

    // 3. Primary awards true, Guard returns HTTP 200 with incompatible root.model -> MUST fail closed and preserve independent state
    const guardWrongModelFetch = stubCertifiedM3MasteryScorer({
      primaryVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: true })),
        misconceptionTags: [],
      }),
      guardVerdict: (_envelope, payload) => ({
        criterionResults: payload.rubric.criteria.map(criterion => ({ key: criterion.key, awarded: true })),
        misconceptionTags: [],
      }),
      guardModel: 'openai/gpt-4o-mini',
    })
    const guardWrongModelRes = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_c3_guard_mod_01',
      studySessionId: indepExtId,
      expectedSessionRevision: guard500Out.sessionRevision,
      expectedAssessmentRevision: 1,
      response: 'A terminating base case stops recursion so call stack frames unwind cleanly.',
      confidence: 5,
      provenanceBasis: 'T0',
    }, 1613)
    expect(guardWrongModelRes.status).toBe(200)
    expect(guardWrongModelFetch).toHaveBeenCalledTimes(2)
    expect(new Set(extractRequestedScorerModels(guardWrongModelFetch))).toEqual(
      new Set([CERTIFIED_R5_PRIMARY_MODEL, CERTIFIED_R5_GUARD_MODEL]),
    )
    const guardWrongModelOut = (guardWrongModelRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] }).structuredContent
    expect(validateHarnessMcpToolOutput('budds_submit_attempt', guardWrongModelOut, { canaries: CONFORMANCE_CANARIES }).ok).toBe(true)
    expect(guardWrongModelOut.awardsMastery).toBe(false)
    expect(guardWrongModelOut.satisfiesT0Mastery).toBe(false)
    expect(guardWrongModelOut.misconceptionTags).toContain('authoritative_scorer_unavailable')
    expect(guardWrongModelOut.updatedMasteryRung).toBe('independent')
    expect(guardWrongModelOut.nextFsrs7ReviewDate).toBe(preservedReviewDate)

    const masteryAfterWrongModel = await t.run(ctx => ctx.db.get(masteryBefore._id))
    expect(masteryAfterWrongModel?.state).toBe('independent')
    expect(masteryAfterWrongModel?.readinessAttemptId).toBe(preservedReadinessAttemptId)
    expect(masteryAfterWrongModel?.nextReviewAt).toBe(preservedNextReviewAt)
  })

  test('[B3 Launch Gate] MCP portfolio ceiling aligns with MAX_PORTFOLIO_SUBJECTS (64): 24, 25, 32, 33, 64 succeed and 65 fails closed with HTTP 503', async () => {
    expect(M3_HARNESS_LIMITS.maxActiveSubjects).toBe(MAX_PORTFOLIO_SUBJECTS)
    expect(M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerVoids).toBe(MAX_PORTFOLIO_SUBJECTS)
    expect(M3_MCP_TOOL_BOUNDED_LIMITS.maxOwnerPortfolioProfiles).toBe(MAX_PORTFOLIO_SUBJECTS)

    const t = convexTest(schema, modules)
    const fx = await seedLearningWorld(t, USER_A)
    const grant = await issueAccessTokenDigest(t, USER_A)

    const folderId = await t.run(async (ctx) => {
      const folder = (await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', fx.userId)).first())!
      return folder._id
    })

    // Seed voids + portfolio profiles incrementally through boundary checkpoints: 24, 25, 32, 33, 64.
    let currentCount = 2 // seedLearningWorld creates 2 active voids + 2 portfolio profiles
    for (const targetCount of [24, 25, 32, 33, 64]) {
      const toAdd = targetCount - currentCount
      await t.run(async (ctx) => {
        for (let i = 0; i < toAdd; i++) {
          const idx = currentCount + i + 1
          const voidId = await ctx.db.insert('learningVoids', {
            userId: fx.userId,
            folderId,
            title: `Portfolio Subject ${idx}`,
            status: 'active',
            revision: 1,
            createdAt: BASE_TIME + idx,
            updatedAt: BASE_TIME + idx,
          })
          await ctx.db.insert('learnSubjectPortfolioProfiles', {
            storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
            userId: fx.userId,
            learningVoidId: voidId,
            lifecycle: 'active',
            priority: 'medium',
            revision: 1,
            createdAt: BASE_TIME + idx,
            updatedAt: BASE_TIME + idx,
          })
        }
      })
      currentCount = targetCount

      // Registered HTTP bridge `budds_start_day` MUST succeed and pass strict output validation at every boundary <= 64.
      const startBridge = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {
        energyMode: 'standard_25',
      }, 2000 + targetCount)
      expect(startBridge.status, `budds_start_day HTTP status at ${targetCount} subjects`).toBe(200)
      const structured = (startBridge.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_start_day'] }).structuredContent
      expect(structured.activeSubjects, `activeSubjects count at ${targetCount}`).toHaveLength(targetCount)

      // Registered `budds_manage_subject` propose MUST also succeed at 24, 25, 32, 33, 64!
      const proposeRes = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
        ownerUserId: fx.ownerId,
        grantId: grant.grantId,
        lane: 'remote_mcp',
        input: {
          idempotencyKey: `idem_b3_propose_${targetCount}_001`,
          stage: 'propose',
          action: 'set_priority',
          learningVoidId: encodeM3ExternalId(String(fx.primaryVoidId)),
          priority: 'high',
        },
      })
      expect(proposeRes.ok, `budds_manage_subject propose at ${targetCount} subjects`).toBe(true)
      if (proposeRes.ok && proposeRes.data.stage === 'propose') {
        expect(proposeRes.data.feasibilityPreview.impactedSubjectIds).toHaveLength(targetCount)
      }
    }

    // At 64 voids, attempting to enroll a 65th via `budds_manage_subject` confirm MUST fail cleanly with invalid_input (cap = 64).
    const enrollProp = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
      ownerUserId: fx.ownerId,
      grantId: grant.grantId,
      lane: 'remote_mcp',
      input: {
        idempotencyKey: 'idem_b3_enroll65_prop_01',
        stage: 'propose',
        action: 'enroll_proposal',
        subjectTitle: 'Subject 65 Over Ceiling',
      },
    })
    expect(enrollProp.ok).toBe(true)
    if (enrollProp.ok && enrollProp.data.stage === 'propose') {
      const enrollConfirm = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
        ownerUserId: fx.ownerId,
        grantId: grant.grantId,
        lane: 'remote_mcp',
        input: {
          idempotencyKey: 'idem_b3_enroll65_conf_01',
          stage: 'confirm',
          action: 'enroll_proposal',
          subjectTitle: 'Subject 65 Over Ceiling',
          confirmationToken: enrollProp.data.confirmationToken,
        },
      })
      expect(enrollConfirm).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_input',
          message: 'Active subject limit (64) reached',
        },
      })
    }

    // Inserting a 65th portfolio profile alone (while voids = 64) triggers `.take(64 + 1)` overflow sentinel -> HTTP 503!
    const extraProfileId = await t.run(async (ctx) => {
      return await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId: fx.userId,
        learningVoidId: fx.primaryVoidId,
        lifecycle: 'active',
        priority: 'low',
        revision: 1,
        createdAt: BASE_TIME + 999,
        updatedAt: BASE_TIME + 999,
      })
    })
    const profileOverflow = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 2100)
    expect(profileOverflow.status).toBe(503)
    expect(profileOverflow.body).toMatchObject({ error: 'bounded_query_overflow' })

    // Remove the 65th profile and insert a 65th void -> `.take(64 + 1)` overflow sentinel triggers HTTP 503!
    await t.run(async (ctx) => {
      await ctx.db.delete(extraProfileId)
      await ctx.db.insert('learningVoids', {
        userId: fx.userId,
        folderId,
        title: 'Overflow Subject 65',
        status: 'active',
        revision: 1,
        createdAt: BASE_TIME + 1000,
        updatedAt: BASE_TIME + 1000,
      })
    })
    const voidOverflow = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 2101)
    expect(voidOverflow.status).toBe(503)
    expect(voidOverflow.body).toMatchObject({ error: 'bounded_query_overflow' })
  })

  test('enforces authoritative B2 harness lane entitlement (403 fail-closed on Free/revoked) and active-subject quota on budds_manage_subject when billing is enabled', async () => {
    try {
      const t = convexTest(schema, modules)
      const fx = await seedLearningWorld(t, USER_A)
      // Issue an active remote_mcp grant prior to billing gate enforcement (e.g., pre-existing token before revocation)
      m3Flags.billingEnabled = false
      const grant = await issueAccessTokenDigest(t, USER_A, 'claude', ['budds.learn.read', 'budds.learn.write'])
      m3Flags.billingEnabled = true

      // 1. Free Explorer fails closed on remote_mcp tools (both direct internal call and HTTP MCP bridge -> 403!)
      await expect(t.query(internal.learnM3McpTools.internalStartDay, {
        ownerUserId: fx.ownerId,
        grantId: grant.grantId,
        lane: 'remote_mcp',
        input: {},
      })).rejects.toThrow(/Harness Pro or Studio subscription is required/i)

      const deniedBridge = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 2200)
      expect(deniedBridge.status).toBe(403)
      expect(deniedBridge.body).toMatchObject({
        error: expect.objectContaining({
          data: expect.objectContaining({ code: 'access_denied' }),
        }),
      })

      // 2. Grant active Harness Pro -> MCP tool calls succeed cleanly
      await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
        userId: fx.ownerId,
        provider: 'stripe',
        providerCustomerId: 'cus_mcp_b2_001',
      })
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: '9'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_mcp_b2_pro_active',
          eventType: 'subscription.created',
          occurredAt: BASE_TIME,
          customerRef: 'cus_mcp_b2_001',
          subscriptionRef: 'sub_mcp_b2_001',
          checkoutSessionRef: null,
          chargeRef: null,
          paymentIntentRef: null,
          ownerUserRef: String(fx.ownerId),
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

      const allowedBridge = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 2201)
      expect(allowedBridge.status).toBe(200)

      // 3. On web_open_weight lane with Free/revoked entitlement, budds_manage_subject enforces the 2-subject Free limit
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'a'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_mcp_b2_pro_revoked',
          eventType: 'charge.refunded',
          occurredAt: BASE_TIME + 1_000,
          customerRef: 'cus_mcp_b2_001',
          subscriptionRef: 'sub_mcp_b2_001',
          checkoutSessionRef: null,
          chargeRef: 'ch_mcp_b2_refund',
          paymentIntentRef: null,
          ownerUserRef: String(fx.ownerId),
          planTier: 'harness_pro',
          billingInterval: 'monthly',
          subscriptionStatus: 'refunded',
          currentPeriodEndAt: null,
          cancelAtPeriodEnd: false,
          revokedImmediately: true,
          refundScope: 'full',
          currency: 'usd',
          amountCents: 1000,
          refundedAmountCents: 1000,
        },
      })

      // Revoked learner immediately fails closed on remote_mcp again (403)
      const revokedBridge = await callMcpToolViaBridge(t, grant.tokenDigest, 'budds_start_day', {}, 2202)
      expect(revokedBridge.status).toBe(403)

      // Seed a 2nd active subject (fixture already has 1 active subject), then verify Free limit on web_open_weight
      await t.run(async (ctx) => {
        const primaryVoid = await ctx.db.get(fx.primaryVoidId)
        await ctx.db.insert('learningVoids', {
          userId: fx.userId,
          folderId: primaryVoid!.folderId,
          title: 'Second Active Subject',
          status: 'active',
          revision: 1,
          createdAt: BASE_TIME + 2_000,
          updatedAt: BASE_TIME + 2_000,
        })
      })

      const freeQuotaBlocked = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
        ownerUserId: fx.ownerId,
        grantId: grant.grantId,
        lane: 'web_open_weight',
        input: {
          idempotencyKey: 'idem_b2_mcp_free_quota_01',
          stage: 'propose',
          action: 'enroll_proposal',
          subjectTitle: 'Third Subject Exceeds Free Quota',
        },
      })
      expect(freeQuotaBlocked).toMatchObject({
        ok: false,
        error: {
          code: 'subject_quota_exceeded',
        },
      })
    }
    finally {
      m3Flags.billingEnabled = false
    }
  })

  test('B3 Invariant #4: valid 64-subject ordinary portfolio + 1 pilot space (65 total rows) works end-to-end across Billing (sees 64, denies 65th), MCP (lists all 64 without overflow), Daily Loop (returns all 64 without truncation), and Transcript export', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    m3Flags.billingEnabled = true
    m3Flags.dailyLoopEnabled = true

    try {
      const t = convexTest(schema, modules)
      const ownerA = t.withIdentity(USER_A)
      const { ownerId, folderId, pilotVoidId, ordinaryVoidIds } = await t.run(async (ctx) => {
        const ownerId = await ctx.db.insert('users', {
          tokenIdentifier: USER_A.tokenIdentifier,
          name: USER_A.name,
          email: USER_A.email,
          learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
          hasM2DailyLoopRecords: true,
        })
        const folderId = await ctx.db.insert('folders', {
          userId: USER_A.tokenIdentifier,
          name: 'Ordinary Portfolio Folder',
          documentCount: 0,
          updatedAt: BASE_TIME,
        })
        const pilotFolderId = await ctx.db.insert('folders', {
          userId: USER_A.tokenIdentifier,
          name: 'Pilot Space Folder',
          documentCount: 0,
          updatedAt: BASE_TIME,
        })

        // Insert the pilot space FIRST so it sits at position 0 in `by_userId` order!
        const pilotVoidId = await ctx.db.insert('learningVoids', {
          userId: USER_A.tokenIdentifier,
          pilotScoped: true,
          folderId: pilotFolderId,
          title: 'Pilot Space Sandbox',
          status: 'active',
          revision: 1,
          createdAt: BASE_TIME - 10_000,
          updatedAt: BASE_TIME - 10_000,
        })
        await ctx.db.patch(pilotFolderId, { pilotSpaceId: pilotVoidId })

        // Seed 63 ordinary active subjects first (plus 1 pilot = 64 total rows)
        const ordinaryVoidIds: Id<'learningVoids'>[] = []
        for (let i = 1; i <= 63; i++) {
          const voidId = await ctx.db.insert('learningVoids', {
            userId: USER_A.tokenIdentifier,
            folderId,
            title: `Ordinary Subject ${String(i).padStart(2, '0')}`,
            status: 'active',
            revision: 1,
            createdAt: BASE_TIME + i,
            updatedAt: BASE_TIME + i,
          })
          ordinaryVoidIds.push(voidId)
        }
        return { ownerId, folderId, pilotVoidId, ordinaryVoidIds }
      })

      // Upgrade learner to Harness Pro (64-subject portfolio ceiling)
      await t.mutation(internal.learnM3Billing.internalRecordBillingCustomer, {
        userId: ownerId,
        provider: 'stripe',
        providerCustomerId: 'cus_pilot_64_test',
      })
      await t.mutation(internal.learnM3Billing.internalApplyNormalizedBillingWebhookEvent, {
        payloadDigest: 'd'.repeat(64),
        event: {
          provider: 'stripe',
          eventId: 'evt_pilot_64_pro_active',
          eventType: 'subscription.created',
          occurredAt: BASE_TIME + 500,
          customerRef: 'cus_pilot_64_test',
          subscriptionRef: 'sub_pilot_64_test',
          checkoutSessionRef: null,
          chargeRef: null,
          paymentIntentRef: null,
          ownerUserRef: String(ownerId),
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

      // (a) Billing allows creating the 64th ordinary subject (65 total rows including pilot space!)
      const created64th = await ownerA.mutation(api.learnV2Lifecycle.createLearningVoid, {
        folderId,
        title: 'Ordinary Subject 64',
        idempotencyKey: 'create-ordinary-64th-with-pilot',
      })
      expect(created64th._id).toBeTruthy()
      const allOrdinaryVoidIds = [...ordinaryVoidIds, created64th._id]
      expect(allOrdinaryVoidIds).toHaveLength(64)

      // Mark the 64th void active and verify 65 total rows exist in `learningVoids` (1 pilot + 64 ordinary)
      await t.run(async (ctx) => {
        await ctx.db.patch(created64th._id, { status: 'active' })
        // Seed a verified independent mastery ladder record on the 64th ordinary subject for transcript parity proof
        const bpId = await ctx.db.insert('learnBlueprints', {
          userId: USER_A.tokenIdentifier,
          learningVoidId: created64th._id,
          revision: 1,
          createdAt: BASE_TIME + 64,
        })
        const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: USER_A.tokenIdentifier,
          blueprintId: bpId,
          learningVoidId: created64th._id,
          revision: 1,
          recordRevision: 1,
          status: 'accepted',
          createdAt: BASE_TIME + 64,
          updatedAt: BASE_TIME + 64,
        })
        const objId = await ctx.db.insert('learnObjectives', {
          userId: USER_A.tokenIdentifier,
          blueprintRevisionId: bpRevId,
          order: 0,
          title: '64th Subject Core Capability',
          capability: 'Prove ordinary subject 64 is never truncated by a pilot row.',
          depth: 'working',
        })
        await ctx.db.patch(created64th._id, { activeBlueprintRevisionId: bpRevId })
        await ctx.db.insert('learnMasteryLadderRecords', {
          userId: USER_A.tokenIdentifier,
          scopeKey: `scope:${String(created64th._id)}:${String(objId)}`,
          learningVoidId: created64th._id,
          blueprintRevisionId: bpRevId,
          objectiveId: objId,
          assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
          thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
          transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
          rung: 'independent',
          liveReadiness: true,
          evidenceAvailability: 'available',
          proofSequenceEpoch: 1,
          recordRevision: 1,
          lastDecisionSequence: 1,
          independentBasis: [],
          independentAttainedAtUtcMs: BASE_TIME + 65,
          retainedBasis: [],
          lastVerifiedResultAtUtcMs: BASE_TIME + 65,
          createdAt: BASE_TIME + 65,
          updatedAt: BASE_TIME + 65,
        })
      })
      const totalDbVoids = await t.run(ctx =>
        ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      )
      expect(totalDbVoids).toHaveLength(65)

      // (a.2) Billing sees exactly 64 ordinary subjects and denies a 65th ordinary subject
      await expect(
        ownerA.mutation(api.learnV2Lifecycle.createLearningVoid, {
          folderId,
          title: 'Ordinary Subject 65 Must Fail Closed',
          idempotencyKey: 'create-ordinary-65th-denied',
        }),
      ).rejects.toThrow(/portfolio_subject_ceiling_reached/i)

      const mcp65thDenied = await t.mutation(internal.learnM3McpTools.internalManageSubject, {
        ownerUserId: ownerId,
        grantId: 'grant_pilot_64_test',
        lane: 'remote_mcp',
        input: {
          idempotencyKey: 'idem_mcp_65th_denied',
          stage: 'propose',
          action: 'enroll_proposal',
          subjectTitle: 'Ordinary Subject 65 Via MCP Must Fail Closed',
        },
      })
      expect(mcp65thDenied).toMatchObject({
        ok: false,
        error: { code: 'subject_quota_exceeded' },
      })

      // (b) MCP `budds_start_day` lists ALL 64 ordinary subjects without rejecting and excludes the pilot space!
      const mcpStartDay = await t.query(internal.learnM3McpTools.internalStartDay, {
        ownerUserId: ownerId,
        grantId: 'grant_pilot_64_test',
        lane: 'remote_mcp',
        input: {},
      })
      expect(mcpStartDay.ok).toBe(true)
      if (!mcpStartDay.ok) throw new Error(`Expected MCP start_day to succeed, got ${JSON.stringify(mcpStartDay)}`)
      expect(mcpStartDay.data.activeSubjects).toHaveLength(64)
      const mcpTitles = mcpStartDay.data.activeSubjects.map(item => item.title)
      expect(mcpTitles).toContain('Ordinary Subject 01')
      expect(mcpTitles).toContain('Ordinary Subject 64')
      expect(mcpTitles).not.toContain('Pilot Space Sandbox')
      expect(mcpStartDay.data.activeSubjects.map(item => item.learningVoidId)).not.toContain(
        encodeM3ExternalId(String(pilotVoidId)),
      )

      // (c) Daily Loop `listSubjectPortfolio` returns ALL 64 ordinary subjects without truncating Subject 64 and excludes the pilot space!
      const portfolio = await ownerA.query(api.learnM2DailyLoop.listSubjectPortfolio, {
        nowUtcMs: BASE_TIME + 1_000,
      })
      expect(portfolio.enabled).toBe(true)
      if (!portfolio.enabled) throw new Error('Expected Daily Loop listSubjectPortfolio enabled')
      expect(portfolio.subjects).toHaveLength(64)
      const portfolioIds = portfolio.subjects.map(item => item.learningVoidId)
      expect(portfolioIds).toContain(created64th._id)
      expect(portfolioIds).not.toContain(pilotVoidId)
      expect(portfolio.subjects.map(item => item.title)).toContain('Ordinary Subject 64')
      expect(portfolio.subjects.map(item => item.title)).not.toContain('Pilot Space Sandbox')

      // (d) Sibling ordinary-portfolio reader `exportVerifiedAcademicTranscript` includes Subject 64 without truncation!
      const transcriptExport = await ownerA.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {})
      expect(transcriptExport.transcript.subjects.some(subject => subject.subjectTitle === 'Ordinary Subject 64')).toBe(true)
      expect(transcriptExport.transcript.subjects.some(subject => subject.subjectTitle === 'Pilot Space Sandbox')).toBe(false)
    }
    finally {
      m3Flags.billingEnabled = false
      m3Flags.dailyLoopEnabled = false
      vi.useRealTimers()
    }
  })
})
