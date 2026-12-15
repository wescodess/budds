// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { handleM3McpBridgeHttpRequest } from './lib/learnM3McpBridge'
import type { ActionCtx } from './_generated/server'
import {
  encodeM3ExternalId,
  M3_MCP_TOOL_BOUNDED_LIMITS,
} from './learnM3McpTools'
import { sourceRepresentationRightsKey, sourceRightsKey } from './lib/learnPhaseGSourceAuthority'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2SessionStates'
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
import {
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_SEALED_TODAY_DEEP_LINK_BASE,
  M3_HARNESS_T2_REQUIRED_LABEL,
  isValidBuddsSealedDeepLinkUrl,
  validateHarnessMcpToolInput,
  validateHarnessMcpToolOutput,
  type BuddsHarnessLane,
  type BuddsHarnessMcpError,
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

const m3Flags = vi.hoisted(() => ({
  hasAny: true,
  harnessPreferences: false,
  remoteMcp: true,
  byokVault: false,
}))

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
    grantId: exchanged.grantId,
    clientId: reg.clientId,
    lane: profile === 'budds_bridge' ? 'budds_bridge' : 'remote_mcp',
  }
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
  readonly primaryObjectiveId: Id<'learnObjectives'>
  readonly sealedObjectiveId: Id<'learnObjectives'>
  readonly t2ObjectiveId: Id<'learnObjectives'>
  readonly guidedSessionId: Id<'studySessions'>
  readonly independentSessionId: Id<'studySessions'>
  readonly sealedSessionId: Id<'studySessions'>
  readonly t2SessionId: Id<'studySessions'>
  readonly missedSessionId: Id<'studySessions'>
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

    const canaryRubricContract = options.includeRubricCanaries
      ? JSON.stringify({
          answerKey: CONFORMANCE_CANARIES[0],
          heldOutPrompt: CONFORMANCE_CANARIES[1],
          rawFolderSecret: CONFORMANCE_CANARIES[2],
          cjkRubric: CONFORMANCE_CANARIES[3],
          symbolRubric: CONFORMANCE_CANARIES[4],
        })
      : undefined

    const primaryObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: primaryBpRevId,
      order: 1,
      title: 'Recursive base cases',
      capability: 'Trace recursive call stacks and identify terminating base cases.',
      estimatedMinutes: 25,
      ...(canaryRubricContract ? { assessmentContract: canaryRubricContract } : {}),
    })

    const sealedObjectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId: primaryBpRevId,
      order: 2,
      title: 'Delayed retention transfer check',
      capability: 'Complete a delayed retention transfer check without external hints.',
      estimatedMinutes: 20,
      ...(canaryRubricContract ? { assessmentContract: canaryRubricContract } : {}),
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
      ...(canaryRubricContract ? { assessmentRubricSnapshot: canaryRubricContract } : {}),
      createdAt: BASE_TIME,
      publishedAt: BASE_TIME,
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
      primaryObjectiveId,
      sealedObjectiveId,
      t2ObjectiveId,
      guidedSessionId,
      independentSessionId,
      sealedSessionId,
      t2SessionId,
      missedSessionId,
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
    vi.restoreAllMocks()
  })

  test('executes all 8 canonical MCP tools end-to-end through the authenticated HTTP bridge with strict schema & #20 validation', async () => {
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
    // Verify ready -> in_progress admission persisted
    const admittedStatus = await t.run(async ctx => (await ctx.db.get(fx.guidedSessionId))?.status)
    expect(admittedStatus).toBe('in_progress')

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
      expectedSessionRevision: 1,
      phase: 'guided_practice',
      draftText: 'def fact(n): return 1 if n <= 1 else n * fact(n - 1)',
      activeStudySeconds: 180,
    }, 4)
    const draftOut = (draftRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_save_session_draft'] }).structuredContent
    expect(draftOut.sessionRevision).toBe(2)
    expect(draftOut.handoffReady).toBe(true)

    // 4. budds_record_hint (marks guided, bumps sessionRevision, blocks sealed)
    const hintRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_record_hint', {
      idempotencyKey: 'idem_e2e_hint_00001',
      studySessionId: guidedExtId,
      expectedSessionRevision: 2,
      hintTierCode: 'H1_question',
    }, 5)
    const hintOut = (hintRes.body.result as { structuredContent: BuddsHarnessMcpToolOutputMap['budds_record_hint'] }).structuredContent
    expect(hintOut.sessionRevision).toBe(3)
    expect(hintOut.attemptMode).toBe('guided')
    expect(hintOut.awardsMastery).toBe(false)

    // 5. budds_submit_attempt (guided -> awardsMastery=false; independent T0 -> awardsMastery=true; localLabSummary on budds_bridge vs remote_mcp)
    const guidedSubmitRes = await callMcpToolViaBridge(t, claudeGrant.tokenDigest, 'budds_submit_attempt', {
      idempotencyKey: 'idem_e2e_subm_g0001',
      studySessionId: guidedExtId,
      expectedSessionRevision: 3,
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
  })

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

    // 2. Re-enable and verify .take(N + 1) overflow-sentinel fail-closed on learningVoids (> 24) and learnObjectiveSources (> 32)
    m3Flags.hasAny = true
    m3Flags.remoteMcp = true

    await t.run(async (ctx) => {
      const folder = (await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', fx.userId)).first())!
      // Already have 2 voids; insert 23 more to hit maxOwnerVoids + 1 = 25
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
            case 'budds_submit_attempt':
              outcome = await t.mutation(internal.learnM3McpTools.internalSubmitAttempt, {
                ...baseArgs,
                input: validated.data as never,
              })
              break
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
})
